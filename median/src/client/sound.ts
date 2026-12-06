/**
 * Tiny single-instrument sound for MEDIAN, made with the Web Audio API (no audio files).
 * OFF by default; the choice is remembered in localStorage (every access in try/catch).
 * The AudioContext starts only inside a user tap (toggle on, or the first tap after a reload
 * with the sound remembered as on). Quiet (gain <= MAX_GAIN), short notes, no looping track.
 */

export const MAX_GAIN = 0.12;
const STORAGE_KEY = 'median.sound';
/** Throttle for the slider pluck, in ms. */
export const PLUCK_GAP_MS = 90;

/** Minor-pentatonic ladder (Hz), two octaves: any slider position sounds pleasant. */
const LADDER = [220.0, 261.63, 293.66, 329.63, 392.0, 440.0, 523.25, 587.33, 659.25, 783.99];

/** Pitch for a slider position 0..1 (clamped), snapped to the ladder. */
export function pitchForValue(frac: number): number {
  const f = Math.min(1, Math.max(0, Number.isFinite(frac) ? frac : 0));
  return LADDER[Math.round(f * (LADDER.length - 1))] ?? LADDER[0]!;
}

/** The slice of AudioContext the engine uses, so tests can pass a fake. */
export interface AudioLike {
  currentTime: number;
  state?: string;
  destination: unknown;
  resume?: () => Promise<void> | void;
  createOscillator: () => {
    type: string;
    frequency: { value: number };
    connect: (n: unknown) => void;
    start: (t?: number) => void;
    stop: (t?: number) => void;
  };
  createGain: () => {
    gain: {
      value: number;
      setValueAtTime: (v: number, t: number) => void;
      linearRampToValueAtTime: (v: number, t: number) => void;
      exponentialRampToValueAtTime: (v: number, t: number) => void;
    };
    connect: (n: unknown) => void;
  };
}

export interface SoundDeps {
  makeContext: () => AudioLike | null;
  storage: () => { getItem: (k: string) => string | null; setItem: (k: string, v: string) => void } | null;
  now: () => number;
}

export interface SoundEngine {
  isOn: () => boolean;
  /** Call from a tap handler: turning on creates the AudioContext right there. */
  setOn: (on: boolean) => void;
  /** Call from any user tap; creates the context if the sound was remembered as on. */
  unlock: () => void;
  pluck: (frac: number) => void;
  confirm: () => void;
  finish: () => void;
}

export function createSoundEngine(deps: SoundDeps): SoundEngine {
  let on = false;
  try {
    on = deps.storage()?.getItem(STORAGE_KEY) === 'on';
  } catch {
    on = false;
  }
  let ctx: AudioLike | null = null;
  let lastPluck = -Infinity;

  const ensure = (): AudioLike | null => {
    if (ctx) return ctx;
    try {
      ctx = deps.makeContext();
    } catch {
      ctx = null;
    }
    return ctx;
  };

  /** One soft pluck: triangle wave, fast attack, exponential decay. */
  const note = (hz: number, at: number, peak: number, dur: number) => {
    if (!on || !ctx) return;
    try {
      const osc = ctx.createOscillator();
      const g = ctx.createGain();
      osc.type = 'triangle';
      osc.frequency.value = hz;
      const level = Math.min(MAX_GAIN, peak);
      const t = ctx.currentTime + at;
      g.gain.setValueAtTime(0.0001, t);
      g.gain.linearRampToValueAtTime(level, t + 0.01);
      g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
      osc.connect(g);
      g.connect(ctx.destination);
      osc.start(t);
      osc.stop(t + dur + 0.05);
    } catch {
      // Sound is a nicety; never break the game.
    }
  };

  const ready = () => {
    if (!on) return false;
    if (!ctx) return false;
    if (ctx.state === 'suspended') void ctx.resume?.();
    return true;
  };

  return {
    isOn: () => on,
    setOn(next) {
      on = next;
      try {
        deps.storage()?.setItem(STORAGE_KEY, next ? 'on' : 'off');
      } catch {
        // Private mode or blocked storage: the choice just is not remembered.
      }
      if (next) {
        const c = ensure();
        if (c?.state === 'suspended') void c.resume?.();
        note(pitchForValue(0.5), 0, 0.09, 0.22);
      }
    },
    unlock() {
      if (!on || ctx) return;
      const c = ensure();
      if (c?.state === 'suspended') void c.resume?.();
    },
    pluck(frac) {
      if (!ready()) return;
      const t = deps.now();
      if (t - lastPluck < PLUCK_GAP_MS) return;
      lastPluck = t;
      note(pitchForValue(frac), 0, 0.08, 0.2);
    },
    confirm() {
      if (!ready()) return;
      note(pitchForValue(0.7), 0, 0.1, 0.25);
    },
    finish() {
      if (!ready()) return;
      note(pitchForValue(0.4), 0, 0.1, 0.28);
      note(pitchForValue(0.6), 0.16, 0.1, 0.28);
      note(pitchForValue(1), 0.32, 0.12, 0.5);
    },
  };
}

const browserCtx = (): AudioLike | null => {
  const w = window as unknown as { AudioContext?: new () => AudioLike; webkitAudioContext?: new () => AudioLike };
  const Ctor = w.AudioContext ?? w.webkitAudioContext;
  return Ctor ? new Ctor() : null;
};

/** The one engine the game uses. */
export const sound = createSoundEngine({
  makeContext: browserCtx,
  storage: () => {
    try {
      return window.localStorage;
    } catch {
      return null;
    }
  },
  now: () => Date.now(),
});
