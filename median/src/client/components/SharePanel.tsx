import React, { useState } from 'react';
import { buildShareComment } from '../../shared/polish';
import type { DayResultsPayload, StreakInfo } from '../../shared/types';
import { fetchSharePreview, postShare } from '../api';

type PostState =
  | { step: 'idle' }
  | { step: 'loading' }
  | { step: 'confirm'; text: string; note?: string }
  | { step: 'posting'; text: string }
  | { step: 'done' }
  | { step: 'error'; message: string };

const errCode = (e: unknown) => (e as { code?: string } | null)?.code;
const errMsg = (e: unknown) => (e instanceof Error ? e.message : 'Something went wrong.');

/** The share text drawn as a card: line 1 split into brand, date, score; then squares; then the small print. */
export const ShareCard: React.FC<{ text: string; compact?: boolean }> = ({ text, compact = false }) => {
  const [first = '', squares = '', ...rest] = text.split('\n');
  const [brand = 'MEDIAN', date = '', score = ''] = first.split(' · ');
  return (
    <div className={`share-card${compact ? ' compact' : ''}`}>
      <div className="share-card-head">
        <span className="share-card-brand">{brand}</span>
        <span className="share-card-date">{date}</span>
      </div>
      <div className="share-card-score">{score}</div>
      <div className="share-card-squares" aria-hidden="true">
        {squares}
      </div>
      {rest.flatMap((line) => line.split(' · ')).map((line) => (
        <div key={line} className="share-card-line">
          {line}
        </div>
      ))}
    </div>
  );
};

async function copyText(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    // Reddit's mobile webviews often block the async clipboard; try the legacy copy next.
  }
  const ta = document.createElement('textarea');
  ta.value = text;
  ta.setAttribute('readonly', '');
  ta.style.position = 'fixed';
  ta.style.opacity = '0';
  document.body.appendChild(ta);
  ta.select();
  let ok = false;
  try {
    ok = document.execCommand('copy');
  } catch {
    ok = false;
  }
  document.body.removeChild(ta);
  return ok;
}

interface SharePanelProps {
  results: DayResultsPayload;
  streak: StreakInfo;
}

/** Share block: the designed card, "Copy result", and "Post as comment" (asks first, then posts under the player's name). */
export const SharePanel: React.FC<SharePanelProps> = ({ results, streak }) => {
  const [post, setPost] = useState<PostState>({ step: 'idle' });
  const [copied, setCopied] = useState(false);
  const [fallback, setFallback] = useState<string | null>(null);

  const text = buildShareComment(results, streak.current);

  const handleCopy = async () => {
    if (await copyText(text)) {
      setFallback(null);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 2000);
    } else {
      setFallback(text);
    }
  };

  const openConfirm = async (note?: string) => {
    setPost({ step: 'loading' });
    try {
      const res = await fetchSharePreview();
      if (res.alreadyShared) setPost({ step: 'done' });
      else setPost(note ? { step: 'confirm', text: res.text, note } : { step: 'confirm', text: res.text });
    } catch (e) {
      setPost({ step: 'error', message: errMsg(e) });
    }
  };

  const send = async (t: string) => {
    setPost({ step: 'posting', text: t });
    try {
      await postShare(t);
      setPost({ step: 'done' });
    } catch (e) {
      const code = errCode(e);
      if (code === 'STALE_PREVIEW') return openConfirm('Your score moved with the crowd. Here is the new result.');
      if (code === 'ALREADY_SHARED') return setPost({ step: 'done' });
      setPost({ step: 'error', message: errMsg(e) });
    }
  };

  if (post.step === 'confirm' || post.step === 'posting') {
    const busy = post.step === 'posting';
    return (
      <div className="share-block">
        <div className="share-confirm" role="dialog" aria-label="Confirm your comment">
          <div className="share-confirm-head">Post this comment under your Reddit name?</div>
          {post.step === 'confirm' && post.note ? <p className="share-note">{post.note}</p> : null}
          <ShareCard text={post.text} compact />
          <div className="actions-row">
            <button type="button" className="btn btn-own" disabled={busy} onClick={() => void send(post.text)}>
              {busy ? 'Posting…' : 'Yes, post it'}
            </button>
            <button type="button" className="btn btn-secondary" disabled={busy} onClick={() => setPost({ step: 'idle' })}>
              Cancel
            </button>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="share-block">
      <ShareCard text={text} />
      <div className="actions-row">
        <button type="button" className="btn btn-guess" onClick={() => void handleCopy()}>
          {copied ? 'Copied' : 'Copy result'}
        </button>
        {post.step === 'done' ? null : (
          <button
            type="button"
            className="btn btn-own"
            disabled={post.step === 'loading'}
            onClick={() => void openConfirm()}
          >
            {post.step === 'loading' ? 'Loading…' : 'Post as comment'}
          </button>
        )}
      </div>
      {post.step === 'done' ? (
        <p className="share-done" role="status">
          Posted to the comments. Thanks for sharing!
        </p>
      ) : null}
      {post.step === 'error' ? (
        <p className="share-note" role="alert">
          {post.message}
        </p>
      ) : null}
      {copied ? (
        <p className="share-done" role="status" aria-live="polite">
          Result copied. Paste it anywhere.
        </p>
      ) : null}
      {fallback ? (
        <textarea
          className="share-fallback"
          readOnly
          value={fallback}
          aria-label="Result text: copying is blocked here, select and copy it by hand"
          onFocus={(e) => e.currentTarget.select()}
        />
      ) : null}
    </div>
  );
};
