import React from 'react';
import { tickValues } from '../../shared/polish';
import { formatQuestionValue, valueToPercent } from '../../shared/stats';
import type { Question } from '../../shared/types';
import { sound } from '../sound';

interface SliderControlProps {
  question: Question;
  value: number;
  mode: 'guess' | 'own';
  onChange: (nextValue: number) => void;
  /** Earlier guess, shown as a faint notch while the player sets their own answer. */
  ghostValue?: number;
  /** True until the player moves this slider: the thumb sits mid-range and the readout says so. */
  untouched?: boolean;
}

/** Track position that lines up with the native thumb centre (thumb is 30px wide). */
const trackLeft = (pct: number) => `calc(15px + (100% - 30px) * ${pct / 100})`;

export const SliderControl: React.FC<SliderControlProps> = ({
  question,
  value,
  mode,
  onChange,
  ghostValue,
  untouched = false,
}) => {
  const ticks = React.useMemo(() => tickValues(question), [question]);
  return (
    <div className={`slider-wrap ${mode}${untouched ? ' untouched' : ''}`}>
      <div className="slider-readout">
        <span className="slider-value">{untouched ? 'Drag to answer' : formatQuestionValue(question, value)}</span>
      </div>

      <div className="slider-track">
        <div className="slider-deco" aria-hidden="true">
          {ticks.map((t) => (
            <span key={t} className="slider-tick" style={{ left: trackLeft(valueToPercent(question, t)) }} />
          ))}
          {ghostValue !== undefined ? (
            <span className="slider-ghost" style={{ left: trackLeft(valueToPercent(question, ghostValue)) }}>
              <span className="slider-ghost-label">guess {formatQuestionValue(question, ghostValue)}</span>
            </span>
          ) : null}
        </div>
        <input
        className="slider-input"
        type="range"
        min={question.min}
        max={question.max}
        step={question.step}
        value={value}
        aria-valuetext={formatQuestionValue(question, value)}
        aria-label={mode === 'guess' ? 'Guess subreddit median' : 'Your own answer'}
        onChange={(e) => {
          const v = Number(e.target.value);
          sound.pluck(valueToPercent(question, v) / 100);
          onChange(v);
        }}
        onPointerUp={(e) => untouched && onChange(Number(e.currentTarget.value))}
        onKeyUp={(e) => untouched && e.key.startsWith('Arrow') && onChange(Number(e.currentTarget.value))}
        />
      </div>

      <div className="slider-endpoints">
        <div className="slider-endpoint">
          <strong>{formatQuestionValue(question, question.min)}</strong>
          <span>{question.lowLabel}</span>
        </div>
        <div className="slider-endpoint right">
          <strong>{formatQuestionValue(question, question.max)}</strong>
          <span>{question.highLabel}</span>
        </div>
      </div>
    </div>
  );
};
