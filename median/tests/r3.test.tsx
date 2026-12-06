import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { StepCue } from '../src/client/components/StepCue';
import { SuggestAction } from '../src/client/components/SuggestAction';

describe('median-r3 onboarding cue', () => {
  it('shows both steps and marks the guess step active first', () => {
    const html = renderToStaticMarkup(<StepCue phase="guess" />);
    expect(html).toContain('1. Predict the crowd’s median');
    expect(html).toContain('2. Give your own answer');
    expect(html).toMatch(/class="active guess" aria-current="step">1\./);
  });

  it('moves the active mark to step 2 in the own phase', () => {
    const html = renderToStaticMarkup(<StepCue phase="own" />);
    expect(html).toMatch(/class="done">1\./);
    expect(html).toMatch(/class="active own" aria-current="step">2\./);
  });
});

describe('median-r3 suggest action', () => {
  it('is a closed button by default and never a form or link that posts', () => {
    const html = renderToStaticMarkup(<SuggestAction />);
    expect(html).toContain('Suggest a future question');
    expect(html).toContain('aria-expanded="false"');
    expect(html).not.toContain('SUGGEST:');
    expect(html).not.toMatch(/<form|<a /);
  });

  it('reveals the existing SUGGEST: format when opened', () => {
    const html = renderToStaticMarkup(<SuggestAction initiallyOpen />);
    expect(html).toContain('aria-expanded="true"');
    expect(html).toContain('SUGGEST: How many cups of coffee do you drink a week? [0-30 cups]');
  });
});
