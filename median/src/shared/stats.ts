import type { HistogramBin, Question } from './types.js';

export function getUtcDayKey(date: Date = new Date()): string {
  const year = date.getUTCFullYear();
  const month = String(date.getUTCMonth() + 1).padStart(2, '0');
  const day = String(date.getUTCDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

export function addUtcDays(dayKey: string, deltaDays: number): string {
  const [y = 1970, m = 1, d = 1] = dayKey.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d + deltaDays));
  return getUtcDayKey(dt);
}

export function snapToQuestionStep(question: Question, rawValue: number): number {
  const clamped = Math.min(question.max, Math.max(question.min, rawValue));
  const steps = Math.round((clamped - question.min) / question.step);
  const snapped = question.min + steps * question.step;
  return Number(Math.min(question.max, Math.max(question.min, snapped)).toFixed(4));
}

export function formatQuestionValue(question: Question, value: number): string {
  // An integer step still shows an even-crowd median like 2.5 instead of rounding it away.
  const rounded = Number.isInteger(question.step) && Number.isInteger(value)
    ? String(value)
    : Number(value.toFixed(1)).toString();
  if (question.unitPosition === 'prefix') {
    return `${question.unit}${rounded}`;
  }
  return `${rounded}${question.unit}`;
}

export function computeMedianFromCounts(counts: Record<string, number>): {
  median: number | null;
  total: number;
} {
  const entries = Object.entries(counts)
    .map(([val, count]) => ({ value: Number(val), count: Number(count) }))
    .filter((item) => Number.isFinite(item.value) && item.count > 0)
    .sort((a, b) => a.value - b.value);

  const total = entries.reduce((sum, item) => sum + item.count, 0);
  if (total === 0) {
    return { median: null, total: 0 };
  }

  const lowerTarget = Math.floor((total - 1) / 2);
  const upperTarget = Math.floor(total / 2);

  let cumulative = 0;
  let lowerVal = entries[0]!.value;
  let upperVal = entries[0]!.value;
  let foundLower = false;

  for (const entry of entries) {
    cumulative += entry.count;
    if (!foundLower && cumulative > lowerTarget) {
      lowerVal = entry.value;
      foundLower = true;
    }
    if (cumulative > upperTarget) {
      upperVal = entry.value;
      break;
    }
  }

  const median = Number(((lowerVal + upperVal) / 2).toFixed(2));
  return { median, total };
}

export function buildHistogram(
  question: Question,
  counts: Record<string, number>,
  desiredBins = 10
): HistogramBin[] {
  const range = question.max - question.min;
  const discreteSteps = Math.round(range / question.step) + 1;
  const binCount = Math.max(4, Math.min(desiredBins, discreteSteps));
  const binWidth = range / binCount;

  const bins: HistogramBin[] = Array.from({ length: binCount }, (_, index) => {
    const start = question.min + index * binWidth;
    const end = index === binCount - 1 ? question.max : question.min + (index + 1) * binWidth;
    return {
      start: Number(start.toFixed(2)),
      end: Number(end.toFixed(2)),
      label: `${formatQuestionValue(question, start)}–${formatQuestionValue(question, end)}`,
      count: 0,
      percent: 0,
    };
  });

  let total = 0;
  for (const [rawValue, rawCount] of Object.entries(counts)) {
    const value = Number(rawValue);
    const count = Number(rawCount);
    if (!Number.isFinite(value) || count <= 0) continue;

    const ratio = range === 0 ? 0 : (value - question.min) / range;
    const index = Math.min(binCount - 1, Math.max(0, Math.floor(ratio * binCount)));
    bins[index]!.count += count;
    total += count;
  }

  if (total > 0) {
    for (const bin of bins) {
      bin.percent = Math.round((bin.count / total) * 100);
    }
  }

  return bins;
}

export function scoreGuess(question: Question, guess: number, median: number): number {
  const range = Math.max(question.max - question.min, 1);
  const diff = Math.abs(guess - median);
  const normalizedError = diff / range;
  const rawScore = 100 * Math.max(0, 1 - normalizedError * 2.2);
  return Math.round(rawScore);
}

export function valueToPercent(question: Question, value: number): number {
  const range = Math.max(question.max - question.min, 1);
  const pct = ((value - question.min) / range) * 100;
  return Math.min(100, Math.max(0, pct));
}
