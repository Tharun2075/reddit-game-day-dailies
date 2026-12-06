// Tiny Web Audio sound: one light paper/wood tap voice, no audio files.
// OFF by default; the AudioContext is created only on a user tap on the
// speaker toggle (or later, once the player turned sound on); gain <= 0.15;
// short notes only, no looping track.

export const SOUND_KEY = 'crease-sound'
export const MAX_GAIN = 0.15

export type SoundEvent = 'fold' | 'punch' | 'finish'

type StorageLike = {
  getItem(k: string): string | null
  setItem(k: string, v: string): void
}
type OscLike = {
  type: string
  frequency: {
    value: number
    setValueAtTime(v: number, t: number): unknown
    exponentialRampToValueAtTime(v: number, t: number): unknown
  }
  connect(n: unknown): unknown
  start(t: number): void
  stop(t: number): void
}
type GainLike = {
  gain: {
    value: number
    setValueAtTime(v: number, t: number): unknown
    exponentialRampToValueAtTime(v: number, t: number): unknown
  }
  connect(n: unknown): unknown
}
export type AudioCtxLike = {
  currentTime: number
  destination: unknown
  state?: string
  resume?(): unknown
  createOscillator(): OscLike
  createGain(): GainLike
}

/** [start offset s, Hz, length s, peak gain, end Hz] */
type Note = [number, number, number, number, number]

export const PHRASES: Record<SoundEvent, Note[]> = {
  // soft wooden tap: short, drops in pitch
  fold: [[0, 330, 0.07, 0.1, 180]],
  // firmer low tap with a tiny click on top
  punch: [
    [0, 200, 0.09, 0.15, 110],
    [0.01, 900, 0.025, 0.05, 600],
  ],
  // three rising notes
  finish: [
    [0, 392, 0.14, 0.12, 392],
    [0.15, 494, 0.14, 0.12, 494],
    [0.3, 659, 0.22, 0.12, 659],
  ],
}

export function readSoundPref(storage: StorageLike | null): boolean {
  try {
    return storage?.getItem(SOUND_KEY) === 'on'
  } catch {
    return false
  }
}

export function createSound(opts: {
  storage: StorageLike | null
  makeContext: () => AudioCtxLike | null
}) {
  let on = readSoundPref(opts.storage)
  let ctx: AudioCtxLike | null = null

  function ensure(): AudioCtxLike | null {
    if (!ctx) {
      try {
        ctx = opts.makeContext()
      } catch {
        ctx = null
      }
    }
    if (ctx?.state === 'suspended') {
      try {
        ctx.resume?.()
      } catch {
        /* ignore */
      }
    }
    return ctx
  }

  function play(ev: SoundEvent): boolean {
    if (!on) return false
    const c = ensure()
    if (!c) return false
    try {
      const t0 = c.currentTime
      for (const [off, f0, len, peak, f1] of PHRASES[ev]) {
        const osc = c.createOscillator()
        const g = c.createGain()
        const level = Math.min(peak, MAX_GAIN)
        osc.type = 'triangle'
        osc.frequency.setValueAtTime(f0, t0 + off)
        if (f1 !== f0)
          osc.frequency.exponentialRampToValueAtTime(f1, t0 + off + len)
        g.gain.setValueAtTime(level, t0 + off)
        g.gain.exponentialRampToValueAtTime(0.0001, t0 + off + len)
        osc.connect(g)
        g.connect(c.destination)
        osc.start(t0 + off)
        osc.stop(t0 + off + len + 0.02)
      }
      return true
    } catch {
      return false
    }
  }

  return {
    isOn: () => on,
    /** Call from a user tap: the first tap that turns sound on creates the context. */
    setOn(v: boolean) {
      on = v
      try {
        opts.storage?.setItem(SOUND_KEY, v ? 'on' : 'off')
      } catch {
        /* storage blocked: the choice lasts for this visit only */
      }
      if (v) {
        ensure()
        play('fold')
      }
    },
    toggle() {
      this.setOn(!on)
      return on
    },
    play,
  }
}
