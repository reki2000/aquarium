import { Vector3, type Object3D } from 'three/webgpu';
import {
  ABDOMEN_SEGMENTS, ANTENNA_SEGMENTS, ANTENNULE_SEGMENTS, JointSet, LEG_PAIRS, PLEOPOD_PAIRS, SIDES, jointName, type Side,
} from './joints';
import type { Terrain } from '../../sim/terrain';
import { clamp, smoothstep } from '../../util/noise';
import type { ShrimpBrain } from './ShrimpBrain';

const TAU = Math.PI * 2;
const _home = new Vector3();
const _t = new Vector3();
const _v = new Vector3();

/** Share of each abdominal segment in arching the back; the sum of the tail's lift is near zero. */
const ARCH = [0.9, 0.55, -0.1, -0.7, -0.95, -0.8];

/** One walking leg: the foot stays planted in the world until the body has moved on, then steps. */
interface Foot {
  pair: number;
  side: Side;
  rest: Vector3;
  planted: Vector3;
  from: Vector3;
  /** 0..1 while swinging, 1 when planted. */
  swing: number;
  duration: number;
  stood: number;
}

/** One feeding claw with its own irregular pick → mouth rhythm. */
interface Claw {
  pair: number;
  side: Side;
  rest: Vector3;
  phase: number;
  rate: number;
  spot: Vector3;
}

/** Procedural animation: planted-foot gait, claw picking, flexing abdomen, metachronal swimmerets, antenna sweeps, tail flip. */
export class ShrimpRig {
  private t: number;
  private pleo = 0;
  private fanning = 0;
  private smoothTurn = 0;
  private tail = 0;
  private feet: Foot[] = [];
  private claws: Claw[] = [];
  private started = false;

  /** `length` is the unscaled body length of the model (m). */
  constructor(
    private object: Object3D, private joints: JointSet, private seed: number,
    private length: number, private pickRate: number, private rand: () => number,
  ) {
    this.t = seed;
    for (const side of SIDES) {
      for (let pair = 1; pair <= LEG_PAIRS; pair++) {
        const rest = joints.restTip(pair, side)?.clone();
        if (!rest) continue;
        if (pair <= 2) this.claws.push({ pair, side, rest, phase: rand(), rate: 1, spot: rest.clone() });
        else this.feet.push({ pair, side, rest, planted: new Vector3(), from: new Vector3(), swing: 1, duration: 0.12, stood: rand() });
      }
    }
  }

  update(dt: number, s: ShrimpBrain, terrain: Terrain) {
    const j = this.joints;
    this.t += dt;
    const t = this.t;
    const walk = clamp(s.speed / s.def.behavior.walk, 0, 1) * (1 - s.swim);
    this.smoothTurn += (s.turnRate - this.smoothTurn) * Math.min(1, dt * 4);
    // Swimmerets idle in bouts on the ground and row in a tail-to-head wave while swimming.
    const bout = smoothstep(-0.5, 0.3, Math.sin(t * 0.47 + this.seed * 5) + 0.45 * Math.sin(t * 1.13 + this.seed));
    this.fanning += (Math.max(0.12 + bout * 0.5, s.swim) - this.fanning) * Math.min(1, dt * 5);
    this.pleo += (2.6 + bout * 1.2 + 3.4 * s.swim) * (1 + 0.12 * Math.sin(t * 1.9 + this.seed)) * TAU * dt;

    const bob = Math.sin(t * 2.3 + this.seed) * 0.008 + Math.sin(t * 11 + this.seed) * 0.006 * walk;
    j.set(jointName.body, s.graze * 0.07 + bob - s.swim * 0.03, 0, Math.sin(t * 7.7 + this.seed) * 0.012 * walk);

    // The abdomen is never still: it arches and stretches slowly, twitches now and then, follows turns like a tail
    // and swings against the steps. Its front rises while the rear tucks under, which keeps the tail off the ground.
    const own = this.seed * 9;
    const twitch = Math.pow(Math.max(0, Math.sin(t * 0.61 + own * 1.7)), 24) * Math.sin(t * 13);
    const arch = (0.09 + 0.115 * Math.sin(t * 0.83 + own) + 0.06 * Math.sin(t * 1.97 + own * 2) + 0.05 * s.graze * Math.sin(t * 2.9 + own) + 0.07 * twitch) * (1 - s.swim);
    this.tail += (this.smoothTurn - this.tail) * Math.min(1, dt * 2);
    for (let i = 1; i <= ABDOMEN_SEGMENTS; i++) {
      // Swimming: stretched out, with a wave running to the tail in time with every other stroke.
      const stretch = 0.03 * s.swim + Math.sin(this.pleo * 0.25 - i * 0.75) * 0.045 * s.swim;
      const turn = clamp((i < 3 ? this.smoothTurn : this.tail) * -0.075, -0.16, 0.16);
      const swing = Math.sin(t * 0.71 + own - i * 0.5) * 0.022 + Math.sin(t * 7.7 + this.seed - i * 0.55) * 0.028 * walk + Math.sin(this.pleo * 0.25 - i * 0.6) * 0.02 * s.swim;
      j.set(jointName.abdomen(i), ARCH[i - 1] * arch * (1 - s.flip) + stretch - s.flip * (i < 3 ? 0.42 : 0.62), turn + swing, swing * 0.4);
    }
    j.set(jointName.telson, Math.sin(t * 0.9 + this.seed) * 0.06 - arch * 0.4 - s.flip * 0.45);

    for (const side of SIDES) {
      const sx = side === 'L' ? 1 : -1;
      const own = this.seed * 1.7 + (side === 'L' ? 0 : 2.4);
      const spread = 0.1 * Math.sin(t * 0.5 + this.seed) + 0.22 * s.swim * (1 - s.flip) + 0.35 * s.flip;
      j.set(jointName.uropod(side), 0, sx * -spread, 0);

      // Antennae wander independently with occasional quick flicks; water drags them back in motion.
      const drag = clamp(s.speed / 0.05, -1, 1);
      const pull = side === 'L' ? s.groom * smoothstep(-0.2, 0.6, Math.sin(t * 1.1)) : s.groom * smoothstep(-0.2, 0.6, -Math.sin(t * 1.1));
      const flick = Math.pow(Math.max(0, Math.sin(t * 0.83 + own * 3)), 14);
      for (let i = 1; i <= ANTENNA_SEGMENTS; i++) {
        const lag = i * 0.55;
        const yaw = 0.13 * Math.sin(t * 0.9 + own - lag) + 0.07 * Math.sin(t * 2.3 + own * 2 - lag) + flick * 0.16 + 0.2 * drag - pull * 0.16;
        const pitch = 0.1 * Math.sin(t * 0.73 + own * 1.3 - lag) + 0.05 * Math.sin(t * 1.9 + own - lag) + pull * 0.22 + 0.04 * s.graze;
        j.set(jointName.antenna(side, i), pitch, sx * yaw - this.smoothTurn * 0.05);
      }
      const sniff = Math.pow(Math.max(0, Math.sin(t * 5.3 + own)), 10) * smoothstep(-0.2, 0.5, Math.sin(t * 0.6 + own));
      for (let i = 1; i <= ANTENNULE_SEGMENTS; i++) {
        j.set(jointName.antennule(side, i), -0.2 * sniff + 0.06 * Math.sin(t * 1.7 + own + i) + 0.12 * drag, sx * (0.07 * Math.sin(t * 1.2 + own + i) + 0.1 * drag));
      }
      j.set(jointName.maxilliped(side), 0.12 * Math.sin(t * 9 + own) * (0.25 + 0.75 * s.graze), sx * 0.05 * Math.sin(t * 6 + own));

      for (let pair = 1; pair <= PLEOPOD_PAIRS; pair++) {
        const f = this.fanning;
        const ph = this.pleo + pair * 0.95 + (side === 'L' ? 0 : 0.18);
        // Fast power stroke backwards, slower recovery. The tip travels round a loop rather than to and fro:
        // the paddle trails behind its stalk, folds up on the way forward and spreads sideways on the way back.
        const stroke = Math.sin(ph + 0.5 * Math.sin(ph));
        const trail = Math.sin(ph - 1.15 + 0.35 * Math.sin(ph));
        const tuck = -1.35 * (1 - f) ** 1.6; // folded against the belly at rest
        j.set(jointName.pleopod(pair, side), tuck + 0.1 + stroke * (0.06 + 0.6 * f), sx * 0.16 * f * Math.cos(ph), sx * (0.06 + 0.2 * f * Math.cos(ph - 0.4)));
        j.set(jointName.paddle(pair, side), trail * (0.1 + 0.75 * f) - 0.2 * f, sx * 0.3 * f * Math.sin(ph - 0.6), sx * 0.22 * f * Math.cos(ph - 1));
      }
    }

    this.object.updateMatrixWorld(true);
    this.updateFeet(dt, s, terrain);
    this.updateClaws(dt, s, terrain);
    if (!this.feet.length) this.fallbackGait(s, walk);
  }

  private updateFeet(dt: number, s: ShrimpBrain, terrain: Terrain) {
    const o = this.object;
    const size = this.length * o.scale.x;
    const stride = size * 0.085;
    const lead = clamp(Math.abs(s.speed) * 14, 0, stride * 0.5) * Math.sign(s.speed);
    const airborne = s.swim > 0.45;
    for (const f of this.feet) {
      // Where this foot would like to stand right now, reaching ahead of the motion.
      _home.copy(f.rest);
      _home.z += lead / o.scale.x;
      _home.x += this.smoothTurn * 0.012 * this.length * (f.rest.z > 0 ? 1 : -1);
      o.localToWorld(_home);
      // Do not reach up a stone face or down a ledge: hold the foot near the body plane instead.
      _home.y = clamp(terrain.surface(_home.x, _home.z), _home.y - 0.05 * size, _home.y + 0.08 * size);
      if (!this.started || airborne) {
        f.planted.copy(_home);
        f.swing = 1;
      }
      f.stood += dt;
      if (f.swing >= 1) {
        const off = f.planted.distanceTo(_home);
        // Neighbouring and opposite legs keep supporting the body while this one is lifted.
        const supported = this.feet.every((g) => g === f || g.swing >= 1
          || (g.side === f.side ? Math.abs(g.pair - f.pair) > 1 : g.pair !== f.pair));
        const restless = f.stood > 3.5 && off > stride * 0.2;
        if ((off > stride * 0.8 && supported) || off > stride * 1.7 || restless) {
          f.swing = 0;
          f.stood = this.rand() * 1.5;
          f.from.copy(f.planted);
          f.duration = clamp((stride * 0.55) / Math.max(Math.abs(s.speed), 0.002), 0.08, 0.2);
        }
      }
      if (f.swing < 1) {
        f.swing = Math.min(1, f.swing + dt / f.duration);
        const u = smoothstep(0, 1, f.swing);
        f.planted.lerpVectors(f.from, _home, u);
        _t.copy(f.planted);
        _t.y += Math.sin(Math.PI * f.swing) * size * 0.05;
      } else _t.copy(f.planted);
      o.worldToLocal(_t);
      if (s.swim > 0.001) {
        // Legs trail loosely under the thorax when swimming and reach down again for landing.
        const L = this.length;
        const sway = Math.sin(this.t * 5 + f.pair) * 0.008;
        _v.set(f.rest.x * 0.42, f.rest.y + (0.055 + sway) * L, f.rest.z - 0.075 * L);
        _t.lerp(_v, smoothstep(0, 1, s.swim));
      }
      this.joints.setLegTarget(f.pair, f.side, _t);
    }
    this.started = true;
  }

  private updateClaws(dt: number, s: ShrimpBrain, terrain: Terrain) {
    const L = this.length;
    for (const c of this.claws) {
      const sx = c.side === 'L' ? 1 : -1;
      c.phase += dt * this.pickRate * c.rate * (0.25 + 0.75 * Math.max(s.graze, s.groom));
      if (c.phase >= 1) {
        // Each pick lands somewhere new, sometimes after a moment of hesitation.
        c.phase -= Math.floor(c.phase);
        c.rate = this.rand() < 0.16 ? 0.35 : 0.75 + this.rand() * 0.6;
        c.spot.copy(c.rest).add(_v.set(sx * (this.rand() - 0.3) * 0.04, 0, (this.rand() - 0.45) * 0.06).multiplyScalar(L));
      }
      const u = c.phase;
      // Reach down (0–.25), rake (–.45), carry to the mouth (–.7), wipe on the mouthparts (–1).
      const toMouth = smoothstep(0.42, 0.68, u) * (1 - smoothstep(0.86, 1, u));
      const lifted = Math.sin(Math.PI * clamp(u / 0.25, 0, 1)) * 0.012 * L;
      _t.copy(c.spot);
      this.object.localToWorld(_t);
      _t.y = terrain.surface(_t.x, _t.z);
      this.object.worldToLocal(_t);
      _t.y = clamp(_t.y, c.rest.y - 0.05 * L, c.rest.y + 0.05 * L) + lifted;
      _t.z -= smoothstep(0.2, 0.45, u) * 0.012 * L;
      _v.set(sx * 0.008 * L, c.rest.y + 0.078 * L, c.rest.z - (c.pair === 1 ? 0.004 : -0.012) * L);
      _t.lerp(_v, toMouth);
      if (s.groom > 0.001) {
        // Grooming: draw an antenna or the eye region through the brushes.
        _v.set(sx * (0.026 + 0.012 * Math.sin(u * TAU)) * L, c.rest.y + (0.155 + 0.02 * Math.sin(u * TAU)) * L, c.rest.z + (0.05 + 0.03 * Math.cos(u * TAU)) * L);
        _t.lerp(_v, s.groom * (c.pair === 1 ? 1 : 0.5));
      }
      if (s.swim > 0.001) {
        _v.set(sx * 0.016 * L, c.rest.y + 0.075 * L, c.rest.z - 0.01 * L);
        _t.lerp(_v, s.swim);
      }
      this.joints.setLegTarget(c.pair, c.side, _t);
    }
  }

  /** Joint-angle gait for external models without limb tip markers. */
  private fallbackGait(s: ShrimpBrain, walk: number) {
    for (const side of SIDES) {
      const sx = side === 'L' ? 1 : -1;
      for (let pair = 1; pair <= LEG_PAIRS; pair++) {
        const ph = this.t * 9 + pair * 2.1 + (side === 'L' ? 0 : Math.PI);
        if (pair <= 2) {
          const reach = 0.5 + 0.5 * Math.sin(this.t * this.pickRate * TAU * 0.6 + ph);
          this.joints.set(jointName.leg(pair, side, 1), 0.5 * reach * (1 - s.swim));
          this.joints.set(jointName.leg(pair, side, 2), -0.7 * reach * (1 - s.swim));
        } else {
          const lift = Math.max(0, Math.cos(ph)) * walk;
          this.joints.set(jointName.leg(pair, side, 1), 0, -sx * 0.25 * Math.sin(ph) * walk + sx * 0.6 * s.swim, sx * 0.15 * lift);
          this.joints.set(jointName.leg(pair, side, 2), 0, 0, -sx * 0.4 * lift);
        }
      }
    }
  }
}
