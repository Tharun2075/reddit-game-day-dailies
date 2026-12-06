import './styles.css';

import { context, requestExpandedMode } from '@devvit/web/client';
import { StrictMode, useEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';
import type { TeaserResponse } from '../shared/types';
import { splashCta } from '../shared/polish';
import { fetchTeaser } from './api';

const playersLine = (n: number) =>
  n === 0 ? 'Be the first to play today' : `${n.toLocaleString('en-US')} ${n === 1 ? 'player' : 'players'} so far today`;

const Splash = () => {
  const [teaser, setTeaser] = useState<TeaserResponse | null>(null);

  useEffect(() => {
    // The teaser is decoration: on any failure the plain splash still works.
    fetchTeaser()
      .then(setTeaser)
      .catch(() => undefined);
  }, []);

  return (
    <main className="splash">
      <h1>MEDIAN</h1>
      <p>Guess where the crowd lands, then add your own answer.</p>
      {teaser && teaser.prompt ? (
        <figure className="splash-teaser">
          <figcaption>
            Q1 of {teaser.questionCount}
          </figcaption>
          <blockquote>{teaser.prompt}</blockquote>
        </figure>
      ) : (
        <div className="splash-teaser skeleton" aria-hidden="true" />
      )}
      <p className="splash-players" aria-live="polite">
        {teaser ? (
          <>
            <span className="live-dot" aria-hidden="true" />
            {playersLine(teaser.players)}
          </>
        ) : (
          <>Hi {context.username ? `u/${context.username}` : 'there'}, today&rsquo;s set is ready.</>
        )}
      </p>
      <button
        type="button"
        onClick={(e) => {
          try {
            void Promise.resolve(requestExpandedMode(e.nativeEvent, 'game')).catch(() => undefined);
          } catch {
            // Expansion needs a real tap; a refused request leaves the splash as it is.
          }
        }}
      >
        {splashCta(teaser)}
      </button>
    </main>
  );
};

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <Splash />
  </StrictMode>
);
