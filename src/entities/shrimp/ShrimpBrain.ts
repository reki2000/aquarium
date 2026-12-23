import { gravelPath } from '../../scene/layout';
import type { Terrain } from '../../sim/terrain';
import { clamp, smoothstep } from '../../util/noise';
import type { SpeciesDef } from './species';

export type ShrimpActivity = 'graze' | 'walk' | 'rest' | 'groom' | 'swim' | 'escape';

const TAU = Math.PI * 2;
const wrap = (a: number) => Math.atan2(Math.sin(a), Math.cos(a));

/** Behavior + locomotion for one shrimp over soil, stones and open water. */
export class ShrimpBrain {
  x: number;
  y: number;
  z: number;
  heading: number;
  pitch = 0;
  bank = 0;
  /** Speed along the heading (m/s); negative during a tail flip. */
  speed = 0;
  turnRate = 0;
  /** 0..1 posture blends. */
  swim = 0;
  graze = 0;
  groom = 0;
  /** Abdomen curl of the caridoid escape reaction, 0..1. */
  flip = 0;
  activity: ShrimpActivity = 'graze';

  private timer: number;
  private target = { x: 0, y: 0, z: 0 };
  /** Free-swimming waypoints left before the landing approach. */
  private route: { x: number; y: number; z: number }[] = [];
  private vy = 0;
  private burst = 0;
  private bursting = false;
  private flipTime = 0;
  private cooldown = 0;

  constructor(
    private terrain: Terrain, private rand: () => number, readonly def: SpeciesDef,
    readonly length: number, x: number, z: number,
  ) {
    this.x = x;
    this.z = z;
    this.y = terrain.surface(x, z);
    this.heading = rand() * TAU;
    this.timer = rand() * 5;
  }

  get grounded() {
    return this.activity !== 'swim' && this.activity !== 'escape';
  }

  /** Tail-flip away from a threat: a few violent abdominal strokes shoot the animal backwards. */
  startle() {
    if (this.cooldown > 0) return;
    this.begin('escape', 0.42 + this.rand() * 0.25);
    this.flipTime = 0;
    this.cooldown = 5;
    this.heading += (this.rand() - 0.5) * 0.7;
  }

  update(dt: number, neighbours: readonly ShrimpBrain[]) {
    this.timer -= dt;
    this.cooldown -= dt;
    if (this.grounded) this.updateGround(dt, neighbours);
    else if (this.activity === 'swim') this.updateSwim(dt, neighbours);
    else this.updateEscape(dt);

    const ease = (from: number, to: number, rate: number) => from + (to - from) * Math.min(1, dt * rate);
    this.swim = ease(this.swim, this.grounded ? 0 : 1, this.grounded ? 5 : 7);
    this.graze = ease(this.graze, this.activity === 'graze' ? 1 : this.activity === 'walk' ? 0.35 : 0, 3);
    this.groom = ease(this.groom, this.activity === 'groom' ? 1 : 0, 3);
    if (this.activity !== 'escape') this.flip = ease(this.flip, 0, 9);

    const b = this.terrain.bounds;
    this.x = clamp(this.x, b.minX, b.maxX);
    this.z = clamp(this.z, b.minZ, b.maxZ);
  }

  private updateGround(dt: number, neighbours: readonly ShrimpBrain[]) {
    let desiredSpeed = 0;
    let desiredHeading = this.heading;
    const { walk } = this.def.behavior;

    if (this.activity === 'walk') {
      const dx = this.target.x - this.x;
      const dz = this.target.z - this.z;
      const dist = Math.hypot(dx, dz);
      desiredHeading = Math.atan2(dx, dz);
      // Walking comes in bursts separated by short pauses to probe the ground.
      this.burst -= dt;
      if (this.burst < 0) {
        this.bursting = !this.bursting;
        this.burst = this.bursting ? 0.8 + this.rand() * 2.6 : 0.15 + this.rand() * 0.7;
      }
      desiredSpeed = this.bursting ? walk * (0.35 + 0.65 * smoothstep(0, 0.02, dist)) : 0;
      if (dist < 0.004 || this.timer <= 0) this.begin('graze', 3 + this.rand() * 9);
    } else if (this.activity === 'graze') {
      // Feeding shrimp drift over the biofilm: a step or two, a small turn, then more picking.
      this.burst -= dt;
      if (this.burst < 0) {
        this.bursting = !this.bursting;
        this.burst = this.bursting ? 0.25 + this.rand() * 0.6 : 0.7 + this.rand() * 2.6;
        if (this.bursting) this.target.x = this.heading + (this.rand() - 0.5) * 1.3;
      }
      if (this.bursting) {
        desiredHeading = this.target.x;
        desiredSpeed = walk * 0.4;
      }
      if (this.timer <= 0) this.chooseNext();
    } else if (this.timer <= 0) {
      this.chooseNext();
    }

    // Give way to neighbours: side-step, or bolt when a much larger animal barges in.
    for (const o of neighbours) {
      if (o === this || Math.abs(o.y - this.y) > 0.012) continue;
      const dx = this.x - o.x;
      const dz = this.z - o.z;
      const d = Math.hypot(dx, dz);
      const room = (this.length + o.length) * 0.3;
      if (d < 1e-6 || d >= room) continue;
      const push = (room - d) * 1.6 * dt * (o.length / (o.length + this.length)) * 2;
      this.tryMove(this.x + (dx / d) * push, this.z + (dz / d) * push);
      if (d < room * 0.55 && o.length > this.length * 1.35 && o.speed > 0.006 && this.rand() < dt * 0.7) {
        this.startle();
        return;
      }
    }

    // Look ahead one body length for glass, wood or a face too steep to climb.
    const reach = this.length * 0.6;
    if (desiredSpeed > 0 && this.blocked(this.heading, reach)) {
      const left = this.blocked(this.heading + 0.9, reach);
      const right = this.blocked(this.heading - 0.9, reach);
      desiredHeading = this.heading + (left && !right ? -1.4 : 1.4);
      desiredSpeed *= 0.3;
      if (left && right && this.activity === 'walk') this.pickGroundTarget(Math.PI);
      if (this.activity === 'graze') this.target.x = desiredHeading;
    }

    const maxTurn = 1.5;
    const dh = clamp(wrap(desiredHeading - this.heading) * 2.2, -maxTurn, maxTurn);
    this.turnRate += (dh - this.turnRate) * Math.min(1, dt * 5);
    this.heading += this.turnRate * dt;
    desiredSpeed *= 1 - 0.65 * smoothstep(0.4, 1.4, Math.abs(this.turnRate));
    this.speed += (desiredSpeed - this.speed) * Math.min(1, dt * 6);

    const n = this.terrain.surfaceNormal(this.x, this.z);
    const step = this.speed * Math.max(0.35, n.y) * dt; // constant speed along the slope
    if (!this.tryMove(this.x + Math.sin(this.heading) * step, this.z + Math.cos(this.heading) * step)) this.speed *= 0.5;
    this.y += (this.terrain.surface(this.x, this.z) - this.y) * Math.min(1, dt * 14);
    this.vy = 0;
    this.pitch *= 1 - Math.min(1, dt * 5);
    this.bank *= 1 - Math.min(1, dt * 5);
  }

  private updateSwim(dt: number, neighbours: readonly ShrimpBrain[]) {
    const goal = this.route[0] ?? this.target;
    const dx = goal.x - this.x;
    const dz = goal.z - this.z;
    const flat = Math.hypot(dx, dz);
    const landing = this.route.length === 0;
    if (!landing && Math.hypot(flat, goal.y - this.y) < 0.022) this.route.shift();

    const cruise = this.def.behavior.swim;
    // Glide in, then sink the last centimeters with the legs already reaching for the ground.
    const goalY = landing ? goal.y + 0.45 * Math.max(0, flat - 0.012) : goal.y;
    const wantSpeed = landing ? cruise * clamp(flat / 0.05, 0.12, 1) : cruise;
    const wantVy = clamp((goalY - this.y) * 2.4, landing && flat < 0.02 ? -0.022 : -cruise * 0.6, cruise * 0.7);

    let desired = Math.atan2(dx, dz);
    // Veer around stones and wood in the water column.
    let ax = 0;
    let az = 0;
    for (const o of this.terrain.solids) {
      const ox = this.x - o.x;
      const oy = this.y - o.y;
      const oz = this.z - o.z;
      const d = Math.hypot(ox, oy, oz);
      const room = o.radius + this.length * 0.6;
      if (d > 1e-6 && d < room) {
        ax += (ox / d) * (1 - d / room);
        az += (oz / d) * (1 - d / room);
      }
    }
    for (const o of neighbours) {
      if (o === this) continue;
      const d = Math.hypot(this.x - o.x, this.y - o.y, this.z - o.z);
      const room = (this.length + o.length) * 0.6;
      if (d > 1e-6 && d < room) {
        ax += ((this.x - o.x) / d) * (1 - d / room) * 0.6;
        az += ((this.z - o.z) / d) * (1 - d / room) * 0.6;
      }
    }
    if (ax || az) desired = Math.atan2(Math.sin(desired) * 0.6 + ax * 2, Math.cos(desired) * 0.6 + az * 2);

    const rate = clamp(wrap(desired - this.heading) * 4, -3.2, 3.2) * (landing && flat < 0.008 ? 0.1 : 1);
    this.turnRate += (rate - this.turnRate) * Math.min(1, dt * 6);
    this.heading += this.turnRate * dt;
    this.speed += (wantSpeed * (1 - 0.5 * smoothstep(1, 3, Math.abs(this.turnRate))) - this.speed) * Math.min(1, dt * 3.2);
    this.vy += (wantVy - this.vy) * Math.min(1, dt * 4);
    this.drift((Math.sin(this.heading) * this.speed + ax * 0.03) * dt, (Math.cos(this.heading) * this.speed + az * 0.03) * dt);
    this.y += this.vy * dt;
    this.pitch += (clamp(Math.atan2(this.vy, Math.max(this.speed, 0.02)), -0.5, 0.55) * (landing && flat < 0.02 ? 0.25 : 1) - this.pitch) * Math.min(1, dt * 5);
    this.bank += (clamp(this.turnRate * -0.16, -0.45, 0.45) - this.bank) * Math.min(1, dt * 5);

    const floor = this.terrain.surface(this.x, this.z);
    if (landing && flat < 0.02 && this.y <= floor + 0.0015) {
      this.speed = 0;
      this.y = Math.max(this.y, floor);
      this.begin('graze', 2 + this.rand() * 7);
    } else if (this.y < floor + 0.004 && !(landing && flat < 0.02)) {
      this.y = Math.min(floor + 0.004, this.y + 0.08 * dt);
      this.vy = Math.max(this.vy, 0.015);
    }
    this.y = Math.min(this.y, this.terrain.waterLevel - 0.012);
    // Never circle a landing spot forever.
    if (this.timer <= 0) {
      this.timer = 6;
      this.route = [];
      this.pickLanding(0.02, 0.12);
    }
  }

  private updateEscape(dt: number) {
    // Flexion is far faster than re-extension: roughly 40 ms against 90 ms.
    this.flipTime += dt;
    const cycle = 0.14;
    const u = (this.flipTime % cycle) / cycle;
    const curl = u < 0.3 ? smoothstep(0, 0.3, u) : 1 - 0.75 * smoothstep(0.4, 1, u);
    const powered = this.timer > 0.12;
    this.flip = powered ? curl : this.flip * (1 - Math.min(1, dt * 10));
    const thrust = powered && u < 0.35 ? 1 : 0;
    const top = 0.36 * Math.sqrt(this.length / 0.026);
    this.speed += (-top * thrust - this.speed) * Math.min(1, dt * (thrust ? 40 : 5));
    this.vy += ((thrust ? 0.09 : -0.01) - this.vy) * Math.min(1, dt * 14);
    this.drift(Math.sin(this.heading) * this.speed * dt, Math.cos(this.heading) * this.speed * dt);
    this.y = clamp(this.y + this.vy * dt, this.terrain.surface(this.x, this.z) + 0.002, this.terrain.waterLevel - 0.012);
    this.pitch += (0.25 - this.pitch) * Math.min(1, dt * 8);
    this.turnRate = 0;
    if (this.timer <= 0) {
      this.begin('swim', 8);
      this.route = [];
      this.speed = 0;
      this.pickLanding(0.03, 0.12);
    }
  }

  /** Move through open water, stopping at stone faces instead of passing into them. */
  private drift(dx: number, dz: number) {
    const b = this.terrain.bounds;
    const nx = clamp(this.x + dx, b.minX, b.maxX);
    const nz = clamp(this.z + dz, b.minZ, b.maxZ);
    if (this.terrain.surface(nx, nz) > this.y + 0.003) {
      this.vy = Math.max(this.vy, 0.02);
      this.speed *= 0.8;
      return;
    }
    this.x = nx;
    this.z = nz;
  }

  private blocked(heading: number, reach: number) {
    const nx = this.x + Math.sin(heading) * reach;
    const nz = this.z + Math.cos(heading) * reach;
    if (this.terrain.clearance(nx, nz) < 0.002) return true;
    return Math.abs(this.terrain.surface(nx, nz) - this.terrain.surface(this.x, this.z)) > reach * 1.15;
  }

  private tryMove(nx: number, nz: number) {
    const rise = Math.abs(this.terrain.surface(nx, nz) - this.terrain.surface(this.x, this.z));
    const run = Math.hypot(nx - this.x, nz - this.z);
    const inside = this.terrain.clearance(nx, nz);
    if ((inside < 0 && inside < this.terrain.clearance(this.x, this.z)) || rise > run * 2 + 1e-5) return false;
    this.x = nx;
    this.z = nz;
    return true;
  }

  private chooseNext() {
    const o = this.def.behavior.odds;
    let r = this.rand() * (o.walk + o.graze + o.rest + o.groom + o.swim);
    if ((r -= o.walk) < 0) {
      this.begin('walk', 18);
      this.pickGroundTarget(Math.PI * 0.8);
    } else if ((r -= o.graze) < 0) this.begin('graze', 4 + this.rand() * 10);
    else if ((r -= o.rest) < 0) this.begin('rest', 1.5 + this.rand() * 4);
    else if ((r -= o.groom) < 0) this.begin('groom', 2.5 + this.rand() * 4);
    else {
      this.begin('swim', 14);
      this.pickLanding(0.07, 0.3);
      const legs = 1 + Math.floor(this.rand() * 2.4);
      const b = this.terrain.bounds;
      this.route = [];
      for (let i = 1; i <= legs; i++) {
        const u = i / (legs + 1);
        const x = clamp(this.x + (this.target.x - this.x) * u + (this.rand() - 0.5) * 0.1, b.minX + 0.02, b.maxX - 0.02);
        const z = clamp(this.z + (this.target.z - this.z) * u + (this.rand() - 0.5) * 0.07, b.minZ + 0.02, b.maxZ - 0.02);
        const y = Math.min(this.terrain.surface(x, z) + 0.03 + this.rand() * 0.1, this.terrain.waterLevel - 0.03);
        this.route.push({ x, y, z });
      }
    }
  }

  private begin(activity: ShrimpActivity, duration: number) {
    this.activity = activity;
    this.timer = duration;
    this.burst = this.rand() * 0.5;
    this.bursting = activity === 'walk';
    if (activity === 'graze') this.target.x = this.heading;
  }

  /** Open gravel and stones are easier to feed on than the lawn, so most ideas of going there are dropped. */
  private avoids(x: number, z: number) {
    return gravelPath(x, z) < 0 && this.terrain.surface(x, z) < this.terrain.height(x, z) + 0.002 && this.rand() < 0.75;
  }

  private pickGroundTarget(spread: number) {
    for (let attempt = 0; attempt < 12; attempt++) {
      const a = this.heading + (this.rand() - 0.5) * 2 * spread * (0.4 + attempt / 12);
      const d = this.length * (1 + this.rand() * 4);
      const x = this.x + Math.sin(a) * d;
      const z = this.z + Math.cos(a) * d;
      if (this.avoids(x, z)) continue;
      if (this.terrain.clearance(x, z) > 0.008 && this.terrain.surfaceNormal(x, z).y > 0.6) {
        this.target = { x, y: 0, z };
        return;
      }
    }
    this.target = { x: this.x, y: 0, z: this.z };
  }

  private pickLanding(minDist: number, maxDist: number) {
    // Stones carry the best biofilm, so they are a favorite place to settle.
    const perches = this.terrain.perches;
    if (perches.length && this.rand() < 0.3) {
      const p = perches[Math.floor(this.rand() * perches.length)];
      if (Math.hypot(p.x - this.x, p.z - this.z) < maxDist * 1.3) {
        this.target = { ...p };
        return;
      }
    }
    for (let attempt = 0; attempt < 24; attempt++) {
      const a = this.heading + (this.rand() - 0.5) * Math.PI * (attempt < 8 ? 1.2 : 2);
      const d = minDist + this.rand() * (maxDist - minDist);
      const x = this.x + Math.sin(a) * d;
      const z = this.z + Math.cos(a) * d;
      if (this.avoids(x, z)) continue;
      if (this.terrain.clearance(x, z) > 0.008 && this.terrain.surfaceNormal(x, z).y > 0.8) {
        this.target = { x, y: this.terrain.surface(x, z), z };
        return;
      }
    }
    const b = this.terrain.bounds;
    const x = clamp(this.x, b.minX + 0.01, b.maxX - 0.01);
    const z = clamp(this.z, b.minZ + 0.01, b.maxZ - 0.01);
    this.target = { x, y: this.terrain.surface(x, z), z };
  }
}
