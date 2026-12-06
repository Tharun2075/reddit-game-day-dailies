// Shared sky logic, ported from the ASTERISM prototype (deterministic, no I/O).
export type Rgb = { r: number; g: number; b: number };
export type Star = { id: number; x: number; y: number; radius: number; brightness: number; tint: Rgb; twinklePhase: number; twinkleSpeed: number };
export type Dust = { x: number; y: number; r: number; a: number; phase: number; speed: number };
export type Sky = { dateStr: string; stars: Star[]; dust: Dust[] };
export type Template = { name?: string; motif: string; pts: [number, number][]; edges: [number, number][] };
export type BankShape = { motif: string; names: string[]; pts: [number, number][]; edges: [number, number][] };
export type MiniStar = { id: number; x: number; y: number; radius: number; brightness: number };
export type AtlasItem = { id: string; name: string; author: string; motif: string; dateStr: string; edges: string[]; stars: Record<string, MiniStar>; wx: number; wy: number };
/** entryId: the player entry it was promoted from; withheld: a mod removed the winner and the next one waits for review. */
export type Puzzle = { name: string; author: string; motif: string; dateStr: string; edges: string[]; entryId?: string; withheld?: boolean };

export function hashString(str: string): number {
  let h = 2166136261 >>> 0;
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

export function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return function () {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function formatUtcDate(date: Date): string {
  const y = date.getUTCFullYear();
  const m = String(date.getUTCMonth() + 1).padStart(2, '0');
  const d = String(date.getUTCDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

function ymd(dateStr: string): [number, number, number] {
  const [y = 1970, m = 1, d = 1] = dateStr.split('-').map(Number);
  return [y, m, d];
}

export function addUtcDays(dateStr: string, delta: number): string {
  const [y, m, d] = ymd(dateStr);
  return formatUtcDate(new Date(Date.UTC(y, m - 1, d + delta)));
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
export function prettyDate(dateStr: string): string {
  const [, m, d] = ymd(dateStr);
  return `${MONTHS[m - 1] ?? ''} ${d}`;
}

/**
 * Date shown on an Atlas card. dateStr is the sky night the figure was drawn on (one day
 * before it is played); an id of atlas_<D> means "promoted on D, played on D+1" (UTC),
 * so the card shows the puzzle day. Seeded old figures keep their own dateStr.
 */
export function atlasDayLabel(item: { id: string; dateStr: string }): string {
  const m = /^atlas_(\d{4}-\d{2}-\d{2})$/.exec(item.id);
  return prettyDate(m && m[1] ? addUtcDays(m[1], 1) : item.dateStr);
}

export function edgeKey(a: number, b: number): string {
  return a < b ? `${a}-${b}` : `${b}-${a}`;
}

export function parseEdge(key: string): [number, number] {
  const [a = -1, b = -1] = key.split('-').map(Number);
  return [a, b];
}

export const STAR_TINTS: Rgb[] = [
  { r: 235, g: 244, b: 255 },
  { r: 200, g: 226, b: 255 },
  { r: 255, g: 249, b: 238 },
  { r: 255, g: 231, b: 186 },
];

const skyCache = new Map<string, Sky>();
/** Deterministic daily sky: 40 well-spaced stars plus background dust. */
export function generateSky(dateStr: string): Sky {
  const cached = skyCache.get(dateStr);
  if (cached) return cached;
  const rand = mulberry32(hashString('ASTERISM_SKY_' + dateStr));
  const stars: Star[] = [];
  const margin = 0.085;
  let minDist = 0.095;
  let attempts = 0;
  while (stars.length < 40 && attempts < 5000) {
    attempts++;
    if (attempts === 2200) minDist = 0.078;
    if (attempts === 3600) minDist = 0.064;
    const x = margin + rand() * (1 - margin * 2);
    const y = margin + rand() * (1 - margin * 2);
    const ok = stars.every((s) => (s.x - x) ** 2 + (s.y - y) ** 2 >= minDist * minDist);
    if (ok) {
      const mag = Math.pow(rand(), 1.65);
      const tint = STAR_TINTS[Math.floor(rand() * STAR_TINTS.length)] ?? STAR_TINTS[0]!;
      stars.push({
        id: stars.length,
        x,
        y,
        radius: 1.9 + mag * 2.9,
        brightness: 0.56 + mag * 0.44,
        tint,
        twinklePhase: rand() * Math.PI * 2,
        twinkleSpeed: 0.7 + rand() * 1.9,
      });
    }
  }
  const dust: Dust[] = [];
  for (let i = 0; i < 110; i++) {
    dust.push({ x: rand(), y: rand(), r: 0.5 + rand() * 1.15, a: 0.14 + rand() * 0.34, phase: rand() * Math.PI * 2, speed: 0.4 + rand() * 1.1 });
  }
  const sky = { dateStr, stars, dust };
  skyCache.set(dateStr, sky);
  return sky;
}

export const SEEDED_TEMPLATES: Template[] = [
    {
      name: 'The Sleepy Heron',
      motif: 'heron',
      pts: [[0.26, 0.30], [0.38, 0.27], [0.44, 0.42], [0.58, 0.50], [0.74, 0.48], [0.55, 0.68], [0.50, 0.82]],
      edges: [[0,1],[1,2],[2,3],[3,4],[3,5],[5,6]]
    },
    {
      name: 'Paper Boat',
      motif: 'boat',
      pts: [[0.22, 0.58], [0.34, 0.74], [0.66, 0.74], [0.78, 0.58], [0.50, 0.56], [0.50, 0.28]],
      edges: [[0,1],[1,2],[2,3],[3,4],[4,0],[4,5],[5,3]]
    },
    {
      name: 'The Night Lantern',
      motif: 'lantern',
      pts: [[0.50, 0.20], [0.36, 0.38], [0.64, 0.38], [0.36, 0.64], [0.64, 0.64], [0.50, 0.80]],
      edges: [[0,1],[0,2],[1,3],[2,4],[3,5],[4,5]]
    },
    {
      name: 'Listening Fox',
      motif: 'fox',
      pts: [[0.32, 0.24], [0.40, 0.44], [0.60, 0.44], [0.68, 0.24], [0.50, 0.66], [0.28, 0.56], [0.72, 0.56]],
      edges: [[0,1],[1,2],[2,3],[0,5],[5,4],[4,6],[6,3]]
    },
    {
      name: 'Crescent Whale',
      motif: 'whale',
      pts: [[0.20, 0.56], [0.34, 0.40], [0.54, 0.38], [0.72, 0.52], [0.82, 0.40], [0.80, 0.64], [0.44, 0.62]],
      edges: [[0,1],[1,2],[2,3],[3,4],[3,5],[0,6],[6,3]]
    },
    {
      name: 'The Resting Owl',
      motif: 'owl',
      pts: [[0.38, 0.26], [0.50, 0.34], [0.62, 0.26], [0.34, 0.54], [0.66, 0.54], [0.50, 0.78]],
      edges: [[0,1],[1,2],[0,3],[2,4],[3,5],[4,5]]
    },
    {
      name: 'Starlight Crown',
      motif: 'crown',
      pts: [[0.22, 0.66], [0.26, 0.36], [0.40, 0.52], [0.50, 0.28], [0.60, 0.52], [0.74, 0.36], [0.78, 0.66]],
      edges: [[0,1],[1,2],[2,3],[3,4],[4,5],[5,6],[6,0]]
    },
    {
      name: 'Drifting Crane',
      motif: 'crane',
      pts: [[0.20, 0.46], [0.42, 0.44], [0.54, 0.24], [0.60, 0.54], [0.80, 0.50], [0.48, 0.74]],
      edges: [[0,1],[1,2],[1,3],[3,4],[3,5]]
    }
];

export const DAILY_SHAPE_BANK: BankShape[] = [
    {
      motif: 'kite',
      names: ['Wandering Kite', 'Paper Diamond', 'Windward Pennant', 'Silk Glider'],
      pts: [[0.50, 0.18], [0.32, 0.42], [0.68, 0.42], [0.50, 0.64], [0.56, 0.76], [0.46, 0.86]],
      edges: [[0,1],[0,2],[1,3],[2,3],[3,4],[4,5]]
    },
    {
      motif: 'compass',
      names: ['Broken Compass', 'North Star Needle', 'Sextant Cross', 'Brass Sundial'],
      pts: [[0.50, 0.20], [0.50, 0.50], [0.50, 0.80], [0.22, 0.50], [0.78, 0.50], [0.68, 0.32]],
      edges: [[0,1],[1,2],[3,1],[1,4],[0,5]]
    },
    {
      motif: 'harp',
      names: ['Silver Harp', 'Midnight Lyre', 'Echoing Bow', 'Velvet Cello'],
      pts: [[0.34, 0.24], [0.34, 0.78], [0.64, 0.72], [0.66, 0.46], [0.50, 0.34]],
      edges: [[0,1],[1,2],[2,3],[3,4],[4,0],[1,4]]
    },
    {
      motif: 'generic',
      names: ['Copper Kettle', 'Hearth Teapot', 'Steam Pitcher', 'Cinder Flask'],
      pts: [[0.24, 0.42], [0.38, 0.54], [0.36, 0.72], [0.64, 0.72], [0.66, 0.46], [0.44, 0.36], [0.78, 0.52]],
      edges: [[0,1],[1,2],[2,3],[3,4],[4,5],[5,1],[4,6]]
    },
    {
      motif: 'generic',
      names: ['Velvet Moth', 'Atlas Butterfly', 'Dusk Swallowtail', 'Cedar Cicada'],
      pts: [[0.50, 0.34], [0.50, 0.68], [0.24, 0.28], [0.26, 0.60], [0.76, 0.28], [0.74, 0.60]],
      edges: [[0,1],[0,2],[2,3],[3,1],[0,4],[4,5],[5,1]]
    },
    {
      motif: 'lantern',
      names: ['Salt Hourglass', 'Tide Glass', 'Amber Timer', 'Quiet Pendulum'],
      pts: [[0.30, 0.22], [0.70, 0.22], [0.50, 0.50], [0.30, 0.78], [0.70, 0.78]],
      edges: [[0,1],[0,2],[1,2],[2,3],[2,4],[3,4]]
    },
    {
      motif: 'boat',
      names: ['Harbor Skiff', 'Moonlight Ferry', 'Cove Gondola', 'Driftwood Schooner'],
      pts: [[0.20, 0.64], [0.34, 0.76], [0.68, 0.76], [0.80, 0.62], [0.48, 0.62], [0.48, 0.24], [0.70, 0.48]],
      edges: [[0,1],[1,2],[2,3],[3,0],[4,5],[5,6],[6,4]]
    },
    {
      motif: 'heron',
      names: ['Roosting Albatross', 'Northbound Tern', 'Solstice Swift', 'Harbor Gull'],
      pts: [[0.18, 0.44], [0.38, 0.38], [0.52, 0.52], [0.68, 0.36], [0.84, 0.42], [0.52, 0.74]],
      edges: [[0,1],[1,2],[2,3],[3,4],[2,5]]
    },
    {
      motif: 'crown',
      names: ['Stag Antlers', 'Winter Stag', 'Mossy Crown', 'Bramble Fork'],
      pts: [[0.50, 0.78], [0.36, 0.56], [0.64, 0.56], [0.24, 0.34], [0.40, 0.32], [0.60, 0.32], [0.76, 0.34]],
      edges: [[0,1],[0,2],[1,3],[1,4],[2,5],[2,6]]
    },
    {
      motif: 'generic',
      names: ['Rain Umbrella', 'Parlor Parasol', 'Cloud Canopy', 'Bell Mushroom'],
      pts: [[0.22, 0.48], [0.36, 0.32], [0.50, 0.26], [0.64, 0.32], [0.78, 0.48], [0.50, 0.46], [0.50, 0.78], [0.60, 0.80]],
      edges: [[0,1],[1,2],[2,3],[3,4],[4,0],[2,5],[5,6],[6,7]]
    },
    {
      motif: 'fox',
      names: ['Prowling Lynx', 'Dune Jackal', 'Shadow Hound', 'Cinder Cat'],
      pts: [[0.22, 0.42], [0.34, 0.28], [0.44, 0.44], [0.68, 0.46], [0.80, 0.34], [0.38, 0.72], [0.66, 0.72]],
      edges: [[0,1],[1,2],[2,3],[3,4],[2,5],[3,6]]
    },
    {
      motif: 'whale',
      names: ['Deep Nautilus', 'Coiled Ammonite', 'Tide Snail', 'Spiral Shell'],
      pts: [[0.50, 0.50], [0.62, 0.44], [0.66, 0.60], [0.48, 0.70], [0.30, 0.58], [0.32, 0.34], [0.58, 0.24]],
      edges: [[0,1],[1,2],[2,3],[3,4],[4,5],[5,6]]
    },
    {
      motif: 'lantern',
      names: ['Old Observatory', 'Lighthouse Keep', 'Bell Tower', 'Stone Cairn'],
      pts: [[0.50, 0.20], [0.38, 0.36], [0.62, 0.36], [0.34, 0.78], [0.66, 0.78], [0.50, 0.56]],
      edges: [[0,1],[0,2],[1,2],[1,3],[2,4],[3,4],[1,5],[2,5]]
    },
    {
      motif: 'generic',
      names: ['Silver Goblet', 'Starlight Chalice', 'Alembic Cup', 'Frost Urn'],
      pts: [[0.30, 0.24], [0.70, 0.24], [0.62, 0.48], [0.38, 0.48], [0.50, 0.68], [0.34, 0.80], [0.66, 0.80]],
      edges: [[0,1],[1,2],[2,3],[3,0],[2,4],[3,4],[4,5],[4,6],[5,6]]
    },
    {
      motif: 'compass',
      names: ['Forgotten Key', 'Skeleton Key', 'Attic Latch', 'Gilded Bolt'],
      pts: [[0.26, 0.38], [0.40, 0.28], [0.44, 0.46], [0.30, 0.54], [0.62, 0.60], [0.76, 0.72], [0.66, 0.78]],
      edges: [[0,1],[1,2],[2,3],[3,0],[2,4],[4,5],[5,6]]
    },
    {
      motif: 'crane',
      names: ['Folding Fan', 'Cedar Feather', 'Evening Leaf', 'Fern Frond'],
      pts: [[0.50, 0.78], [0.22, 0.44], [0.34, 0.30], [0.50, 0.24], [0.66, 0.30], [0.78, 0.44]],
      edges: [[0,1],[0,2],[0,3],[0,4],[0,5],[1,2],[2,3],[3,4],[4,5]]
    }
];

export const EXTRA_NAME_ADJECTIVES = [
    'Quiet', 'Amber', 'Distant', 'Velvet', 'Silver', 'Hollow', 'Wandering', 'Frosted',
    'Sunken', 'Lantern', 'Drifting', 'Cinder', 'Bramble', 'Solstice', 'Harbor', 'Linen'
  ];

export const EXTRA_NAME_NOUNS = [
    'Albatross', 'Orrery', 'Sextant', 'Spindle', 'Belfry', 'Gondola', 'Thistle', 'Chalice',
    'Pendulum', 'Monarch', 'Caravel', 'Cairn', 'Quill', 'Anvil', 'Loom', 'Telescope'
  ];

function toRoman(num: number): string {
  const map: [number, string][] = [[10, 'X'], [9, 'IX'], [5, 'V'], [4, 'IV'], [1, 'I']];
  let n = num;
  let out = '';
  for (const [val, sym] of map) {
    while (n >= val) { out += sym; n -= val; }
  }
  return out;
}

/** Never let two Atlas figures share a name: append II, III, ... on collision. */
export function makeUniqueAtlasName(rawName: string, existing: { name: string }[]): string {
  const taken = new Set(existing.map((item) => item.name.trim().toLowerCase()));
  const clean = rawName.trim();
  if (!taken.has(clean.toLowerCase())) return clean;
  const base = clean.replace(/\s+(?:II|III|IV|V|VI|VII|VIII|IX|X)$/i, '').trim();
  for (let n = 2; n <= 30; n++) {
    const candidate = `${base} ${toRoman(n)}`;
    if (!taken.has(candidate.toLowerCase())) return candidate;
  }
  return `${base} II`;
}

/** Map a normalized template onto real stars of a day's sky (seeded offset/scale, optional rotate+flip). */
export function fitTemplateToSky(stars: Star[], template: Template, seedStr: string, allowTransform = false): string[] {
  const rand = mulberry32(hashString('FIT_' + seedStr + '_' + (template.name || template.motif)));
  const ox = (rand() - 0.5) * 0.14;
  const oy = (rand() - 0.5) * 0.14;
  const scale = 0.84 + rand() * 0.2;
  const angle = allowTransform ? (rand() - 0.5) * 0.9 : 0;
  const flipX = allowTransform && rand() > 0.5 ? -1 : 1;
  const cosA = Math.cos(angle);
  const sinA = Math.sin(angle);
  const used = new Set<number>();
  const mapped: number[] = [];
  for (const [px, py] of template.pts) {
    const lx = (px - 0.5) * scale * flipX;
    const ly = (py - 0.5) * scale;
    const tx = 0.5 + lx * cosA - ly * sinA + ox;
    const ty = 0.5 + lx * sinA + ly * cosA + oy;
    let bestId = -1;
    let bestD = Infinity;
    for (const s of stars) {
      if (used.has(s.id)) continue;
      const d = (s.x - tx) ** 2 + (s.y - ty) ** 2;
      if (d < bestD) { bestD = d; bestId = s.id; }
    }
    if (bestId !== -1) { used.add(bestId); mapped.push(bestId); }
  }
  const edgeSet = new Set<string>();
  for (const [aIdx, bIdx] of template.edges) {
    const a = mapped[aIdx];
    const b = mapped[bIdx];
    if (a !== undefined && b !== undefined && a !== b) edgeSet.add(edgeKey(a, b));
  }
  return Array.from(edgeSet);
}

export function extractUsedStars(allStars: Star[], edges: string[]): Record<string, MiniStar> {
  const needed = new Set<number>();
  for (const k of edges) {
    const [a, b] = parseEdge(k);
    needed.add(a);
    needed.add(b);
  }
  const subset: Record<string, MiniStar> = {};
  for (const s of allStars) {
    if (needed.has(s.id)) subset[s.id] = { id: s.id, x: s.x, y: s.y, radius: s.radius, brightness: s.brightness };
  }
  return subset;
}

/** Golden-angle spiral slot in the Atlas world that keeps 350px clear of every figure. */
export function pickNextAtlasPosition(atlas: { wx: number; wy: number }[]): { wx: number; wy: number } {
  const cx = 1100;
  const cy = 780;
  for (let step = atlas.length; step < atlas.length + 80; step++) {
    const angle = step * 2.39996;
    const radius = 260 + Math.sqrt(step) * 240;
    const wx = Math.round(cx + Math.cos(angle) * radius * 1.25);
    const wy = Math.round(cy + Math.sin(angle) * radius * 0.88);
    if (atlas.every((item) => (item.wx - wx) ** 2 + (item.wy - wy) ** 2 > 350 * 350)) return { wx, wy };
  }
  return { wx: cx + atlas.length * 160, wy: cy };
}

export const HOUSE_AUTHOR = 'Asterism';

/** The first puzzle ever (for the day before install): The Sleepy Heron on that day's sky. */
export function dayOnePuzzle(puzzleDate: string): Puzzle {
  const tpl = SEEDED_TEMPLATES[0]!;
  const sky = generateSky(puzzleDate);
  return { name: tpl.name ?? 'The Sleepy Heron', author: HOUSE_AUTHOR, motif: tpl.motif, dateStr: puzzleDate, edges: fitTemplateToSky(sky.stars, tpl, puzzleDate + '_puzzle', false) };
}

/** House puzzle used when a day had no entries: a bank shape picked by date, name kept unique vs the Atlas. */
export function fallbackPuzzle(puzzleDate: string, atlas: { name: string }[]): Puzzle {
  const shape = DAILY_SHAPE_BANK[hashString(puzzleDate) % DAILY_SHAPE_BANK.length]!;
  const rand = mulberry32(hashString('FALLBACK_' + puzzleDate));
  const pick = shape.names[Math.floor(rand() * shape.names.length)] ?? shape.motif;
  const name = makeUniqueAtlasName(pick, atlas);
  const sky = generateSky(puzzleDate);
  return { name, author: HOUSE_AUTHOR, motif: shape.motif, dateStr: puzzleDate, edges: fitTemplateToSky(sky.stars, { ...shape, name }, puzzleDate + '_fallback', true) };
}

export function atlasItemFrom(p: Puzzle, id: string, atlas: AtlasItem[]): AtlasItem {
  const sky = generateSky(p.dateStr);
  const pos = pickNextAtlasPosition(atlas);
  return { id, name: makeUniqueAtlasName(p.name, atlas), author: p.author, motif: p.motif, dateStr: p.dateStr, edges: p.edges.slice(), stars: extractUsedStars(sky.stars, p.edges), wx: pos.wx, wy: pos.wy };
}

/**
 * 21 seeded constellations: the day-one puzzle (The Sleepy Heron, yesterday's sky)
 * plus 20 Atlas figures (7 curated templates + 13 bank shapes) dated 2..21 days ago.
 */
export function buildSeeds(today: string): { puzzle: Puzzle; atlas: AtlasItem[] } {
  const curated: [number, number, number][] = [
    [420, 430, 0], [960, 360, 0], [1520, 440, 0], [640, 880, 0], [1220, 830, 0], [1760, 880, 0], [980, 1260, 0],
  ];
  const atlas: AtlasItem[] = [];
  const templates: { tpl: Template; transform: boolean }[] = [];
  for (let i = 1; i < SEEDED_TEMPLATES.length; i++) templates.push({ tpl: SEEDED_TEMPLATES[i]!, transform: false });
  for (let i = 0; i < 13; i++) {
    const shape = DAILY_SHAPE_BANK[i]!;
    templates.push({ tpl: { ...shape, name: shape.names[0] ?? shape.motif }, transform: true });
  }
  templates.forEach(({ tpl, transform }, i) => {
    const dateStr = addUtcDays(today, -(templates.length + 1 - i));
    const sky = generateSky(dateStr);
    const edges = fitTemplateToSky(sky.stars, tpl, dateStr + '_atlas', transform);
    const slot = curated[i];
    const pos = slot ? { wx: slot[0], wy: slot[1] } : pickNextAtlasPosition(atlas);
    atlas.push({
      id: `atlas_seed_${i}`,
      name: makeUniqueAtlasName(tpl.name ?? tpl.motif, atlas),
      author: HOUSE_AUTHOR,
      motif: tpl.motif,
      dateStr,
      edges,
      stars: extractUsedStars(sky.stars, edges),
      wx: pos.wx,
      wy: pos.wy,
    });
  });
  return { puzzle: dayOnePuzzle(addUtcDays(today, -1)), atlas };
}

/** Puzzle credit: a player-drawn sky names its creator; the house sky never gets an invented one. */
export function skyCredit(author: string): string {
  return author === HOUSE_AUTHOR ? 'House sky' : `Community sky — drawn by u/${author}`;
}
