import React from 'react';

/** Always-visible two-step cue so a first-time player knows what each question asks. */
export const StepCue: React.FC<{ phase: 'guess' | 'own' }> = ({ phase }) => (
  <ol className="step-cue" aria-label="How each question works">
    <li className={phase === 'guess' ? 'active guess' : 'done'} aria-current={phase === 'guess' ? 'step' : undefined}>
      1. Predict the crowd&rsquo;s median
    </li>
    <li className="step-arrow" aria-hidden="true">
      →
    </li>
    <li className={phase === 'own' ? 'active own' : ''} aria-current={phase === 'own' ? 'step' : undefined}>
      2. Give your own answer
    </li>
  </ol>
);
