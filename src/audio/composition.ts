import { mulberry32 } from '../util/noise';

/** Four slow chords (MIDI notes, bass first) around D major; every voice moves by a small step. */
const CHORDS = [
  [38, 57, 61, 64, 66], // Dmaj9
  [35, 57, 61, 62, 66], // Bm9
  [43, 57, 59, 62, 66], // Gmaj9
  [45, 57, 59, 62, 64], // Asus
];
const CHORD_SECONDS = 11;
/** D major pentatonic across two octaves: fits every chord above. */
const MELODY = [66, 69, 71, 74, 76, 78, 81, 83, 86];
const BEAT = CHORD_SECONDS / 12;

const hertz = (midi: number) => 440 * 2 ** ((midi - 69) / 12);

/**
 * Endless generative background music: soft pads, sparse bell notes and the sound of water with a few bubbles.
 * Everything is synthesized here, so no recording has to be licensed. Works with live and offline audio contexts.
 */
export class Composition {
  readonly output: GainNode;
  private music: GainNode;
  private water: GainNode;
  private echo: GainNode;
  private rand: () => number;
  private chord = 0;
  private chordAt: number;
  private noteAt: number;
  private bubbleAt: number;
  private step = 3;

  constructor(private ctx: BaseAudioContext, seed: number) {
    this.rand = mulberry32(seed);
    this.output = ctx.createGain();
    const limiter = ctx.createDynamicsCompressor();
    limiter.threshold.value = -10;
    limiter.ratio.value = 8;
    this.music = ctx.createGain();
    this.water = ctx.createGain();
    this.echo = ctx.createGain();
    this.music.connect(limiter);
    this.water.connect(limiter);
    this.hall(this.echo, limiter, 4.5);
    limiter.connect(this.output);
    this.stream();
    this.chordAt = ctx.currentTime + 0.1;
    this.noteAt = this.chordAt + 4 * BEAT;
    this.bubbleAt = this.chordAt + 2;
  }

  /** Queue everything that starts before `until` (context time). */
  schedule(until: number) {
    while (this.chordAt < until) {
      this.pad(CHORDS[this.chord], this.chordAt);
      this.chord = (this.chord + 1) % CHORDS.length;
      this.chordAt += CHORD_SECONDS;
    }
    while (this.noteAt < until) {
      // Wander mostly by neighbouring notes, with long rests between short phrases.
      const jump = Math.round((this.rand() - 0.5) * 4.4);
      this.step = Math.min(MELODY.length - 1, Math.max(0, this.step + jump));
      this.bell(MELODY[this.step], this.noteAt, 0.5 + this.rand() * 0.5);
      this.noteAt += BEAT * (this.rand() < 0.3 ? 5 + Math.floor(this.rand() * 4) : 1 + Math.floor(this.rand() * 3));
    }
    while (this.bubbleAt < until) {
      const count = 1 + Math.floor(this.rand() * 4);
      for (let i = 0; i < count; i++) this.bubble(this.bubbleAt + i * (0.07 + this.rand() * 0.09));
      this.bubbleAt += 2.5 + this.rand() * 7;
    }
  }

  private pad(chord: number[], at: number) {
    const { ctx } = this;
    const end = at + CHORD_SECONDS + 5;
    const filter = ctx.createBiquadFilter();
    filter.type = 'lowpass';
    filter.frequency.setValueAtTime(350, at);
    filter.frequency.linearRampToValueAtTime(950, at + CHORD_SECONDS * 0.55);
    filter.frequency.linearRampToValueAtTime(300, end);
    const level = ctx.createGain();
    level.gain.setValueAtTime(0, at);
    level.gain.linearRampToValueAtTime(1, at + 4.5);
    level.gain.setValueAtTime(1, at + CHORD_SECONDS - 0.5);
    level.gain.linearRampToValueAtTime(0, end);
    filter.connect(level);
    level.connect(this.music);
    level.connect(this.echo);
    chord.forEach((note, i) => {
      // Two slightly detuned oscillators, one on each side, beat slowly against each other.
      for (const side of [-1, 1]) {
        const osc = ctx.createOscillator();
        osc.type = i === 0 ? 'sine' : 'triangle';
        osc.frequency.value = hertz(note);
        osc.detune.value = side * (3 + this.rand() * 3);
        const gain = ctx.createGain();
        gain.gain.value = i === 0 ? 0.075 : 0.026;
        const pan = ctx.createStereoPanner();
        pan.pan.value = i === 0 ? 0 : side * 0.6;
        osc.connect(gain).connect(pan).connect(filter);
        osc.start(at);
        osc.stop(end + 0.1);
      }
    });
  }

  private bell(note: number, at: number, velocity: number) {
    const { ctx } = this;
    const pan = ctx.createStereoPanner();
    pan.pan.value = (this.rand() - 0.5) * 1.1;
    pan.connect(this.music);
    pan.connect(this.echo);
    for (const [ratio, level, decay] of [[1, 0.07, 3.2], [2, 0.016, 1.6], [4.02, 0.006, 0.5]]) {
      const osc = ctx.createOscillator();
      osc.frequency.value = hertz(note) * ratio;
      const gain = ctx.createGain();
      gain.gain.setValueAtTime(0, at);
      gain.gain.linearRampToValueAtTime(level * velocity, at + 0.018);
      gain.gain.setTargetAtTime(0, at + 0.02, decay / 5);
      osc.connect(gain).connect(pan);
      osc.start(at);
      osc.stop(at + decay * 1.6);
    }
  }

  /** A rising bubble rings at a pitch that climbs quickly as it nears the surface. */
  private bubble(at: number) {
    const { ctx } = this;
    const osc = ctx.createOscillator();
    const from = 380 + this.rand() * 620;
    const length = 0.05 + this.rand() * 0.07;
    osc.frequency.setValueAtTime(from, at);
    osc.frequency.exponentialRampToValueAtTime(from * (1.6 + this.rand() * 0.7), at + length);
    const gain = ctx.createGain();
    gain.gain.setValueAtTime(0, at);
    gain.gain.linearRampToValueAtTime(0.012 + this.rand() * 0.014, at + 0.008);
    gain.gain.linearRampToValueAtTime(0, at + length);
    const pan = ctx.createStereoPanner();
    pan.pan.value = this.rand() * 1.4 - 0.7;
    osc.connect(gain).connect(pan).connect(this.water);
    pan.connect(this.echo);
    osc.start(at);
    osc.stop(at + length + 0.02);
  }

  /** Muffled murmur of circulating water: low-pass filtered noise that swells slowly. */
  private stream() {
    const { ctx } = this;
    const seconds = 9;
    const noise = ctx.createBuffer(2, seconds * ctx.sampleRate, ctx.sampleRate);
    const fade = Math.floor(ctx.sampleRate * 0.5);
    for (let c = 0; c < 2; c++) {
      const data = noise.getChannelData(c);
      let low = 0;
      const raw = new Float32Array(data.length + fade);
      for (let i = 0; i < raw.length; i++) raw[i] = low = low * 0.985 + (this.rand() * 2 - 1) * 0.06;
      data.set(raw.subarray(0, data.length));
      // Crossfade the ends so that the loop has no seam.
      for (let i = 0; i < fade; i++) data[i] = raw[i] * Math.sqrt(i / fade) + raw[data.length + i] * Math.sqrt(1 - i / fade);
    }
    const source = ctx.createBufferSource();
    source.buffer = noise;
    source.loop = true;
    const filter = ctx.createBiquadFilter();
    filter.type = 'lowpass';
    filter.frequency.value = 420;
    const gain = ctx.createGain();
    gain.gain.value = 0.045;
    const swell = ctx.createOscillator();
    swell.frequency.value = 0.07;
    const depth = ctx.createGain();
    depth.gain.value = 0.015;
    swell.connect(depth).connect(gain.gain);
    source.connect(filter).connect(gain).connect(this.water);
    source.start();
    swell.start();
  }

  /**
   * Soft, dark hall: eight delay lines that feed each other through low-pass filters.
   * Sounds much like a convolution reverb at a fraction of its processing cost.
   */
  private hall(input: AudioNode, output: AudioNode, seconds: number) {
    const { ctx } = this;
    const lines = [0.0437, 0.0531, 0.0613, 0.0677, 0.0743, 0.0811, 0.0887, 0.0971];
    // Householder feedback: each line gets itself minus a quarter of the sum, which keeps the energy constant.
    const shared = ctx.createGain();
    shared.gain.value = -2 / lines.length;
    lines.forEach((length, i) => {
      const delay = ctx.createDelay(0.2);
      delay.delayTime.value = length;
      const damp = ctx.createBiquadFilter();
      damp.type = 'lowpass';
      damp.frequency.value = 3200;
      damp.Q.value = -3.01; // in dB: no resonance, or the loop would grow
      const loss = ctx.createGain();
      loss.gain.value = 10 ** ((-3 * length) / seconds);
      const pan = ctx.createStereoPanner();
      pan.pan.value = i % 2 ? 0.8 : -0.8;
      const level = ctx.createGain();
      level.gain.value = 0.16;
      input.connect(delay).connect(damp).connect(loss);
      loss.connect(delay);
      loss.connect(shared).connect(delay);
      loss.connect(level).connect(pan).connect(output);
    });
  }
}
