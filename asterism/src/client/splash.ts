// Inline post view: this post's own night sky (no lines, no spoilers), its puzzle name and creator, and a button into the game.
import { context, navigateTo, requestExpandedMode } from '@devvit/web/client';
import { drawMiniConstellation } from './renderer.ts';
import { formatUtcDate, generateSky, HOUSE_AUTHOR, prettyDate } from '../shared/sky.ts';
import { api } from './api.ts';

type PostData = { date?: string; name?: string; author?: string; lines?: number };
const pd = (context.postData ?? {}) as PostData;
const today = formatUtcDate(new Date());
let day = typeof pd.date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(pd.date) && pd.date <= today ? pd.date : today;

const $ = (id: string) => document.getElementById(id)!;
const canvas = $('sky') as HTMLCanvasElement;
const paint = () => drawMiniConstellation(canvas, {}, [], { background: true, allStars: generateSky(day).stars });

function show(name: string | undefined, author: string | undefined, lines: number | undefined, isToday: boolean): void {
  $('meta').textContent = `${isToday ? "Tonight's sky" : 'Night of'} · ${prettyDate(day)} UTC`;
  if (name) $('title').textContent = name;
  const by = $('byline');
  by.replaceChildren();
  if (author && author !== HOUSE_AUTHOR) {
    by.append('Drawn by ');
    const a = document.createElement('button');
    a.type = 'button';
    a.className = 'user';
    a.textContent = `u/${author}`;
    a.addEventListener('click', () => navigateTo(`https://www.reddit.com/user/${encodeURIComponent(author)}`));
    by.append(a);
  } else by.append('From the house sky');
  if (lines) by.append(` · ${lines} lines`);
  $('playBtn').textContent = isToday ? "Play tonight's sky" : 'Replay this night';
}

paint();
show(pd.name, pd.author, pd.lines, day === today);
window.addEventListener('resize', paint);
$('playBtn').addEventListener('click', (e) => requestExpandedMode(e, 'game'));

// Fill in the live puzzle (older posts made before postData carried it) without blocking first paint.
api
  .init()
  .then((d) => {
    if (d.day !== day) {
      day = d.day;
      paint();
    }
    show(d.puzzle.name, d.puzzle.author, d.solve.total, d.isToday);
    const n = d.entries.length;
    $('cue').textContent = !d.isToday
      ? 'Drawing and voting are open on tonight’s post'
      : d.solve.status !== 'playing'
        ? `${d.solve.status === 'won' ? 'Solved here' : 'Revealed'} — ${n ? `${n} drawing${n === 1 ? '' : 's'} up for tomorrow` : 'be the first to draw tomorrow’s sky'}`
        : n
          ? `${n} drawing${n === 1 ? '' : 's'} up for tomorrow’s sky`
          : '3 tries, then draw your own for tomorrow';
  })
  .catch(() => {});
