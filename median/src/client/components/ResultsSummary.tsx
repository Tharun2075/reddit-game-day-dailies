import React, { useEffect, useRef, useState } from 'react';
import { formatDelta, mostDivisive } from '../../shared/polish';
import { provisionalNote, scoreMovedNote } from '../../shared/progress';
import { prefersReducedMotion, useCountUp } from '../motion';
import type {
  DayResultsPayload,
  Question,
  StreakInfo,
} from '../../shared/types';
import { HistogramReveal } from './HistogramReveal';
import { SharePanel } from './SharePanel';
import { SuggestAction } from './SuggestAction';

interface ResultsSummaryProps {
  subredditName: string;
  questions: Question[];
  results: DayResultsPayload;
  streak: StreakInfo;
  /** Score shown at submit; a line appears when the live score has moved since. */
  scoreAtSubmit?: number | null;
  refreshing: boolean;
  onRefresh: () => void;
}

export const ResultsSummary: React.FC<ResultsSummaryProps> = ({
  subredditName,
  questions,
  results,
  streak,
  scoreAtSubmit = null,
  refreshing,
  onRefresh,
}) => {
  // B4/B5: the total waits for the first card's reveal, then rolls; later refreshes roll from the old total.
  const [heroGo, setHeroGo] = useState(false);
  useEffect(() => {
    const t = window.setTimeout(() => setHeroGo(true), prefersReducedMotion() ? 0 : 1900);
    return () => window.clearTimeout(t);
  }, []);
  const shownTotal = useCountUp(results.totalScore, heroGo, 1100);

  const lastTotal = useRef(results.totalScore);
  const [delta, setDelta] = useState<{ value: number; key: number } | null>(null);
  useEffect(() => {
    if (results.totalScore === lastTotal.current) return;
    const value = results.totalScore - lastTotal.current;
    lastTotal.current = results.totalScore;
    setDelta({ value, key: Date.now() });
    const t = window.setTimeout(() => setDelta(null), 5000);
    return () => window.clearTimeout(t);
  }, [results.totalScore]);

  const questionMap = new Map(questions.map((q) => [q.id, q]));
  const divisive = mostDivisive(questions, results.results);

  return (
    <>
      <section className="card summary-hero">
        <div className="question-kicker" style={{ justifyContent: 'center' }}>
          Live Crowd Reveal · {results.dayKey} UTC
        </div>

        <div className="score-ring" aria-label={`${results.totalScore} out of ${results.maxScore}`}>
          <span className="score-big">{shownTotal}</span>
          <span className="score-max">/ {results.maxScore}</span>
          {delta && (
            <span
              key={delta.key}
              className={`delta-pill ${delta.value > 0 ? 'up' : delta.value < 0 ? 'down' : 'flat'}`}
              role="status"
            >
              {formatDelta(delta.value)} live
            </span>
          )}
        </div>

        <p className="summary-caption">
          Your score shifts live as more of r/{subredditName} votes today.
        </p>
        {provisionalNote(results.totalPlayers) && (
          <p className="provisional-note" role="note">{provisionalNote(results.totalPlayers)}</p>
        )}
        {scoreMovedNote(scoreAtSubmit, results.totalScore) && (
          <p className="provisional-note" role="note">{scoreMovedNote(scoreAtSubmit, results.totalScore)}</p>
        )}

        <div className="share-section" role="region" aria-label="Share your result">
          <h2 className="share-title">Share your result</h2>
          <SharePanel results={results} streak={streak} />
        </div>

        <div className="summary-meta-row">
          <span className="meta-chip">{results.totalPlayers} {results.totalPlayers === 1 ? 'player' : 'players'} today</span>
          <span className="meta-chip">Best streak: {streak.best}</span>
        </div>

        {divisive && (
          <p className="divisive-line">
            <span className="divisive-badge">Most divisive question</span> Q{divisive.index + 1}, {divisive.question.prompt}{' '}
            <span className="divisive-spread">(middle half of votes spans {divisive.spreadPct}% of the slider)</span>
          </p>
        )}

        <SuggestAction />

        <div className="live-row">
          <button type="button" className="link-btn" onClick={onRefresh} disabled={refreshing}>
            {refreshing ? 'Updating…' : 'Refresh live'}
          </button>
        </div>
      </section>

      <section className="reveal-list">
        {results.results.map((item, idx) => {
          const question = questionMap.get(item.questionId);
          if (!question) return null;
          return (
            <HistogramReveal
              key={item.questionId}
              index={idx}
              question={question}
              result={item}
            />
          );
        })}
      </section>


    </>
  );
};
