// ASTERISM game client: state, input, views (solve / create / vote / atlas), modals, render loop.
// Drawing lives in renderer.ts, server calls in api.ts, rules shared with the server in ../shared.
import { navigateTo } from '@devvit/web/client';
import { api, ApiError } from './api.ts';
import {
  SkyProjector, renderMainSky, drawConstellationArt, drawGlowLine, drawStar,
  nebulaCanvas, prefersReducedMotion, type SkyView, type Pt, type StarLike,
} from './renderer.ts';
import { generateSky, edgeKey, parseEdge, prettyDate, atlasDayLabel, hashString, mulberry32, STAR_TINTS, HOUSE_AUTHOR, skyCredit, type Sky, type Star, type AtlasItem } from '../shared/sky.ts';
import { MAX_TRIES, MAX_LINES, MIN_LINES, checkName, checkLines, shareText } from '../shared/rules.ts';
import type { InitResponse, PublicEntry, PublicPuzzle, PublicSolve } from '../shared/protocol.ts';
import { HINT_MAX, hintText, missText } from '../shared/hints.ts';
import { createSound, type AudioLike } from './sound.ts';

type Mode = 'solve' | 'create' | 'vote' | 'atlas';

const $ = <T extends HTMLElement = HTMLElement>(id: string): T => document.getElementById(id) as T;
const escapeHtml = (s: string) => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
const LS_FIRST_HINT = 'asterism:seenFirstHint';
const LS_ATLAS_SEEN = 'asterism:atlasSeen';
const lsGet = (k: string) => { try { return localStorage.getItem(k); } catch { return null; } };
const lsSet = (k: string, v: string) => { try { localStorage.setItem(k, v); } catch { /* storage blocked */ } };

// Sound is off until the player turns it on with the header toggle.
const LS_SOUND = 'asterism:sound';
let soundOn = false;
try { soundOn = localStorage.getItem(LS_SOUND) === '1'; } catch { /* storage blocked */ }
const sound = createSound(() => soundOn, () => new AudioContext() as unknown as AudioLike);
const LS_HOWTO = 'asterism:seenHowTo';
let demoSeen = !!lsGet(LS_FIRST_HINT);
let demoPair: [number, number] | null = null;
function syncSoundBtn(): void {
  const b = $('soundBtn');
  b.textContent = soundOn ? '🔊' : '🔇';
  b.setAttribute('aria-pressed', String(soundOn));
  b.setAttribute('aria-label', soundOn ? 'Sound on. Turn off' : 'Sound off. Turn on');
}

/* ---------- state ---------- */
const S = {
  ready: false,
  mode: 'solve' as Mode,
  today: '',
  day: '',
  isToday: true,
  shared: false,
  puzzle: { name: '', author: '', motif: 'generic', dateStr: '' } as PublicPuzzle,
  solve: { status: 'playing', bestScore: 0, hintStarId: null, hintRemaining: null, tries: 0, answer: null, total: 0,
    hint: { level: 0, starId: null, edge: null, outline: null }, known: [] } as PublicSolve,
  known: new Set<string>(),
  focusPuzzleInAtlas: false,
  streak: 0,
  entries: [] as PublicEntry[],
  myVote: null as string | null,
  myEntryId: null as string | null,
  atlasCount: 0,
  atlas: null as AtlasItem[] | null,
  solveEdges: [] as string[],
  createEdges: [] as string[],
  share: null as string | null,
  busy: false,
  previewId: null as string | null,
};

let solveSky: Sky = generateSky('2026-01-01');
let createSky: Sky = solveSky;
const skyStarsById = (sky: Sky) => Object.fromEntries(sky.stars.map((s) => [String(s.id), s])) as Record<string, Star>;

const skyCanvas = $<HTMLCanvasElement>('skyCanvas');
const skyCtx = skyCanvas.getContext('2d')!;
const proj = new SkyProjector(skyCanvas);
const view: SkyView = {
  sky: solveSky, isSolve: true, edges: S.solveEdges, status: 'playing', answer: null, motif: 'generic',
  hintStarId: null, selectedStarId: null, hoveredStarId: null, focusedStarId: null, hoveredEdgeKey: null,
  pointerNorm: { x: 0, y: 0, active: false }, parallax: { x: 0, y: 0, tx: 0, ty: 0 }, solveAnim: 0, canvasFocused: false,
  edgeBorn: new Map(),
};

const isSolveMode = () => S.mode === 'solve';
const currentSky = () => (isSolveMode() ? solveSky : createSky);
const currentEdges = () => (isSolveMode() ? S.solveEdges : S.createEdges);

function syncView(): void {
  view.sky = currentSky();
  view.isSolve = isSolveMode();
  view.edges = currentEdges();
  view.status = S.solve.status;
  view.answer = S.solve.answer;
  view.motif = isSolveMode() ? S.puzzle.motif : 'generic';
  view.hintStarId = S.solve.hint?.starId ?? null;
  view.hintEdge = S.solve.hint?.edge ?? null;
  view.outline = S.solve.hint?.outline ?? null;
  view.known = S.known;
  view.demo = demoActive() ? demoPair : null;
}
/** The first-play demo shows on the Solve sky until the first tap away from it (or the first line).
 * It hides while a hint is up: its pill sits on the hint banner (ux-3). */
const demoActive = () =>
  !demoSeen && demoPair !== null && isSolveMode() && S.solve.status === 'playing' && S.solveEdges.length === 0 &&
  (S.solve.hint?.level ?? 0) === 0 && !$('howtoModal').classList.contains('open');
function dismissDemo(): void {
  if (demoSeen) return;
  demoSeen = true;
  lsSet(LS_FIRST_HINT, '1');
  $('ghostHint').classList.remove('visible');
}

/* ---------- toast + banners ---------- */
let toastTimer = 0;
function positionToast(): void {
  const toast = $('toast');
  let anchor: HTMLElement | null = null;
  if (S.mode === 'solve') anchor = $('hintBanner').classList.contains('show') ? $('hintBanner') : $('solveDock');
  else if (S.mode === 'create') anchor = $('createDock');
  else anchor = $('footerBar');
  const top = anchor ? anchor.getBoundingClientRect().top : window.innerHeight - 60;
  toast.style.bottom = `${Math.max(54, window.innerHeight - top + 12)}px`;
}
function showToast(msg: string, ms = 2600): void {
  const toast = $('toast');
  toast.textContent = msg;
  positionToast();
  toast.classList.add('show');
  window.clearTimeout(toastTimer);
  toastTimer = window.setTimeout(() => toast.classList.remove('show'), ms);
}
let bannerTimer = 0;
function showHintBanner(msg: string, sticky: boolean): void {
  const b = $('hintBanner');
  b.textContent = msg;
  b.classList.add('show');
  window.clearTimeout(bannerTimer);
  if (!sticky) bannerTimer = window.setTimeout(() => b.classList.remove('show'), 4000);
}
const hideHintBanner = () => $('hintBanner').classList.remove('show');

/* ---------- header / footer / controls ---------- */
const FOOTER: Record<Mode, string> = {
  solve: 'Tap a drawn line to remove it · Keys: Arrows + Enter',
  create: 'Tap two stars to link · Tap a line to remove it',
  vote: 'One vote per day · tap a card to see it big',
  atlas: 'Drag to pan · pinch or scroll to zoom',
};

function syncHeader(): void {
  $('datePill').innerHTML = `UTC <strong>${prettyDate(S.day || S.today)}</strong>`;
  $('streakPill').innerHTML = `🔥 <strong>${S.streak}</strong>`;
  $('footerInfo').textContent = FOOTER[S.mode];
  $('tab-atlas').classList.toggle('has-badge', pendingArrivalId() !== null);
}

function syncSkyControls(): void {
  syncView();
  const solve = isSolveMode();
  $('solveDock').style.display = solve ? '' : 'none';
  $('createDock').style.display = solve ? 'none' : '';
  $('triesBadge').style.display = solve ? 'flex' : 'none';
  if (solve) {
    const won = S.solve.status === 'won';
    const over = S.solve.status !== 'playing';
    const total = S.solve.total;
    const remaining = MAX_TRIES - S.solve.tries;
    $('promptLabel').textContent = S.isToday ? "Today's Puzzle" : `Night of ${prettyDate(S.day)}`;
    $('promptTitle').textContent = S.puzzle.name;
    $('promptSub').innerHTML = `${escapeHtml(skyCredit(S.puzzle.author))} · <span class="${won ? 'gold' : 'accent'}">${total} lines</span>`;
    Array.from($('triesDots').children).forEach((d, i) => d.classList.toggle('used', i >= remaining));
    $('triesLabel').textContent = won ? 'Solved!' : over ? 'Revealed' : `${remaining} ${remaining === 1 ? 'try' : 'tries'} left`;
    const n = S.solveEdges.length;
    $('solveSubmitBtn').textContent = over ? 'View Result Card' : `Check Sky (${n}/${total})`;
    ($('solveUndoBtn') as HTMLButtonElement).disabled = over || n === 0;
    ($('solveClearBtn') as HTMLButtonElement).disabled = over || n === 0;
    // Each hint step adds something new: a star in the shape, then one real line, then the faint outline.
    const level = S.solve.hint?.level ?? 0;
    if (!over && level > 0) showHintBanner(hintText(level, S.solve.hint?.starLines), true);
    else if (!over) hideHintBanner();
    const hintBtn = $<HTMLButtonElement>('solveHintBtn');
    hintBtn.disabled = over || level >= HINT_MAX || S.busy;
    hintBtn.setAttribute('aria-label', level >= HINT_MAX ? 'No more hints' : `Show hint ${level + 1} of ${HINT_MAX}`);
    $('ghostHint').classList.toggle('visible', demoActive());
  } else {
    hideHintBanner();
    $('ghostHint').classList.remove('visible');
    $<HTMLButtonElement>('solveHintBtn').disabled = true;
    const n = S.createEdges.length;
    $('promptLabel').textContent = `Tonight's Sky · ${prettyDate(S.today)}`;
    $('promptTitle').textContent = S.isToday ? 'Link Stars Into a Figure' : 'Drawing is open on today’s post';
    $('promptSub').innerHTML = `<span class="accent">${n} / ${MAX_LINES} lines</span> · Needs ${MIN_LINES}–${MAX_LINES} lines`;
    $('createSubmitBtn').textContent = n < MIN_LINES ? `Draw ${MIN_LINES - n} more` : `Submit Entry (${n} lines)`;
    if (!S.isToday) $('createSubmitBtn').textContent = 'Older night — open today’s post';
    else if (S.myEntryId) $('createSubmitBtn').textContent = 'You drew one tonight';
    ($('createSubmitBtn') as HTMLButtonElement).disabled = n < MIN_LINES || S.busy || !S.isToday || !!S.myEntryId;
    ($('createUndoBtn') as HTMLButtonElement).disabled = n === 0;
    ($('createClearBtn') as HTMLButtonElement).disabled = n === 0;
  }
}

/* ---------- view switching ---------- */
function switchView(mode: Mode): void {
  S.mode = mode;
  view.selectedStarId = null;
  view.hoveredStarId = null;
  view.hoveredEdgeKey = null;
  document.querySelectorAll<HTMLElement>('.nav-btn').forEach((b) => b.setAttribute('aria-selected', String(b.dataset.view === mode)));
  const sky = mode === 'solve' || mode === 'create';
  $('view-sky').classList.toggle('active', sky);
  $('view-vote').classList.toggle('active', mode === 'vote');
  $('view-atlas').classList.toggle('active', mode === 'atlas');
  syncHeader();
  // Controls first: they change the panel height, so the canvas must measure after them.
  if (sky) { syncSkyControls(); proj.resize(); }
  if (mode === 'vote') renderVoteGrid();
  if (mode === 'atlas') void openAtlas();
}

/* ---------- sky input ---------- */
function findNearestStar(px: number, py: number, radius: number): number | null {
  let best: number | null = null;
  let bestD = radius;
  for (const s of currentSky().stars) {
    const p = proj.toScreen(s.x, s.y, view.parallax);
    const d = Math.hypot(p.x - px, p.y - py);
    if (d < bestD) { bestD = d; best = s.id; }
  }
  return best;
}
function segDist(px: number, py: number, a: Pt, b: Pt): number {
  const dx = b.x - a.x, dy = b.y - a.y;
  const len2 = dx * dx + dy * dy || 1;
  const t = Math.max(0, Math.min(1, ((px - a.x) * dx + (py - a.y) * dy) / len2));
  return Math.hypot(px - (a.x + t * dx), py - (a.y + t * dy));
}
function findNearestEdge(px: number, py: number, radius: number): string | null {
  const byId = skyStarsById(currentSky());
  let best: string | null = null;
  let bestD = radius;
  for (const k of currentEdges()) {
    const [a, b] = parseEdge(k);
    const sa = byId[a], sb = byId[b];
    if (!sa || !sb) continue;
    const d = segDist(px, py, proj.toScreen(sa.x, sa.y, view.parallax), proj.toScreen(sb.x, sb.y, view.parallax));
    if (d < bestD) { bestD = d; best = k; }
  }
  return best;
}
const solveLocked = () => isSolveMode() && S.solve.status !== 'playing';

function toggleEdge(a: number, b: number): void {
  const edges = currentEdges();
  const key = edgeKey(a, b);
  const i = edges.indexOf(key);
  if (i >= 0) edges.splice(i, 1);
  else {
    const cap = MAX_LINES;
    if (edges.length >= cap) { showToast(`Maximum ${cap} lines`); return; }
    edges.push(key);
    view.edgeBorn?.set(key, performance.now());
    sound.star(starBrightness(b));
    if (!prefersReducedMotion) navigator.vibrate?.(8);
    if (isSolveMode()) dismissDemo();
  }
  if (!isSolveMode()) $('createError').textContent = '';
  syncSkyControls();
}
function removeEdgeByKey(key: string): void {
  if (solveLocked()) return;
  const edges = currentEdges();
  const i = edges.indexOf(key);
  if (i >= 0) { edges.splice(i, 1); syncSkyControls(); }
}
const starBrightness = (id: number) => currentSky().stars.find((s) => s.id === id)?.brightness ?? 0.6;
function activateStar(id: number): void {
  if (solveLocked()) return;
  if (view.selectedStarId === null) { view.selectedStarId = id; sound.star(starBrightness(id)); }
  else if (view.selectedStarId === id) view.selectedStarId = null;
  else { toggleEdge(view.selectedStarId, id); view.selectedStarId = null; }
}
function undoLastLine(): void {
  if (solveLocked()) return;
  if (currentEdges().pop() !== undefined) syncSkyControls();
}
function clearAllLines(): void {
  if (solveLocked()) return;
  currentEdges().length = 0;
  view.selectedStarId = null;
  syncSkyControls();
}

const canvasPt = (e: PointerEvent | MouseEvent) => {
  const r = skyCanvas.getBoundingClientRect();
  return { x: e.clientX - r.left, y: e.clientY - r.top };
};
skyCanvas.addEventListener('pointermove', (e) => {
  const pt = canvasPt(e);
  const n = proj.toNorm(pt.x, pt.y);
  view.pointerNorm = { x: n.x, y: n.y, active: e.pointerType !== 'touch' };
  if (e.pointerType !== 'touch') {
    // Parallax follows a mouse only; on touch it would stick at the last tap and shift the stars under the finger.
    view.parallax.tx = (pt.x / Math.max(1, proj.rect.w) - 0.5) * -10;
    view.parallax.ty = (pt.y / Math.max(1, proj.rect.h) - 0.5) * -10;
    const star = findNearestStar(pt.x, pt.y, 22);
    view.hoveredStarId = star;
    view.hoveredEdgeKey = star === null ? findNearestEdge(pt.x, pt.y, 12) : null;
    skyCanvas.style.cursor = star !== null || view.hoveredEdgeKey !== null ? 'pointer' : 'crosshair';
  }
});
skyCanvas.addEventListener('pointerleave', () => {
  view.pointerNorm.active = false;
  view.hoveredStarId = null;
  view.hoveredEdgeKey = null;
  view.parallax.tx = 0;
  view.parallax.ty = 0;
});
skyCanvas.addEventListener('pointerdown', (e) => {
  if (e.button && e.button !== 0) return;
  const pt = canvasPt(e);
  const touch = e.pointerType === 'touch';
  const star = findNearestStar(pt.x, pt.y, touch ? 30 : 22);
  // A tap on a demo star follows the demo; any other tap dismisses it.
  if (demoActive() && (star === null || !demoPair!.includes(star))) { dismissDemo(); syncSkyControls(); }
  if (star !== null) { activateStar(star); view.focusedStarId = star; return; }
  const edge = findNearestEdge(pt.x, pt.y, touch ? 16 : 13);
  view.selectedStarId = null;
  if (edge === null) { view.hoveredEdgeKey = null; return; }
  // Touch has no hover, so the first tap on a line only marks it; a second tap removes it.
  if (touch && view.hoveredEdgeKey !== edge) {
    if (solveLocked()) return;
    view.hoveredEdgeKey = edge;
    showToast('Tap the line again to remove it');
    return;
  }
  view.hoveredEdgeKey = null;
  removeEdgeByKey(edge);
});
skyCanvas.addEventListener('focus', () => {
  view.canvasFocused = true;
  const stars = currentSky().stars;
  if (view.focusedStarId === null && stars.length) {
    let best = stars[0]!;
    for (const s of stars) if ((s.x - 0.5) ** 2 + (s.y - 0.5) ** 2 < (best.x - 0.5) ** 2 + (best.y - 0.5) ** 2) best = s;
    view.focusedStarId = best.id;
  }
});
skyCanvas.addEventListener('blur', () => { view.canvasFocused = false; });
const DIRS: Record<string, [number, number]> = { ArrowUp: [0, -1], ArrowDown: [0, 1], ArrowLeft: [-1, 0], ArrowRight: [1, 0] };
skyCanvas.addEventListener('keydown', (e) => {
  const stars = currentSky().stars;
  if (!stars.length) return;
  const dir = DIRS[e.key];
  if (dir) {
    e.preventDefault();
    const cur = stars.find((s) => s.id === view.focusedStarId) ?? stars[0]!;
    let bestId = cur.id, bestScore = Infinity;
    for (const s of stars) {
      if (s.id === cur.id) continue;
      const vx = s.x - cur.x, vy = s.y - cur.y;
      const dist = Math.hypot(vx, vy);
      const dot = (vx * dir[0] + vy * dir[1]) / dist;
      if (dot > 0.35 && dist * (1.8 - dot) < bestScore) { bestScore = dist * (1.8 - dot); bestId = s.id; }
    }
    view.focusedStarId = bestId;
  } else if (e.key === 'Enter' || e.key === ' ') {
    e.preventDefault();
    if (view.focusedStarId !== null) activateStar(view.focusedStarId);
  } else if (e.key === 'Escape') view.selectedStarId = null;
  else if (e.key === 'Backspace' || e.key === 'Delete') { e.preventDefault(); undoLastLine(); }
});

/* ---------- solve ---------- */
async function submitSolve(): Promise<void> {
  if (S.solve.status !== 'playing') { openResultModal(); return; }
  if (S.busy) return;
  if (S.solveEdges.length < MIN_LINES) { shake('solveSubmitBtn'); showToast(S.solveEdges.length === 0 ? 'Link some stars first' : `Draw at least ${MIN_LINES} lines before checking`); return; }
  S.busy = true;
  try {
    const res = await api.solve({ edges: S.solveEdges.slice() });
    S.solve = res.solve;
    S.known = new Set(res.solve.known ?? []);
    S.streak = res.streak;
    S.share = res.share;
    const a = res.attempt;
    view.checkPulseAt = performance.now();
    syncHeader();
    syncSkyControls();
    if (S.solve.status === 'won') {
      view.solveAnim = 0;
      sound.solved();
      showHintBanner(`Perfect alignment! ${a.matched}/${a.total} lines matched.`, false);
      window.setTimeout(openResultModal, 1200);
    } else if (S.solve.status === 'lost') {
      sound.miss();
      showHintBanner(`Out of tries — ${a.matched}/${a.total} lines matched. Gold shows the full figure.`, false);
      window.setTimeout(openResultModal, 900);
    } else {
      // Say which lines are right (they stay gold) so nobody has to undo everything.
      sound.miss();
      showToast(missText(a.matched, S.solveEdges.length), 5200);
    }
  } catch (err) {
    shake('solveSubmitBtn');
    showToast(err instanceof ApiError ? err.message : 'Could not reach the sky. Try again.');
  } finally {
    S.busy = false;
    if (isSolveMode()) syncSkyControls();
  }
}

/** Next hint step on request (the server keeps the ladder, so a reload shows the same hints). */
async function requestHint(): Promise<void> {
  if (S.busy || S.solve.status !== 'playing' || (S.solve.hint?.level ?? 0) >= HINT_MAX) return;
  S.busy = true;
  syncSkyControls();
  try {
    const res = await api.hint();
    S.solve = res.solve;
    S.known = new Set(res.solve.known ?? []);
  } catch (err) {
    showToast(err instanceof ApiError ? err.message : 'Could not reach the sky. Try again.');
  } finally {
    S.busy = false;
    syncSkyControls();
  }
}

/* ---------- how to play ---------- */
function openHowto(): void {
  $('howtoModal').classList.add('open');
  $('howtoPlayBtn').focus();
}
function closeHowto(): void {
  if (!$('howtoModal').classList.contains('open')) return;
  $('howtoModal').classList.remove('open');
  lsSet(LS_HOWTO, '1');
  if (S.mode === 'solve') syncSkyControls();
}
/** "Stuck?" path: the Atlas opens on today's shape, with a Back button to the puzzle. */
function openAtlasOnPuzzle(): void {
  closeHowto();
  S.focusPuzzleInAtlas = true;
  switchView('atlas');
}

/** Short sideways shake on a refused action (the global reduced-motion rule turns it off). */
function shake(id: string): void {
  const el = $(id);
  el.classList.remove('shake');
  void el.offsetWidth;
  el.classList.add('shake');
}

function openResultModal(): void {
  const total = S.solve.total;
  const score = S.solve.bestScore;
  const won = S.solve.status === 'won';
  $('resultKicker').textContent = won ? 'Constellation Aligned' : 'Tonight’s Sky Revealed';
  $('resultTitle').textContent = S.puzzle.name;
  renderByline($('resultAuthor'), S.puzzle.author);
  $('resultStars').textContent = '⭐'.repeat(score) + '☆'.repeat(Math.max(0, total - score));
  $('resScore').textContent = `${score}/${total}`;
  $('resTries').textContent = S.solve.tries === 1 ? '1 try' : `${S.solve.tries} tries`;
  $('resStreak').textContent = `🔥 ${S.streak}`;
  $('resultModal').classList.add('open');
}
const closeResultModal = () => $('resultModal').classList.remove('open');

function copyShare(): void {
  const text = S.share ?? shareText(S.day || S.today, S.solve.bestScore, S.solve.total, S.solve.tries, S.solve.status === 'won', S.streak);
  const fallback = () => {
    const ta = document.createElement('textarea');
    ta.value = text;
    ta.style.position = 'fixed';
    ta.style.opacity = '0';
    document.body.appendChild(ta);
    ta.select();
    try { document.execCommand('copy'); showToast('Copied: ' + text); } catch { showToast(text); }
    ta.remove();
  };
  if (navigator.clipboard?.writeText) navigator.clipboard.writeText(text).then(() => showToast('Copied: ' + text), fallback);
  else fallback();
}

function openShareModal(): void {
  const text = S.share ?? shareText(S.day || S.today, S.solve.bestScore, S.solve.total, S.solve.tries, S.solve.status === 'won', S.streak);
  $('sharePreview').textContent = text;
  const btn = $<HTMLButtonElement>('shareConfirmBtn');
  btn.disabled = S.shared;
  btn.textContent = S.shared ? 'Already shared' : 'Post comment';
  $('shareModal').classList.add('open');
  btn.focus();
}
const closeShareModal = () => $('shareModal').classList.remove('open');

async function confirmShare(): Promise<void> {
  if (S.busy || S.shared) return;
  S.busy = true;
  const btn = $<HTMLButtonElement>('shareConfirmBtn');
  btn.disabled = true;
  btn.textContent = 'Posting…';
  try {
    const res = await api.shareComment();
    S.shared = true;
    closeShareModal();
    showToast(res.asUser ? 'Posted to the thread as you' : 'Posted to the thread');
  } catch (e) {
    btn.disabled = false;
    btn.textContent = 'Post comment';
    showToast(e instanceof ApiError ? e.message : 'Could not post. Try again.');
  } finally {
    S.busy = false;
  }
}

/* Reddit username credit: "u/name" opens the profile; the house sky has no user. */
function authorLabel(author: string): string {
  return author === HOUSE_AUTHOR ? 'House sky' : `u/${author}`;
}
function renderByline(el: HTMLElement, author: string, suffix = ''): void {
  el.textContent = author === HOUSE_AUTHOR ? '' : 'Community sky — drawn by ';
  if (author === HOUSE_AUTHOR) el.append('House sky');
  else {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'user-link';
    b.textContent = `u/${author}`;
    b.addEventListener('click', (ev) => { ev.stopPropagation(); navigateTo(`https://www.reddit.com/user/${encodeURIComponent(author)}`); });
    el.append(b);
  }
  if (suffix) el.append(suffix);
}

/* ---------- create ---------- */
async function submitCreate(): Promise<void> {
  if (S.busy) return;
  const input = $<HTMLInputElement>('createNameInput');
  const err = $('createError');
  const name = input.value.trim();
  if (!S.isToday) { err.textContent = 'This is an older night — open today’s post to draw.'; return; }
  if (S.myEntryId) { err.textContent = 'You already drew one tonight.'; return; }
  const problem = checkName(name) ?? checkLines(S.createEdges);
  if (problem) { err.textContent = problem; shake('createSubmitBtn'); return; }
  S.busy = true;
  syncSkyControls();
  try {
    const res = await api.create({ name, edges: S.createEdges.slice() });
    S.entries = S.entries.filter((e) => e.id !== res.entry.id).concat(res.entry);
    S.myEntryId = res.entry.id;
    S.createEdges.length = 0;
    input.value = '';
    $('charCount').textContent = '0/30';
    err.textContent = '';
    showToast(`"${res.entry.name}" added to tonight's sky!`);
    switchView('vote');
  } catch (e) {
    err.textContent = e instanceof ApiError ? e.message : 'Could not submit. Try again.';
    shake('createSubmitBtn');
  } finally {
    S.busy = false;
    syncSkyControls();
  }
}

/* ---------- vote ---------- */
const sortedEntries = () => S.entries.slice().sort((a, b) => b.votes - a.votes || a.name.localeCompare(b.name));

function drawEntrySkyCanvas(canvas: HTMLCanvasElement, sky: Sky, entry: PublicEntry, gold: boolean, large: boolean): void {
  const ctx = canvas.getContext('2d');
  if (!ctx) return;
  const byId = skyStarsById(sky);
  let w = canvas.width, h = canvas.height;
  ctx.save();
  if (large) {
    const box = canvas.parentElement!.getBoundingClientRect();
    w = Math.max(240, box.width || 320);
    h = Math.max(240, box.height || 320);
    const dpr = Math.min(window.devicePixelRatio || 1, 2.5);
    canvas.width = Math.round(w * dpr);
    canvas.height = Math.round(h * dpr);
    ctx.scale(dpr, dpr);
  } else if (canvas.dataset.w) {
    // Thumbnails keep a 240px logical size but carry dpr-scaled backing pixels.
    w = h = Number(canvas.dataset.w);
    ctx.scale(canvas.width / w, canvas.height / h);
  }
  const pad = large ? 20 : 16;
  const size = Math.min(w, h) - pad * 2;
  const ox = (w - size) * 0.5, oy = (h - size) * 0.5;
  const project = (nx: number, ny: number): Pt => ({ x: ox + nx * size, y: oy + ny * size });
  const grad = ctx.createRadialGradient(w * 0.5, h * 0.4, 8, w * 0.5, h * 0.5, Math.max(w, h) * 0.72);
  grad.addColorStop(0, '#0f1f40');
  grad.addColorStop(0.65, '#060e21');
  grad.addColorStop(1, '#030712');
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, w, h);
  if (large) {
    ctx.save();
    ctx.globalAlpha = 0.7;
    ctx.drawImage(nebulaCanvas, -20, -20, w + 40, h + 40);
    ctx.restore();
    for (const d of sky.dust) {
      ctx.fillStyle = `rgba(205, 224, 255, ${d.a * 0.85})`;
      ctx.beginPath();
      ctx.arc(d.x * w, d.y * h, d.r * 0.85, 0, Math.PI * 2);
      ctx.fill();
    }
    drawConstellationArt(ctx, byId, entry.edges, entry.motif || 'generic', gold ? 0.65 : 0.35, project);
  }
  const used = new Set<number>();
  for (const k of entry.edges) { const [a, b] = parseEdge(k); used.add(a); used.add(b); }
  for (const s of sky.stars) {
    const p = project(s.x, s.y);
    if (large) {
      if (!used.has(s.id)) drawStar(ctx, p.x, p.y, Math.max(1.3, s.radius * 0.65), s.brightness * 0.6, s.tint, null, 0);
    } else {
      ctx.fillStyle = 'rgba(200, 224, 255, 0.34)';
      ctx.beginPath();
      ctx.arc(p.x, p.y, 1.35, 0, Math.PI * 2);
      ctx.fill();
    }
  }
  const lineCol = gold ? '#f5c86b' : '#b8dcff';
  const glowCol = gold ? 'rgba(245, 200, 107, 0.34)' : 'rgba(184, 220, 255, 0.28)';
  for (const k of entry.edges) {
    const [a, b] = parseEdge(k);
    const sa = byId[a], sb = byId[b];
    if (!sa || !sb) continue;
    const p1 = project(sa.x, sa.y), p2 = project(sb.x, sb.y);
    drawGlowLine(ctx, p1.x, p1.y, p2.x, p2.y, lineCol, glowCol, large ? 2.4 : 2.2, 1, false);
  }
  for (const id of used) {
    const s = byId[id];
    if (!s) continue;
    const p = project(s.x, s.y);
    if (large) drawStar(ctx, p.x, p.y, Math.max(2.3, s.radius * 0.92), 1, s.tint, gold ? 'gold' : null, 0);
    else {
      ctx.fillStyle = gold ? '#fff2cc' : '#ffffff';
      ctx.beginPath();
      ctx.arc(p.x, p.y, 2.9, 0, Math.PI * 2);
      ctx.fill();
    }
  }
  ctx.restore();
}

function voteBtnHtml(voted: boolean, votes: number): string {
  return `${voted ? '★ Voted' : '☆ Upvote'} · <strong>${votes}</strong>`;
}

function renderVoteGrid(): void {
  const grid = $('voteGrid');
  const sorted = sortedEntries();
  $('voteSubtitle').textContent = sorted.length
    ? `${sorted.length} figure${sorted.length === 1 ? '' : 's'} in tonight's sky · the top one becomes tomorrow's puzzle`
    : "No figures yet tonight. Draw the first one in Create.";
  grid.innerHTML = '';
  if (!sorted.length) {
    const empty = document.createElement('div');
    empty.className = 'empty-card';
    empty.innerHTML = '<div class="empty-glyph" aria-hidden="true">✦ · ✧ · ✦</div><p>The sky is still blank tonight.</p>';
    if (S.isToday) {
      const go = document.createElement('button');
      go.type = 'button';
      go.className = 'btn secondary';
      go.textContent = 'Draw the first figure';
      go.addEventListener('click', () => switchView('create'));
      empty.appendChild(go);
    }
    grid.appendChild(empty);
  }
  sorted.forEach((entry, idx) => {
    const voted = S.myVote === entry.id;
    const card = document.createElement('article');
    card.className = `vote-card${voted ? ' voted' : ''}${idx === 0 && entry.votes > 0 ? ' is-leader' : ''}`;
    // The card is clickable for pointers; keyboard and screen readers use the thumbnail button and the vote button.
    card.addEventListener('click', () => openVotePreview(entry.id));
    const thumbWrap = document.createElement('button');
    thumbWrap.type = 'button';
    thumbWrap.className = 'thumb-wrap';
    thumbWrap.setAttribute('aria-label', `Preview ${entry.name} by ${authorLabel(entry.author)}, ${entry.votes} votes`);
    const canvas = document.createElement('canvas');
    canvas.className = 'thumb-canvas';
    const tdpr = Math.min(window.devicePixelRatio || 1, 2.5);
    canvas.dataset.w = '240';
    canvas.width = canvas.height = Math.round(240 * tdpr);
    canvas.setAttribute('aria-hidden', 'true');
    drawEntrySkyCanvas(canvas, createSky, entry, voted || idx === 0, false);
    const badge = document.createElement('span');
    badge.className = 'leader-tag';
    badge.textContent = 'Leading';
    thumbWrap.append(canvas, badge);
    const body = document.createElement('div');
    body.className = 'vote-body';
    const nameEl = document.createElement('div');
    nameEl.className = 'vote-name';
    nameEl.textContent = entry.name;
    const meta = document.createElement('div');
    meta.className = 'vote-meta';
    meta.innerHTML = `<span>${escapeHtml(entry.mine ? 'You' : authorLabel(entry.author))}</span><span>${entry.edges.length} lines</span>`;
    const btn = document.createElement('button');
    btn.className = `vote-btn${voted ? ' active' : ''}`;
    btn.setAttribute('aria-pressed', String(voted));
    btn.innerHTML = voteBtnHtml(voted, entry.votes);
    btn.disabled = !S.isToday;
    btn.addEventListener('click', (e) => { e.stopPropagation(); void handleVote(entry.id); });
    body.append(nameEl, meta, btn);
    card.append(thumbWrap, body);
    grid.appendChild(card);
  });
}

function openVotePreview(id: string): void {
  S.previewId = id;
  $('votePreviewModal').classList.add('open');
  syncVotePreview();
}
function closeVotePreview(): void {
  S.previewId = null;
  $('votePreviewModal').classList.remove('open');
}
function syncVotePreview(): void {
  if (!S.previewId) return;
  const sorted = sortedEntries();
  const entry = sorted.find((e) => e.id === S.previewId);
  if (!entry) { closeVotePreview(); return; }
  const leader = sorted[0]?.id === entry.id && entry.votes > 0;
  const voted = S.myVote === entry.id;
  $('vpTitle').textContent = entry.name;
  renderByline($('vpSub'), entry.author, ` · ${entry.edges.length} lines · ${prettyDate(S.day || S.today)}`);
  $('vpLeaderPill').classList.toggle('show', leader);
  const btn = $('vpVoteBtn');
  btn.classList.toggle('active', voted);
  btn.setAttribute('aria-pressed', String(voted));
  btn.innerHTML = voteBtnHtml(voted, entry.votes);
  drawEntrySkyCanvas($<HTMLCanvasElement>('vpCanvas'), createSky, entry, voted || leader, true);
}

async function handleVote(id: string): Promise<void> {
  const entry = S.entries.find((e) => e.id === id);
  if (!entry || S.busy) return;
  if (entry.mine) { showToast("You can't vote for your own figure"); return; }
  if (S.myVote === id) { showToast('Your vote is already here · pick another to move it'); return; }
  const moved = S.myVote !== null;
  S.busy = true;
  try {
    const res = await api.vote({ entryId: id });
    S.myVote = res.myVote;
    S.entries = res.entries;
    renderVoteGrid();
    syncVotePreview();
    showToast(moved ? `Vote moved to "${entry.name}"` : `Voted for "${entry.name}"`);
  } catch (e) {
    showToast(e instanceof ApiError ? e.message : 'Vote failed. Try again.');
  } finally {
    S.busy = false;
  }
}

/* ---------- atlas ---------- */
const atlasCanvas = $<HTMLCanvasElement>('atlasCanvas');
const atlasCtx = atlasCanvas.getContext('2d')!;
const FIG = 240;
const A = {
  w: 300, h: 300, dpr: 1, cx: 1080, cy: 780, zoom: 0.45, minZoom: 0.08, maxZoom: 2.2,
  selectedId: null as string | null,
  pointers: new Map<number, { x: number; y: number }>(),
  dragStart: null as null | { x: number; y: number; cx: number; cy: number },
  pinchDist: 0, pinchZoom: 1, didDrag: false,
  cam: null as null | { start: number; dur: number; from: { cx: number; cy: number; zoom: number }; to: { cx: number; cy: number; zoom: number } },
  pulse: null as null | { id: string; start: number; dur: number },
  fitted: false,
};
const bgStars = (() => {
  const rnd = mulberry32(hashString('ASTERISM_ATLAS_FIELD'));
  return Array.from({ length: 480 }, () => ({ x: -400 + rnd() * 3000, y: -400 + rnd() * 2400, r: 0.7 + rnd() * 1.6, a: 0.16 + rnd() * 0.55, phase: rnd() * Math.PI * 2 }));
})();

function pendingArrivalId(): string | null {
  if (!S.atlas || !S.atlas.length || lsGet(LS_ATLAS_SEEN) === S.today) return null;
  const newest = S.atlas.reduce((a, b) => (b.dateStr > a.dateStr ? b : a));
  return newest.dateStr === S.puzzle.dateStr ? newest.id : null;
}

function resizeAtlas(): void {
  const box = atlasCanvas.parentElement!.getBoundingClientRect();
  if (box.width < 10 || box.height < 10) return;
  A.dpr = Math.min(window.devicePixelRatio || 1, 2.5);
  A.w = box.width;
  A.h = box.height;
  atlasCanvas.width = Math.round(A.w * A.dpr);
  atlasCanvas.height = Math.round(A.h * A.dpr);
}
const w2s = (wx: number, wy: number): Pt => ({ x: (wx - A.cx) * A.zoom + A.w / 2, y: (wy - A.cy) * A.zoom + A.h / 2 });
const s2w = (sx: number, sy: number): Pt => ({ x: (sx - A.w / 2) / A.zoom + A.cx, y: (sy - A.h / 2) / A.zoom + A.cy });
const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v));
const easeInOutCubic = (t: number) => (t < 0.5 ? 4 * t * t * t : 1 - (-2 * t + 2) ** 3 / 2);

function labelWidth(item: AtlasItem): number {
  atlasCtx.font = '600 13px system-ui, sans-serif';
  return Math.max(atlasCtx.measureText(item.name).width, atlasCtx.measureText(`${item.author} · ${atlasDayLabel(item)}`).width * 0.8);
}

function computeFitView(): { cx: number; cy: number; zoom: number } {
  const items = S.atlas ?? [];
  if (!items.length) return { cx: 1080, cy: 780, zoom: 0.45 };
  const padL = 18, padR = 18, padB = 18, padT = 82;
  const halfLbl = Math.max(...items.map(labelWidth)) / 2 + 8;
  let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
  for (const it of items) {
    let x0 = it.wx - 125, x1 = it.wx + 125, y0 = it.wy - 125, y1 = it.wy + 125;
    for (const st of Object.values(it.stars)) {
      const sx = it.wx + (st.x - 0.5) * FIG, sy = it.wy + (st.y - 0.5) * FIG;
      x0 = Math.min(x0, sx - 28); x1 = Math.max(x1, sx + 28); y0 = Math.min(y0, sy - 28); y1 = Math.max(y1, sy + 28);
    }
    minX = Math.min(minX, x0); maxX = Math.max(maxX, x1); minY = Math.min(minY, y0); maxY = Math.max(maxY, y1, it.wy + FIG * 0.56);
  }
  const fits = (z: number) =>
    (maxX - minX) * z + halfLbl * 2 <= A.w - padL - padR && (maxY - minY) * z + 34 <= A.h - padT - padB;
  let lo = 0.05, hi = 1.1;
  for (let i = 0; i < 22; i++) { const mid = (lo + hi) / 2; if (fits(mid)) lo = mid; else hi = mid; }
  const zoom = lo;
  const cx = (minX + maxX) / 2;
  const cy = (minY + maxY) / 2 - (padT - padB - 34) / 2 / zoom;
  return { cx, cy, zoom };
}
function atlasFitAll(): void {
  const f = computeFitView();
  A.cx = f.cx; A.cy = f.cy; A.zoom = f.zoom;
  A.minZoom = Math.min(0.08, f.zoom * 0.72);
  A.cam = null;
}
function triggerArrival(id: string, prefix = 'New arrival · '): void {
  const item = S.atlas?.find((i) => i.id === id);
  if (!item) return;
  const zoom = clamp(Math.min(A.w, A.h) / 365, 0.62, 1.05);
  const now = performance.now();
  const dur = prefersReducedMotion ? 1 : 1050;
  A.cam = { start: now + 160, dur, from: { cx: A.cx, cy: A.cy, zoom: A.zoom }, to: { cx: item.wx, cy: item.wy + 22 / zoom, zoom } };
  A.pulse = { id, start: now + 320, dur: 2800 };
  A.selectedId = id;
  updateAtlasCard(item, prefix);
  lsSet(LS_ATLAS_SEEN, S.today);
  syncHeader();
}
function updateAtlasCard(item: AtlasItem | null, prefix = ''): void {
  if (item) {
    $('atlasCardTitle').textContent = item.name;
    const sub = $('atlasCardSub');
    renderByline(sub, item.author, ` · ${atlasDayLabel(item)} · ${item.edges.length} lines`);
    if (prefix) sub.prepend(prefix);
  } else {
    $('atlasCardTitle').textContent = `Community Sky Atlas (${S.atlas?.length ?? S.atlasCount})`;
    $('atlasCardSub').textContent = 'Drag to pan · Pinch or scroll to zoom · Tap any figure';
  }
}
async function openAtlas(): Promise<void> {
  resizeAtlas();
  if (!S.atlas) {
    updateAtlasCard(null);
    try { S.atlas = (await api.atlas()).items; } catch { showToast('Could not load the Atlas'); return; }
  }
  if (S.mode !== 'atlas') return;
  $('atlasBackBtn').hidden = !(S.isToday && S.solve.status === 'playing') && !S.focusPuzzleInAtlas;
  atlasFitAll();
  const pending = pendingArrivalId();
  const puzzleItem = S.atlas?.find((i) => i.dateStr === S.puzzle.dateStr && i.name === S.puzzle.name);
  if (S.focusPuzzleInAtlas && puzzleItem) triggerArrival(puzzleItem.id, "Today's puzzle shape · ");
  else if (pending) triggerArrival(pending);
  else { A.selectedId = null; updateAtlasCard(null); }
  S.focusPuzzleInAtlas = false;
}
function zoomAtlasAt(sx: number, sy: number, factor: number): void {
  const before = s2w(sx, sy);
  A.zoom = clamp(A.zoom * factor, A.minZoom, A.maxZoom);
  const after = s2w(sx, sy);
  A.cx += before.x - after.x;
  A.cy += before.y - after.y;
  A.cam = null;
}

function renderAtlas(now: number): void {
  const ctx = atlasCtx;
  const { w, h, dpr } = A;
  const t = now * 0.001;
  if (A.cam) {
    const p = clamp((now - A.cam.start) / A.cam.dur, 0, 1);
    const e = easeInOutCubic(p);
    A.cx = A.cam.from.cx + (A.cam.to.cx - A.cam.from.cx) * e;
    A.cy = A.cam.from.cy + (A.cam.to.cy - A.cam.from.cy) * e;
    A.zoom = A.cam.from.zoom + (A.cam.to.zoom - A.cam.from.zoom) * e;
    if (p >= 1) A.cam = null;
  }
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  const bg = ctx.createRadialGradient(w * 0.5, h * 0.4, 10, w * 0.5, h * 0.5, Math.max(w, h) * 0.8);
  bg.addColorStop(0, '#0a1630');
  bg.addColorStop(1, '#02050c');
  ctx.fillStyle = bg;
  ctx.fillRect(0, 0, w, h);
  ctx.save();
  ctx.globalAlpha = 0.65;
  ctx.drawImage(nebulaCanvas, -40, -40, w + 80, h + 80);
  ctx.restore();

  const c = w2s(1100, 780);
  ctx.strokeStyle = 'rgba(160, 198, 255, 0.055)';
  ctx.lineWidth = 1;
  for (let r = 280; r <= 1960; r += 280) { ctx.beginPath(); ctx.arc(c.x, c.y, r * A.zoom, 0, Math.PI * 2); ctx.stroke(); }
  for (let i = 0; i < 12; i++) {
    const ang = (i / 12) * Math.PI * 2;
    ctx.beginPath();
    ctx.moveTo(c.x, c.y);
    ctx.lineTo(c.x + Math.cos(ang) * 2000 * A.zoom, c.y + Math.sin(ang) * 2000 * A.zoom);
    ctx.stroke();
  }
  for (const s of bgStars) {
    const p = w2s(s.x, s.y);
    if (p.x < -4 || p.y < -4 || p.x > w + 4 || p.y > h + 4) continue;
    const tw = prefersReducedMotion ? 1 : 0.75 + 0.25 * Math.sin(t * 1.1 + s.phase);
    ctx.fillStyle = `rgba(205, 226, 255, ${s.a * tw})`;
    ctx.beginPath();
    ctx.arc(p.x, p.y, Math.max(0.7, s.r * Math.min(1.2, A.zoom + 0.45)), 0, Math.PI * 2);
    ctx.fill();
  }

  for (const item of S.atlas ?? []) {
    const center = w2s(item.wx, item.wy);
    const reach = FIG * A.zoom;
    if (center.x < -reach || center.x > w + reach || center.y < -reach || center.y > h + reach) continue;
    const project = (nx: number, ny: number) => w2s(item.wx + (nx - 0.5) * FIG, item.wy + (ny - 0.5) * FIG);
    const selected = A.selectedId === item.id;
    let pulsing = false;
    if (A.pulse && A.pulse.id === item.id && now >= A.pulse.start) {
      const rp = (now - A.pulse.start) / A.pulse.dur;
      if (rp >= 1) A.pulse = null;
      else {
        pulsing = true;
        const swell = Math.sin(rp * Math.PI);
        const zr = Math.max(0.55, A.zoom);
        const R = (130 + swell * 55) * zr;
        const halo = ctx.createRadialGradient(center.x, center.y, 0, center.x, center.y, R);
        halo.addColorStop(0, `rgba(245, 200, 107, ${0.3 * swell})`);
        halo.addColorStop(0.5, `rgba(245, 200, 107, ${0.12 * swell})`);
        halo.addColorStop(1, 'rgba(245, 200, 107, 0)');
        ctx.fillStyle = halo;
        ctx.fillRect(center.x - R, center.y - R, R * 2, R * 2);
        for (const off of [0, 0.35]) {
          const q = (rp + off) % 1;
          ctx.strokeStyle = `rgba(255, 222, 138, ${(1 - q) * 0.72})`;
          ctx.lineWidth = 1.6;
          ctx.beginPath();
          ctx.arc(center.x, center.y, (30 + q * 165) * zr, 0, Math.PI * 2);
          ctx.stroke();
        }
      }
    }
    drawConstellationArt(ctx, item.stars as Record<string, StarLike>, item.edges, item.motif, pulsing ? 1 : selected ? 0.95 : 0.45, project);
    const hot = selected || pulsing;
    const glow = pulsing ? 'rgba(255, 214, 120, 0.52)' : selected ? 'rgba(255, 214, 120, 0.42)' : 'rgba(245, 200, 107, 0.20)';
    const lw = Math.max(1.3, (pulsing ? 2.5 : 2.1) * Math.min(1.2, A.zoom + 0.4));
    for (const k of item.edges) {
      const [a, b] = parseEdge(k);
      const sa = item.stars[a], sb = item.stars[b];
      if (!sa || !sb) continue;
      const p1 = project(sa.x, sa.y), p2 = project(sb.x, sb.y);
      drawGlowLine(ctx, p1.x, p1.y, p2.x, p2.y, hot ? '#ffe094' : '#f5c86b', glow, lw, 0.95, false);
    }
    for (const st of Object.values(item.stars)) {
      const p = project(st.x, st.y);
      drawStar(ctx, p.x, p.y, Math.max(1.8, st.radius * (pulsing ? 0.88 : 0.75) * Math.min(1.3, A.zoom + 0.5)), 0.96, STAR_TINTS[3]!, 'gold', t);
    }
    const labelY = center.y + FIG * 0.56 * A.zoom + 12;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.font = `600 ${clamp(Math.round(12.5 * Math.min(1.15, A.zoom + 0.55)), 11, 15)}px system-ui, -apple-system, sans-serif`;
    ctx.fillStyle = selected ? '#fff2cc' : 'rgba(238, 244, 255, 0.92)';
    ctx.fillText(item.name, center.x, labelY);
    ctx.font = `400 ${clamp(10.5 * Math.min(1.15, A.zoom + 0.55), 9.5, 12)}px system-ui, -apple-system, sans-serif`;
    ctx.fillStyle = 'rgba(152, 174, 207, 0.85)';
    ctx.fillText(`${item.author} · ${atlasDayLabel(item)}`, center.x, labelY + 14);
  }
}

const atlasPt = (e: PointerEvent | WheelEvent) => {
  const r = atlasCanvas.getBoundingClientRect();
  return { x: e.clientX - r.left, y: e.clientY - r.top };
};
atlasCanvas.addEventListener('pointerdown', (e) => {
  atlasCanvas.setPointerCapture(e.pointerId);
  const p = atlasPt(e);
  A.pointers.set(e.pointerId, p);
  A.cam = null;
  if (A.pointers.size === 1) { A.dragStart = { x: p.x, y: p.y, cx: A.cx, cy: A.cy }; A.didDrag = false; }
  else if (A.pointers.size === 2) {
    const [a, b] = [...A.pointers.values()];
    A.pinchDist = Math.hypot(a!.x - b!.x, a!.y - b!.y);
    A.pinchZoom = A.zoom;
    A.didDrag = true;
  }
});
atlasCanvas.addEventListener('pointermove', (e) => {
  if (!A.pointers.has(e.pointerId)) return;
  const p = atlasPt(e);
  A.pointers.set(e.pointerId, p);
  if (A.pointers.size === 2) {
    const [a, b] = [...A.pointers.values()];
    const d = Math.hypot(a!.x - b!.x, a!.y - b!.y);
    const mid = { x: (a!.x + b!.x) / 2, y: (a!.y + b!.y) / 2 };
    if (A.pinchDist > 0) zoomAtlasAt(mid.x, mid.y, (A.pinchZoom * (d / A.pinchDist)) / A.zoom);
  } else if (A.dragStart) {
    const dx = p.x - A.dragStart.x, dy = p.y - A.dragStart.y;
    if (Math.hypot(dx, dy) > 5) A.didDrag = true;
    if (A.didDrag) { A.cx = A.dragStart.cx - dx / A.zoom; A.cy = A.dragStart.cy - dy / A.zoom; }
  }
});
function endAtlasPointer(e: PointerEvent): void {
  if (!A.pointers.has(e.pointerId)) return;
  const p = atlasPt(e);
  A.pointers.delete(e.pointerId);
  if (A.pointers.size === 0) {
    if (!A.didDrag && e.type === 'pointerup') {
      let best: AtlasItem | null = null;
      let bestD = Math.max(46, 125 * A.zoom);
      for (const it of S.atlas ?? []) {
        const c = w2s(it.wx, it.wy);
        const d = Math.hypot(c.x - p.x, c.y - p.y);
        if (d < bestD) { bestD = d; best = it; }
      }
      A.selectedId = best?.id ?? null;
      updateAtlasCard(best);
    }
    A.dragStart = null;
  } else if (A.pointers.size === 1) {
    const [only] = [...A.pointers.values()];
    A.dragStart = { x: only!.x, y: only!.y, cx: A.cx, cy: A.cy };
  }
}
atlasCanvas.addEventListener('pointerup', endAtlasPointer);
atlasCanvas.addEventListener('pointercancel', endAtlasPointer);
atlasCanvas.addEventListener('wheel', (e) => {
  e.preventDefault();
  const p = atlasPt(e);
  zoomAtlasAt(p.x, p.y, e.deltaY < 0 ? 1.14 : 0.88);
}, { passive: false });
atlasCanvas.addEventListener('keydown', (e) => {
  const step = 70 / A.zoom;
  if (e.key === 'ArrowLeft') A.cx -= step;
  else if (e.key === 'ArrowRight') A.cx += step;
  else if (e.key === 'ArrowUp') A.cy -= step;
  else if (e.key === 'ArrowDown') A.cy += step;
  else if (e.key === '+' || e.key === '=') zoomAtlasAt(A.w / 2, A.h / 2, 1.2);
  else if (e.key === '-') zoomAtlasAt(A.w / 2, A.h / 2, 0.84);
  else return;
  e.preventDefault();
  A.cam = null;
});

/* ---------- wiring ---------- */
document.querySelectorAll<HTMLElement>('.nav-btn').forEach((b) =>
  b.addEventListener('click', () => switchView(b.dataset.view as Mode)));
$('solveUndoBtn').addEventListener('click', undoLastLine);
$('solveClearBtn').addEventListener('click', clearAllLines);
$('solveSubmitBtn').addEventListener('click', () => void submitSolve());
$('solveHintBtn').addEventListener('click', () => void requestHint());
$('helpBtn').addEventListener('click', openHowto);
$('howtoPlayBtn').addEventListener('click', () => { closeHowto(); switchView('solve'); });
$('howtoAtlasBtn').addEventListener('click', openAtlasOnPuzzle);
$('howtoModal').addEventListener('click', (e) => { if (e.target === e.currentTarget) closeHowto(); });
$('atlasBackBtn').addEventListener('click', () => switchView('solve'));
$('createUndoBtn').addEventListener('click', undoLastLine);
$('createClearBtn').addEventListener('click', clearAllLines);
$('createSubmitBtn').addEventListener('click', () => void submitCreate());
$<HTMLInputElement>('createNameInput').addEventListener('input', (e) => {
  $('charCount').textContent = `${(e.target as HTMLInputElement).value.length}/30`;
  $('createError').textContent = '';
});
$('shareSkyBtn').addEventListener('click', copyShare);
$('shareCommentBtn').addEventListener('click', openShareModal);
$('shareConfirmBtn').addEventListener('click', () => void confirmShare());
$('shareCancelBtn').addEventListener('click', closeShareModal);
$('shareModal').addEventListener('click', (e) => { if (e.target === e.currentTarget) closeShareModal(); });
$('goCreateBtn').addEventListener('click', () => { closeResultModal(); switchView('create'); });
$('goVoteBtn').addEventListener('click', () => { closeResultModal(); switchView('vote'); });
$('goAtlasBtn').addEventListener('click', () => { closeResultModal(); switchView('atlas'); });
$('closeResultBtn').addEventListener('click', closeResultModal);
$('vpCloseBtn').addEventListener('click', closeVotePreview);
$('vpVoteBtn').addEventListener('click', () => { if (S.previewId) void handleVote(S.previewId); });
$('soundBtn').addEventListener('click', () => {
  soundOn = !soundOn;
  lsSet(LS_SOUND, soundOn ? '1' : '0');
  syncSoundBtn();
  if (soundOn) sound.star(0.6);
});
syncSoundBtn();
$('resultModal').addEventListener('click', (e) => { if (e.target === e.currentTarget) closeResultModal(); });
$('votePreviewModal').addEventListener('click', (e) => { if (e.target === e.currentTarget) closeVotePreview(); });
document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape') { closeResultModal(); closeVotePreview(); closeShareModal(); closeHowto(); }
});
$('atlasZoomIn').addEventListener('click', () => zoomAtlasAt(A.w / 2, A.h / 2, 1.28));
$('atlasZoomOut').addEventListener('click', () => zoomAtlasAt(A.w / 2, A.h / 2, 0.78));
$('atlasReset').addEventListener('click', () => { A.selectedId = null; atlasFitAll(); updateAtlasCard(null); });
window.addEventListener('resize', () => {
  proj.resize();
  resizeAtlas();
  if (S.mode === 'atlas' && S.atlas) atlasFitAll();
  if (S.previewId) syncVotePreview();
});

/* ---------- loop + boot ---------- */
function frame(now: number): void {
  if (S.ready) {
    if (S.mode === 'solve' || S.mode === 'create') { syncView(); renderMainSky(skyCtx, proj, view, now); }
    else if (S.mode === 'atlas') renderAtlas(now);
  }
  requestAnimationFrame(frame);
}

function applyInit(d: InitResponse): void {
  S.today = d.today;
  S.day = d.day;
  S.isToday = d.isToday;
  S.share = d.share;
  S.shared = d.shared;
  S.puzzle = d.puzzle;
  S.solve = d.solve;
  S.streak = d.streak;
  S.entries = d.entries;
  S.myVote = d.myVote;
  S.myEntryId = d.myEntryId;
  S.atlasCount = d.atlasCount;
  S.known = new Set(d.solve.known ?? []);
  // Lines already proven right come back on reload, so a returning player keeps them.
  if (d.solve.status === 'playing' && S.solveEdges.length === 0) S.solveEdges.push(...S.known);
  solveSky = generateSky(d.puzzle.dateStr);
  demoPair = d.demo ?? null; // server-picked, never a line of the answer
  createSky = generateSky(d.day); // entries belong to this post's night
  if (d.solve.status === 'won') view.solveAnim = 1;
}

let started = false;
async function boot(): Promise<void> {
  if (!started) { started = true; proj.resize(); requestAnimationFrame(frame); }
  try {
    applyInit(await api.init());
    S.ready = true;
    switchView('solve');
    if (!lsGet(LS_HOWTO) && S.solve.status === 'playing' && S.solve.tries === 0) openHowto();
    api.atlas().then((r) => { S.atlas = r.items; syncHeader(); }).catch(() => { /* loaded again on open */ });
  } catch (e) {
    $('promptTitle').textContent = 'The sky is cloudy';
    $('promptSub').textContent = `${e instanceof ApiError ? e.message : 'Could not reach the server.'} Tap here to try again.`;
    $('promptCard').addEventListener('click', () => {
      $('promptSub').textContent = 'Looking up…';
      void boot();
    }, { once: true });
  }
}

void boot();
