import { useEffect, useRef, useState } from 'react';
import type { RefObject } from 'react';
import { countUpValue } from '../shared/polish';

export function prefersReducedMotion(): boolean {
  try {
    return window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  } catch {
    return false;
  }
}

/** Rolls a number from its last shown value to `target` once `start` is true; jumps when motion is reduced. */
export function useCountUp(target: number, start: boolean, durationMs = 900): number {
  const [shown, setShown] = useState(() => (start && prefersReducedMotion() ? target : 0));
  const shownRef = useRef(shown);
  shownRef.current = shown;

  useEffect(() => {
    if (!start) return;
    const from = shownRef.current;
    if (from === target) return;
    if (prefersReducedMotion() || typeof requestAnimationFrame !== 'function') {
      setShown(target);
      return;
    }
    let raf = 0;
    const t0 = performance.now();
    const tick = (now: number) => {
      const t = (now - t0) / durationMs;
      setShown(countUpValue(from, target, t));
      if (t < 1) raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [target, start, durationMs]);

  return shown;
}

/** True once the element has scrolled into view (or right away when IntersectionObserver is missing). */
export function useInView(ref: RefObject<Element | null>): boolean {
  const [seen, setSeen] = useState(false);
  useEffect(() => {
    const el = ref.current;
    if (!el || seen) return;
    if (typeof IntersectionObserver !== 'function') {
      setSeen(true);
      return;
    }
    const io = new IntersectionObserver(
      (entries) => {
        if (entries.some((e) => e.isIntersecting)) {
          setSeen(true);
          io.disconnect();
        }
      },
      { threshold: 0.35 },
    );
    io.observe(el);
    return () => io.disconnect();
  }, [ref, seen]);
  return seen;
}

/**
 * Reveal stages: 0 hidden, 1 bars grow, 2 median line drops, 3 markers land, 4 score counts up.
 * Everything is shown at once when motion is reduced.
 */
export const STAGE_AT_MS = [0, 0, 700, 1050, 1750] as const;

export function useRevealStage(active: boolean, leadMs = 0): number {
  const [stage, setStage] = useState(0);
  useEffect(() => {
    if (!active) return;
    if (prefersReducedMotion()) {
      setStage(4);
      return;
    }
    const timers = STAGE_AT_MS.slice(1).map((at, i) =>
      window.setTimeout(() => setStage((s) => Math.max(s, i + 1)), leadMs + at),
    );
    return () => timers.forEach((t) => window.clearTimeout(t));
  }, [active, leadMs]);
  return stage;
}
