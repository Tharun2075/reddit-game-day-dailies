import React, { useCallback, useEffect, useRef, useState } from 'react';
import { navigateTo } from '@devvit/web/client';
import { streakLabel } from '../shared/polish';
import {
  canAdvance,
  completedAnswers,
  initialProgress,
  neutralValue,
  sanitizeProgress,
  DAILY_POST_UTC,
} from '../shared/progress';
import type { PlayProgress } from '../shared/progress';
import { formatQuestionValue } from '../shared/stats';
import type { TodayResponse } from '../shared/types';
import { sound } from './sound';
import { fetchLiveResults, fetchToday, saveProgress, submitAnswers } from './api';
import { ResultsSummary } from './components/ResultsSummary';
import { StepCue } from './components/StepCue';
import { SliderControl } from './components/SliderControl';

export const App: React.FC = () => {
  const [data, setData] = useState<TodayResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const [progress, setProgress] = useState<PlayProgress>({ index: 0, phase: 'guess', drafts: [] });
  const { index: currentIndex, phase } = progress;
  const [submitting, setSubmitting] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [soundOn, setSoundOn] = useState(() => sound.isOn());

  const loadToday = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const payload = await fetchToday();
      setData(payload);

      // Resume the server-saved position; sliders nobody moved stay unset (neutral, locked button).
      setProgress(
        payload.progress
          ? sanitizeProgress(payload.questions, payload.progress)
          : initialProgress(payload.questions)
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to load MEDIAN.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadToday();
  }, [loadToday]);

  const handleRefreshLive = async () => {
    if (!data) return;
    setRefreshing(true);
    setError(null);
    try {
      const live = await fetchLiveResults(data.dayKey);
      setData((prev) => (prev ? { ...prev, results: live.results } : prev));
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not refresh live median.');
    } finally {
      setRefreshing(false);
    }
  };

  // A remembered 'sound on' starts its audio only after the first tap of this visit.
  useEffect(() => {
    const unlock = () => sound.unlock();
    window.addEventListener('pointerdown', unlock, { once: true });
    return () => window.removeEventListener('pointerdown', unlock);
  }, []);

  // Desktop keys: Enter locks/advances, Escape steps back. Set after the handlers below.
  const keyHandler = useRef<(e: KeyboardEvent) => void>(() => {});
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => keyHandler.current(e);
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);

  if (loading) {
    return (
      <main className="app-shell">
        <div className="center-state">
          <div className="spinner" />
          <p className="brand-meta">Loading today’s 5 questions…</p>
        </div>
      </main>
    );
  }

  if (!data) {
    return (
      <main className="app-shell">
        <div className="center-state">
          <div className="error-banner" role="alert">{error ?? 'Something went wrong.'}</div>
          <button type="button" className="btn btn-guess" onClick={() => void loadToday()}>
            Try Again
          </button>
        </div>
      </main>
    );
  }

  const currentQuestion = data.questions[currentIndex];
  const currentDraft = progress.drafts[currentIndex];
  const ready = canAdvance(currentDraft, phase);

  const updateCurrentField = (field: 'guess' | 'own', value: number) => {
    setProgress((prev) => ({
      ...prev,
      drafts: prev.drafts.map((d, i) => (i === prev.index ? { ...d, [field]: value } : d)),
    }));
  };

  // Every step change is saved on the server, so reload or Back never loses answers.
  const moveTo = (next: PlayProgress) => {
    setProgress(next);
    void saveProgress({ dayKey: data.dayKey, progress: next }).catch(() => {});
  };

  const handlePrimaryAction = async () => {
    if (!currentQuestion || !ready) return;

    if (phase === 'guess') {
      sound.confirm();
      moveTo({ ...progress, phase: 'own' });
      return;
    }

    const isLast = currentIndex === data.questions.length - 1;
    if (!isLast) {
      sound.confirm();
      moveTo({ ...progress, index: currentIndex + 1, phase: 'guess' });
      return;
    }

    const answers = completedAnswers(progress);
    if (!answers) return;
    setSubmitting(true);
    setError(null);
    try {
      const response = await submitAnswers({
        dayKey: data.dayKey,
        answers,
      });

      setData((prev) =>
        prev
          ? {
              ...prev,
              hasPlayed: true,
              streak: response.streak,
              submission: response.submission,
              results: response.results,
            }
          : prev
      );
      sound.finish();
    } catch (err) {
      const typed = err as Error & { code?: string };
      if (typed.code === 'ALREADY_PLAYED' || typed.code === 'DAY_ROLLOVER') {
        await loadToday();
        if (typed.code === 'DAY_ROLLOVER') {
          setError('Midnight UTC passed while you played, so here is the new day\'s set.');
        }
        return;
      }
      setError(typed.message || 'Could not submit answers.');
    } finally {
      setSubmitting(false);
    }
  };

  const handleBack = () => {
    if (phase === 'own') {
      moveTo({ ...progress, phase: 'guess' });
      return;
    }
    if (currentIndex > 0) {
      moveTo({ ...progress, index: currentIndex - 1, phase: 'own' });
    }
  };

  keyHandler.current = (e) => {
    if (data.hasPlayed || !data.isToday || submitting) return;
    if (e.key === 'Enter' && document.activeElement?.tagName !== 'BUTTON') {
      e.preventDefault();
      void handlePrimaryAction();
    } else if (e.key === 'Escape' && (currentIndex > 0 || phase === 'own')) {
      e.preventDefault();
      handleBack();
    }
  };

  return (
    <main className="app-shell">
      <header className="top-bar">
        <div className="brand-block">
          <h1 className="brand-title">MEDIAN</h1>
          <span className="brand-meta">
            r/{data.subredditName} · {data.dayKey} UTC
          </span>
        </div>

        <div className="top-actions">
          <button
            type="button"
            className="sound-toggle"
            aria-pressed={soundOn}
            aria-label={soundOn ? 'Sound on. Tap to turn off' : 'Sound off. Tap to turn on'}
            title={soundOn ? 'Sound on' : 'Sound off'}
            onClick={() => {
              const next = !sound.isOn();
              sound.setOn(next);
              setSoundOn(next);
            }}
          >
            <span aria-hidden="true">{soundOn ? '🔊' : '🔇'}</span>
          </button>
          <div
            className="streak-pill"
            title={`Days in a row you played MEDIAN. Best: ${data.streak.best}`}
            aria-label={`${streakLabel(data.streak.current)}, best ${data.streak.best}`}
          >
            <span aria-hidden="true">🔥</span>
            <span>{streakLabel(data.streak.current)}</span>
          </div>
        </div>
      </header>

      {error && <div className="error-banner" role="alert">{error}</div>}

      {!data.isToday && (
        <div className="archive-note" role="status">
          This post is the {data.dayKey} set, and that day is over.{' '}
          {data.todayPostUrl ? (
            <button type="button" className="link-btn" onClick={() => navigateTo(data.todayPostUrl!)}>
              Play today&rsquo;s five questions &rarr;
            </button>
          ) : (
            <>Today&rsquo;s post appears at {DAILY_POST_UTC}.</>
          )}
        </div>
      )}
      {data.hasPlayed && data.results ? (
        <ResultsSummary
          subredditName={data.subredditName}
          questions={data.questions}
          results={data.results}
          streak={data.streak}
          scoreAtSubmit={data.scoreAtSubmit}
          refreshing={refreshing}
          onRefresh={() => void handleRefreshLive()}
        />
      ) : !data.isToday ? null : (
        currentQuestion &&
        currentDraft && (
          <>
            <div className="progress-track" aria-label="Question progress">
              {data.questions.map((q, idx) => {
                let stateClass = '';
                if (idx < currentIndex) stateClass = 'done';
                else if (idx === currentIndex) {
                  stateClass = phase === 'guess' ? 'active-guess' : 'active-own';
                }
                return (
                  <div key={q.id} className={`progress-seg ${stateClass}`}>
                    <div className="progress-seg-fill" />
                  </div>
                );
              })}
            </div>

            <section
              key={currentQuestion.id}
              className="card question-card"
            >
              <div className="question-kicker">
                <span>
                  Question {currentIndex + 1} of {data.questions.length}
                </span>
                <span className={`phase-badge ${phase}`}>
                  {phase === 'guess' ? '1. Guess Crowd' : '2. Your Answer'}
                </span>
              </div>

              <StepCue phase={phase} />

              <h2 className="question-prompt">{currentQuestion.prompt}</h2>

              <p className="phase-hint">
                {phase === 'guess'
                  ? `Where will the middle (median) of r/${data.subredditName} land?`
                  : 'Now give your honest personal answer — it feeds the live median.'}
              </p>

              {phase === 'own' && (
                <div className="locked-guess-banner">
                  <span>
                    Crowd guess locked:{' '}
                    <strong>{formatQuestionValue(currentQuestion, currentDraft.guess ?? neutralValue(currentQuestion))}</strong>
                  </span>
                  <button
                    type="button"
                    className="link-btn"
                    onClick={() => moveTo({ ...progress, phase: 'guess' })}
                  >
                    Edit
                  </button>
                </div>
              )}

              <SliderControl
                question={currentQuestion}
                mode={phase}
                value={currentDraft[phase] ?? neutralValue(currentQuestion)}
                untouched={currentDraft[phase] === null}
                {...(phase === 'own' && currentDraft.guess !== null ? { ghostValue: currentDraft.guess } : {})}
                onChange={(val) => updateCurrentField(phase, val)}
              />

              <div className="actions-row">
                {(currentIndex > 0 || phase === 'own') && (
                  <button
                    type="button"
                    className="btn btn-secondary"
                    onClick={handleBack}
                    disabled={submitting}
                  >
                    Back
                  </button>
                )}

                <button
                  type="button"
                  className={`btn ${phase === 'guess' ? 'btn-guess' : 'btn-own'}`}
                  onClick={() => void handlePrimaryAction()}
                  disabled={submitting || !ready}
                >
                  {submitting
                    ? 'Revealing Live Results…'
                    : !ready
                      ? 'Move the slider to answer'
                      : phase === 'guess'
                      ? 'Lock Crowd Guess'
                      : currentIndex === data.questions.length - 1
                        ? 'Submit & Reveal'
                        : 'Save & Next'}
                </button>
              </div>
            </section>
          </>
        )
      )}
    </main>
  );
};
