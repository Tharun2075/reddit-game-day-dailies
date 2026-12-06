import { describe, expect, it } from 'vitest';
import { MAX_GAIN, PLUCK_GAP_MS, createSoundEngine, pitchForValue } from '../src/client/sound';
import type { AudioLike } from '../src/client/sound';

function fake() {
  const calls = { ctx: 0, osc: 0, peak: 0, stored: new Map<string, string>(), clock: 1000 };
  const makeContext = (): AudioLike => {
    calls.ctx++;
    return {
      currentTime: 0,
      state: 'running',
      destination: {},
      createOscillator: () => {
        calls.osc++;
        return { type: '', frequency: { value: 0 }, connect() {}, start() {}, stop() {} };
      },
      createGain: () => ({
        gain: {
          value: 0,
          setValueAtTime() {},
          linearRampToValueAtTime(v: number) {
            calls.peak = Math.max(calls.peak, v);
          },
          exponentialRampToValueAtTime() {},
        },
        connect() {},
      }),
    };
  };
  const storage = () => ({
    getItem: (k: string) => calls.stored.get(k) ?? null,
    setItem: (k: string, v: string) => void calls.stored.set(k, v),
  });
  const engine = createSoundEngine({ makeContext, storage, now: () => calls.clock });
  return { calls, engine };
}

describe('sound', () => {
  it('is off by default and makes no sound and no AudioContext when off', () => {
    const { calls, engine } = fake();
    expect(engine.isOn()).toBe(false);
    engine.unlock();
    engine.pluck(0.5);
    engine.confirm();
    engine.finish();
    expect(calls.ctx).toBe(0);
    expect(calls.osc).toBe(0);
  });

  it('turning on is the only thing that starts the context, and the choice is remembered', () => {
    const { calls, engine } = fake();
    engine.setOn(true);
    expect(calls.ctx).toBe(1);
    expect(calls.stored.get('median.sound')).toBe('on');
    engine.setOn(false);
    const before = calls.osc;
    engine.confirm();
    expect(calls.osc).toBe(before);
    expect(calls.stored.get('median.sound')).toBe('off');
  });

  it('a remembered "on" waits for a tap before it creates the context', () => {
    const { calls } = fake();
    calls.stored.set('median.sound', 'on');
    const again = createSoundEngine({
      makeContext: () => {
        calls.ctx++;
        return null;
      },
      storage: () => ({ getItem: (k: string) => calls.stored.get(k) ?? null, setItem() {} }),
      now: () => 0,
    });
    expect(again.isOn()).toBe(true);
    expect(calls.ctx).toBe(0);
    again.unlock();
    expect(calls.ctx).toBe(1);
  });

  it('plays a 3-note phrase on finish, throttles the pluck, stays quiet', () => {
    const { calls, engine } = fake();
    engine.setOn(true);
    const afterToggle = calls.osc;
    engine.finish();
    expect(calls.osc - afterToggle).toBe(3);
    const base = calls.osc;
    engine.pluck(0.2);
    engine.pluck(0.3);
    expect(calls.osc - base).toBe(1);
    calls.clock += PLUCK_GAP_MS + 1;
    engine.pluck(0.4);
    expect(calls.osc - base).toBe(2);
    expect(calls.peak).toBeLessThanOrEqual(MAX_GAIN);
    expect(MAX_GAIN).toBeLessThanOrEqual(0.15);
  });

  it('pitch rises with the slider value', () => {
    expect(pitchForValue(0)).toBeLessThan(pitchForValue(0.5));
    expect(pitchForValue(0.5)).toBeLessThan(pitchForValue(1));
    expect(pitchForValue(Number.NaN)).toBe(pitchForValue(0));
  });

  it('survives blocked storage', () => {
    const e = createSoundEngine({
      makeContext: () => null,
      storage: () => {
        throw new Error('blocked');
      },
      now: () => 0,
    });
    expect(() => e.setOn(true)).not.toThrow();
  });
});
