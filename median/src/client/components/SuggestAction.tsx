import React, { useState } from 'react';

/** The game's own next step after the result: shows the SUGGEST format. It never posts anything. */
export const SuggestAction: React.FC<{ initiallyOpen?: boolean }> = ({ initiallyOpen = false }) => {
  const [open, setOpen] = useState(initiallyOpen);
  return (
    <div className="suggest-action">
      <button
        type="button"
        className="btn btn-secondary suggest-btn"
        aria-expanded={open}
        aria-controls="suggest-how"
        onClick={() => setOpen((v) => !v)}
      >
        Suggest a future question
      </button>
      {open && (
        <p id="suggest-how" className="suggest-hint">
          Want your question in a future MEDIAN? Comment on this post:{' '}
          <code>SUGGEST: How many cups of coffee do you drink a week? [0-30 cups]</code>. Top-voted
          suggestions go to the mods for approval.
        </p>
      )}
    </div>
  );
};
