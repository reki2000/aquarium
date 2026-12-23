import { Composition } from './composition';

/** Seconds queued ahead, enough to bridge long frames. */
const AHEAD = 2;
const FADE = 1.2;
const ON_KEY = 'aqualium.music';
const VOLUME_KEY = 'aqualium.volume';

function load(key: string) {
  try {
    return localStorage.getItem(key);
  } catch {
    return null; // storage can be blocked
  }
}
function save(key: string, value: string) {
  try {
    localStorage.setItem(key, value);
  } catch {
    /* the choice then lasts for this visit only */
  }
}

/**
 * Background music with a button. Browsers only allow sound after a user gesture, so it starts with the first
 * click, tap or key press unless it was switched off on an earlier visit.
 */
export class Music {
  private wanted = load(ON_KEY) !== 'off';
  private level: number;
  private ctx: AudioContext | null = null;
  private composition: Composition | null = null;
  private timer = 0;
  private stopping = 0;

  constructor(private button: HTMLButtonElement) {
    const stored = Number(load(VOLUME_KEY) ?? NaN);
    this.level = Number.isFinite(stored) ? Math.min(1, Math.max(0, stored)) : 0.6;
    button.addEventListener('click', () => this.toggle());
    // Kept for good: some keys do not unlock sound, and phones may stop it for a call.
    const gesture = (e: Event) => {
      // The button decides for itself what its own click means.
      if (e.target instanceof Node && button.contains(e.target)) return;
      if (this.wanted && !document.hidden && this.ctx?.state !== 'running') this.play();
    };
    for (const type of ['pointerup', 'keydown']) addEventListener(type, gesture, true);
    document.addEventListener('visibilitychange', () => {
      if (!this.ctx) return;
      if (document.hidden) this.pause(0);
      else if (this.wanted) this.play();
    });
    this.show();
  }

  get playing() {
    return this.timer !== 0;
  }

  get volume() {
    return this.level;
  }

  set volume(value: number) {
    this.level = value;
    save(VOLUME_KEY, String(value));
    if (this.playing) this.fade(this.target, 0.1);
  }

  toggle() {
    this.wanted = !this.playing;
    save(ON_KEY, this.wanted ? 'on' : 'off');
    if (this.wanted) this.play();
    else this.pause(FADE);
  }

  /** Loudness is perceived roughly logarithmically. */
  private get target() {
    return this.level * this.level * 2;
  }

  private play() {
    clearTimeout(this.stopping);
    if (!this.ctx) {
      this.ctx = new AudioContext({ latencyHint: 'playback' });
      this.composition = new Composition(this.ctx, Date.now() >>> 0);
      this.composition.output.gain.value = 0;
      this.composition.output.connect(this.ctx.destination);
    }
    void this.ctx.resume();
    if (this.playing) return;
    const queue = () => this.composition!.schedule(this.ctx!.currentTime + AHEAD);
    queue();
    this.timer = window.setInterval(queue, 400);
    this.fade(this.target, FADE * 2);
    this.show();
  }

  /** Suspending the context stops all audio processing; the music resumes where it was. */
  private pause(fade: number) {
    if (!this.playing) return;
    clearInterval(this.timer);
    this.timer = 0;
    this.fade(0, fade);
    this.stopping = window.setTimeout(() => void this.ctx!.suspend(), fade * 1000 + 50);
    this.show();
  }

  private fade(to: number, seconds: number) {
    const gain = this.composition!.output.gain;
    const now = this.ctx!.currentTime;
    gain.cancelScheduledValues(now);
    gain.setValueAtTime(gain.value, now);
    gain.linearRampToValueAtTime(to, now + Math.max(0.02, seconds));
  }

  private show() {
    this.button.textContent = this.playing ? '♪ Music on' : '♪ Music off';
    this.button.setAttribute('aria-pressed', String(this.playing));
  }
}
