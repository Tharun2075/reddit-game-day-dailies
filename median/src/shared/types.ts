import type { PlayProgress } from './progress.js';
export interface Question {
  id: string;
  prompt: string;
  min: number;
  max: number;
  step: number;
  unit: string;
  unitPosition?: 'prefix' | 'suffix';
  lowLabel: string;
  highLabel: string;
  defaultValue: number;
  /** 'community' = approved comment suggestion; absent = our seed bank. */
  source?: 'seed' | 'community';
  suggestedBy?: string;
}

export interface AnswerPair {
  questionId: string;
  guess: number;
  own: number;
}

export interface UserSubmission {
  dayKey: string;
  userId: string;
  username: string;
  submittedAt: string;
  answers: AnswerPair[];
}

export interface StreakInfo {
  current: number;
  best: number;
  lastPlayedDay: string | null;
}

export interface HistogramBin {
  start: number;
  end: number;
  label: string;
  count: number;
  percent: number;
}

export interface QuestionResult {
  questionId: string;
  totalResponses: number;
  median: number;
  bins: HistogramBin[];
  playerGuess: number;
  playerOwn: number;
  score: number;
  diffFromMedian: number;
  /** Dev-team early guesses for this question (never counted as players). */
  priorValues: number[];
  /** True while fewer than MIN_REAL_FOR_PURE_MEDIAN players answered: median includes the dev-team guesses. */
  priorIncluded: boolean;
}

export interface DayResultsPayload {
  dayKey: string;
  totalPlayers: number;
  totalScore: number;
  maxScore: number;
  results: QuestionResult[];
  computedAt: string;
}

export interface TodayResponse {
  dayKey: string;
  /** False on an older day's post: results only, no new answers. */
  isToday: boolean;
  subredditName: string;
  username: string;
  questions: Question[];
  hasPlayed: boolean;
  streak: StreakInfo;
  submission: UserSubmission | null;
  results: DayResultsPayload | null;
  /** Saved half-played state for today, so a reload resumes; null once played or on an old day. */
  progress: PlayProgress | null;
  /** Score shown when the player submitted, so a later visit can say it moved; null if not stored. */
  scoreAtSubmit: number | null;
  /** Link to today's post when this is an older day's post; null if today's post does not exist yet. */
  todayPostUrl: string | null;
}

export interface ProgressRequest {
  dayKey: string;
  progress: PlayProgress;
}

export interface SubmitRequest {
  dayKey: string;
  answers: AnswerPair[];
}

export interface SubmitResponse {
  ok: true;
  streak: StreakInfo;
  submission: UserSubmission;
  results: DayResultsPayload;
}

export interface ResultsResponse {
  dayKey: string;
  results: DayResultsPayload;
}

export interface ApiErrorResponse {
  error: string;
  code?: string;
}

/** Cheap, cached splash teaser: question 1 and the player count so far. */
export interface TeaserResponse {
  dayKey: string;
  prompt: string;
  questionCount: number;
  players: number;
  /** The viewer's live total once they played this day, else null. */
  myScore: number | null;
  maxScore: number;
}

/** Preview of the score comment (GET) and the result of posting it (POST). */
export interface ShareResponse {
  text: string;
  alreadyShared: boolean;
  commentUrl?: string;
}
