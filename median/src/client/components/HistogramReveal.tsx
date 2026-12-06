import React, { useRef } from 'react';
import { useCountUp, useInView, useRevealStage } from '../motion';
import { formatQuestionValue, valueToPercent } from '../../shared/stats';
import type { Question, QuestionResult } from '../../shared/types';

interface HistogramRevealProps {
  index: number;
  question: Question;
  result: QuestionResult;
}

export const HistogramReveal: React.FC<HistogramRevealProps> = ({
  index,
  question,
  result,
}) => {
  const cardRef = useRef<HTMLElement>(null);
  const inView = useInView(cardRef);
  // Cards already on screen at load play one after another; later ones play when scrolled to.
  const stage = useRevealStage(inView, index < 2 ? 120 + index * 450 : 80);
  const revealed = stage >= 1;
  const shownScore = useCountUp(result.score, stage >= 4, 700);

  const maxBinCount = Math.max(1, ...result.bins.map((b) => b.count));
  const medianPct = valueToPercent(question, result.median);
  const guessPct = valueToPercent(question, result.playerGuess);
  const ownPct = valueToPercent(question, result.playerOwn);
  const markersClose = Math.abs(guessPct - ownPct) < 6;

  return (
    <article
      ref={cardRef}
      className={`card reveal-card stage-${stage}`}
      style={{ animationDelay: `${index * 70}ms` }}
    >
      <div className="reveal-header">
        <h3 className="reveal-prompt">
          {index + 1}. {question.prompt}
        </h3>
        <span className={`reveal-score-pill${stage >= 4 ? ' landed' : ''}`} aria-label={`${result.score} out of 100`}>
          {shownScore} / 100
        </span>
      </div>

      <div className="histogram-box">
        <div className="histogram-plot">
        <div className="histogram-bars">
          {result.bins.map((bin, binIdx) => {
            const heightPct = Math.max(4, Math.round((bin.count / maxBinCount) * 100));
            const containsMedian =
              result.median >= bin.start &&
              (result.median < bin.end ||
                (binIdx === result.bins.length - 1 && result.median <= bin.end));

            return (
              <div
                key={`${bin.start}-${bin.end}`}
                className="histogram-bar-col"
                title={`${bin.label}: ${bin.count} votes`}
              >
                <div
                  className={`histogram-bar${containsMedian ? ' contains-median' : ''}`}
                  style={{
                    height: revealed ? `${heightPct}%` : '4%',
                    transitionDelay: `${binIdx * 28}ms`,
                  }}
                />
              </div>
            );
          })}
        </div>

        <div
          className={`median-line${stage >= 2 ? ' visible' : ''}`}
          style={{ left: `${medianPct}%` }}
        >
          <span className={`median-tag align-${medianPct < 18 ? 'left' : medianPct > 82 ? 'right' : 'center'}`}>
            Median {formatQuestionValue(question, result.median)}
          </span>
        </div>

        <div
          className={`marker-pin guess${stage >= 3 ? ' visible' : ''}`}
          style={{ left: `${guessPct}%` }}
          title={`Your guess: ${formatQuestionValue(question, result.playerGuess)}`}
        >
          <span className="marker-dot" />
        </div>

        <div
          className={`marker-pin own${stage >= 3 ? ' visible' : ''}${markersClose ? ' nudged' : ''}`}
          style={{ left: `${ownPct}%` }}
          title={`Your answer: ${formatQuestionValue(question, result.playerOwn)}`}
        >
          <span className="marker-dot" />
        </div>
        </div>

        <div className="histogram-axis">
          <span>{formatQuestionValue(question, question.min)}</span>
          <span>{result.totalResponses} {result.totalResponses === 1 ? 'vote' : 'votes'}</span>
          <span>{formatQuestionValue(question, question.max)}</span>
        </div>
      </div>

      {result.priorIncluded && (
        <p className="prior-note">
          Median includes {result.priorValues.length} early guesses from the dev team (
          {result.priorValues.map((v) => formatQuestionValue(question, v)).join(', ')}) until 5
          players answer. They are not counted as votes.
        </p>
      )}
      {question.source === 'community' && question.suggestedBy && (
        <p className="prior-note">Suggested by u/{question.suggestedBy}, approved by the mods.</p>
      )}

      <div className="legend-grid">
        <div className="legend-item">
          <span className="legend-label">
            <span className="swatch median" />
            Median
          </span>
          <span className="legend-value">
            {formatQuestionValue(question, result.median)}
          </span>
        </div>

        <div className="legend-item">
          <span className="legend-label">
            <span className="swatch guess" />
            Your Guess
          </span>
          <span className="legend-value">
            {formatQuestionValue(question, result.playerGuess)}
          </span>
        </div>

        <div className="legend-item">
          <span className="legend-label">
            <span className="swatch own" />
            Your Vote
          </span>
          <span className="legend-value">
            {formatQuestionValue(question, result.playerOwn)}
          </span>
        </div>
      </div>
    </article>
  );
};
