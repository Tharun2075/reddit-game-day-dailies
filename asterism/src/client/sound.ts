// Soft star chimes (Web Audio, no files, no loops). Off by default; the AudioContext is made only on the
// first chime, and every chime comes from a tap, so it is always created after a user gesture.

/** The slice of AudioContext used here, so tests can pass a fake. */
export type AudioLike = {
  currentTime: number;
  destination: unknown;
  createOscillator(): { type: string; frequency: { value: number }; connect(n: unknown): unknown; start(t: number): void; stop(t: number): void };
  createGain(): { gain: { setValueAtTime(v: number, t: number): void; linearRampToValueAtTime(v: number, t: number): void; exponentialRampToValueAtTime(v: number, t: number): void }; connect(n: unknown): unknown };
};

export const MAX_GAIN = 0.15;
const CHIME_GAIN = 0.07;
// C major pentatonic, two octaves: every pair of notes sounds fine together.
const SCALE = [523.25, 587.33, 659.25, 783.99, 880, 1046.5, 1174.66, 1318.51, 1567.98, 1760];

export function createSound(isOn: () => boolean, makeCtx: () => AudioLike) {
  let ctx: AudioLike | null = null;
  const tone = (freq: number, delay: number, gain: number, len: number) => {
    if (!isOn()) return;
    try {
      ctx ??= makeCtx();
      const ac = ctx;
      const t0 = ac.currentTime + delay;
      const osc = ac.createOscillator();
      const g = ac.createGain();
      osc.type = 'sine';
      osc.frequency.value = freq;
      g.gain.setValueAtTime(0, t0);
      g.gain.linearRampToValueAtTime(Math.min(MAX_GAIN, gain), t0 + 0.015);
      g.gain.exponentialRampToValueAtTime(0.0001, t0 + len);
      (osc.connect(g) as { connect(n: unknown): unknown }).connect(ac.destination);
      osc.start(t0);
      osc.stop(t0 + len + 0.05);
    } catch { /* no audio */ }
  };
  return {
    /** One soft chime per linked star; brighter stars ring higher. */
    star(brightness: number): void {
      const i = Math.round(Math.max(0, Math.min(1, brightness)) * (SCALE.length - 1));
      tone(SCALE[i]!, 0, CHIME_GAIN, 0.6);
    },
    /** A 3-note rising phrase when the sky is solved. */
    solved(): void {
      [523.25, 659.25, 783.99].forEach((f, i) => tone(f, i * 0.14, CHIME_GAIN + 0.02, 1.1));
    },
    /** One low soft note on a miss. */
    miss(): void {
      tone(392, 0, CHIME_GAIN * 0.8, 0.5);
    },
  };
}
