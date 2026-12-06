// @ts-nocheck
// CREASE pure game logic, ported verbatim from the prototype (seeding, fold geometry, generator, scoring).
/* =========================================================================
 * 2. CONSTANTS & SEEDED PRNG
 * ========================================================================= */
const MAX_FOLDS = 3
const MAX_TRIES = 3
const HOLE_RADIUS = 0.044
const MATCH_TOLERANCE = 0.088
const FOLD_ORDER = ['V', 'H', 'D1', 'D2']
const MONTHS_SHORT = [
  'Jan',
  'Feb',
  'Mar',
  'Apr',
  'May',
  'Jun',
  'Jul',
  'Aug',
  'Sep',
  'Oct',
  'Nov',
  'Dec',
]

const FOLD_META = {
  V: {id: 'V', short: 'Vertical |', nx: -1, ny: 0},
  H: {id: 'H', short: 'Horizontal —', nx: 0, ny: -1},
  D1: {id: 'D1', short: 'Diagonal ↘', nx: -Math.SQRT1_2, ny: Math.SQRT1_2},
  D2: {id: 'D2', short: 'Diagonal ↙', nx: -Math.SQRT1_2, ny: -Math.SQRT1_2},
}

function hashString(str) {
  let h = 2166136261 >>> 0
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i)
    h = Math.imul(h, 16777619)
  }
  return h >>> 0
}

function createPRNG(seedStr) {
  let a = hashString(seedStr) || 1
  return function next() {
    a = (a + 0x6d2b79f5) >>> 0
    let t = Math.imul(a ^ (a >>> 15), 1 | a)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

/* =========================================================================
 * 3. EXACT PAPER FOLDING GEOMETRY ENGINE
 * Unit square [0, 1]^2, Sutherland-Hodgman layer stack & rigid 2D isometries
 * ========================================================================= */
const IDENTITY_MAT = {a: 1, b: 0, c: 0, d: 1, tx: 0, ty: 0}

function applyMat(m, pt) {
  return {x: m.a * pt.x + m.b * pt.y + m.tx, y: m.c * pt.x + m.d * pt.y + m.ty}
}

function invertRigidMat(m) {
  return {
    a: m.a,
    b: m.c,
    c: m.b,
    d: m.d,
    tx: -(m.a * m.tx + m.c * m.ty),
    ty: -(m.b * m.tx + m.d * m.ty),
  }
}

function reflectMatForLine(line) {
  const {nx, ny, c} = line
  return {
    a: 1 - 2 * nx * nx,
    b: -2 * nx * ny,
    c: -2 * nx * ny,
    d: 1 - 2 * ny * ny,
    tx: 2 * c * nx,
    ty: 2 * c * ny,
  }
}

function multiplyMat(m1, m2) {
  return {
    a: m1.a * m2.a + m1.b * m2.c,
    b: m1.a * m2.b + m1.b * m2.d,
    c: m1.c * m2.a + m1.d * m2.c,
    d: m1.c * m2.b + m1.d * m2.d,
    tx: m1.a * m2.tx + m1.b * m2.ty + m1.tx,
    ty: m1.c * m2.tx + m1.d * m2.ty + m1.ty,
  }
}

function reflectPoint(pt, line) {
  const dist = pt.x * line.nx + pt.y * line.ny - line.c
  return {x: pt.x - 2 * dist * line.nx, y: pt.y - 2 * dist * line.ny}
}

function signedPolyArea(poly) {
  if (!poly || poly.length < 3) return 0
  let sum = 0
  for (let i = 0; i < poly.length; i++) {
    const p1 = poly[i]
    const p2 = poly[(i + 1) % poly.length]
    sum += p1.x * p2.y - p2.x * p1.y
  }
  return sum * 0.5
}

function cleanPolygon(pts) {
  const out = []
  for (let i = 0; i < pts.length; i++) {
    const p = pts[i]
    const prev = out[out.length - 1]
    if (!prev || Math.hypot(p.x - prev.x, p.y - prev.y) > 1e-6) out.push(p)
  }
  if (
    out.length > 1 &&
    Math.hypot(
      out[0].x - out[out.length - 1].x,
      out[0].y - out[out.length - 1].y,
    ) <= 1e-6
  ) {
    out.pop()
  }
  return Math.abs(signedPolyArea(out)) > 1e-5 ? out : []
}

function clipPolygonHalfPlane(poly, nx, ny, c, keepPositive) {
  if (!poly || poly.length < 3) return []
  const EPS = 1e-9
  const sign = keepPositive ? 1 : -1
  const out = []
  for (let i = 0; i < poly.length; i++) {
    const a = poly[i]
    const b = poly[(i + 1) % poly.length]
    const da = (a.x * nx + a.y * ny - c) * sign
    const db = (b.x * nx + b.y * ny - c) * sign
    const aIn = da >= -EPS
    const bIn = db >= -EPS
    if (aIn && bIn) {
      out.push(b)
    } else if (aIn && !bIn) {
      const denom = da - db
      if (Math.abs(denom) > EPS) {
        const t = da / denom
        out.push({x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t})
      }
    } else if (!aIn && bIn) {
      const denom = da - db
      if (Math.abs(denom) > EPS) {
        const t = da / denom
        out.push({x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t})
      }
      out.push(b)
    }
  }
  return cleanPolygon(out)
}

function clipPolyToConvex(subject, clipConvex) {
  let out = subject
  const winding = signedPolyArea(clipConvex) >= 0 ? 1 : -1
  for (let i = 0; i < clipConvex.length && out.length >= 3; i++) {
    const a = clipConvex[i]
    const b = clipConvex[(i + 1) % clipConvex.length]
    const ex = b.x - a.x
    const ey = b.y - a.y
    const len = Math.hypot(ex, ey)
    if (len < 1e-9) continue
    // Inward normal for convex polygon regardless of CW/CCW winding
    const nx = (-ey / len) * winding
    const ny = (ex / len) * winding
    const c = a.x * nx + a.y * ny
    out = clipPolygonHalfPlane(out, nx, ny, c, true)
  }
  return out
}

function pointInPoly(pt, poly) {
  if (!poly || poly.length < 3) return false
  let inside = false
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const xi = poly[i].x,
      yi = poly[i].y
    const xj = poly[j].x,
      yj = poly[j].y
    const intersect =
      yi > pt.y !== yj > pt.y &&
      pt.x < ((xj - xi) * (pt.y - yi)) / (yj - yi + 1e-15) + xi
    if (intersect) inside = !inside
  }
  return inside
}

function minDistPointToPolyEdge(pt, poly) {
  let minD = Infinity
  for (let i = 0; i < poly.length; i++) {
    const a = poly[i]
    const b = poly[(i + 1) % poly.length]
    const dx = b.x - a.x
    const dy = b.y - a.y
    const lenSq = dx * dx + dy * dy
    const t =
      lenSq > 1e-12
        ? Math.max(
            0,
            Math.min(1, ((pt.x - a.x) * dx + (pt.y - a.y) * dy) / lenSq),
          )
        : 0
    const d = Math.hypot(pt.x - (a.x + dx * t), pt.y - (a.y + dy * t))
    if (d < minD) minD = d
  }
  return minD
}

function createBlankSheet() {
  return [
    {
      poly: [
        {x: 0, y: 0},
        {x: 1, y: 0},
        {x: 1, y: 1},
        {x: 0, y: 1},
      ],
      toOrig: {...IDENTITY_MAT},
      fromOrig: {...IDENTITY_MAT},
      flipped: false,
    },
  ]
}

function computeFoldLine(layers, foldType) {
  const {nx, ny} = FOLD_META[foldType]
  const ux = -ny,
    uy = nx
  let minProj = Infinity,
    maxProj = -Infinity,
    minT = Infinity,
    maxT = -Infinity
  for (let i = 0; i < layers.length; i++) {
    const poly = layers[i].poly
    for (let j = 0; j < poly.length; j++) {
      const p = poly[j]
      const proj = p.x * nx + p.y * ny
      const tang = p.x * ux + p.y * uy
      if (proj < minProj) minProj = proj
      if (proj > maxProj) maxProj = proj
      if (tang < minT) minT = tang
      if (tang > maxT) maxT = tang
    }
  }
  const c = (minProj + maxProj) * 0.5
  const tMid = (minT + maxT) * 0.5
  return {
    type: foldType,
    nx,
    ny,
    ux,
    uy,
    c,
    cx: nx * c + ux * tMid,
    cy: ny * c + uy * tMid,
    tMin: minT,
    tMax: maxT,
  }
}

function splitLayersForFold(layers, foldType) {
  const line = computeFoldLine(layers, foldType)
  const R = reflectMatForLine(line)
  const stayPieces = []
  const movePieces = []
  const creaseSegmentsOrig = []

  for (let i = 0; i < layers.length; i++) {
    const layer = layers[i]
    const stayPoly = clipPolygonHalfPlane(
      layer.poly,
      line.nx,
      line.ny,
      line.c,
      true,
    )
    const movePoly = clipPolygonHalfPlane(
      layer.poly,
      line.nx,
      line.ny,
      line.c,
      false,
    )

    if (stayPoly.length >= 3) {
      stayPieces.push({
        poly: stayPoly,
        toOrig: layer.toOrig,
        fromOrig: layer.fromOrig,
        flipped: layer.flipped,
      })
    }
    if (movePoly.length >= 3) {
      const postPoly = movePoly.map(p => reflectPoint(p, line))
      const postToOrig = multiplyMat(layer.toOrig, R)
      movePieces.push({
        prePoly: movePoly,
        postPoly,
        preToOrig: layer.toOrig,
        preFromOrig: layer.fromOrig,
        postToOrig,
        postFromOrig: invertRigidMat(postToOrig),
        preFlipped: layer.flipped,
        postFlipped: !layer.flipped,
      })
    }
    if (stayPoly.length >= 3 && movePoly.length >= 3) {
      const onLine = stayPoly.filter(
        p => Math.abs(p.x * line.nx + p.y * line.ny - line.c) < 1e-4,
      )
      if (onLine.length >= 2) {
        onLine.sort(
          (a, b) =>
            a.x * line.ux + a.y * line.uy - (b.x * line.ux + b.y * line.uy),
        )
        creaseSegmentsOrig.push([
          applyMat(layer.toOrig, onLine[0]),
          applyMat(layer.toOrig, onLine[onLine.length - 1]),
        ])
      }
    }
  }

  const nextLayers = [...stayPieces]
  for (let i = movePieces.length - 1; i >= 0; i--) {
    const mp = movePieces[i]
    nextLayers.push({
      poly: mp.postPoly,
      toOrig: mp.postToOrig,
      fromOrig: mp.postFromOrig,
      flipped: mp.postFlipped,
    })
  }
  return {line, stayPieces, movePieces, nextLayers, creaseSegmentsOrig}
}

function simulateFoldSequence(foldTypes) {
  let layers = createBlankSheet()
  const steps = []
  const creases = []
  for (let i = 0; i < foldTypes.length; i++) {
    const split = splitLayersForFold(layers, foldTypes[i])
    steps.push({foldType: foldTypes[i], beforeLayers: layers, ...split})
    creases.push(...split.creaseSegmentsOrig)
    layers = split.nextLayers
  }
  return {layers, steps, creases}
}

function punchLayers(layers, punchPt) {
  const holes = []
  let hitCount = 0
  for (let i = 0; i < layers.length; i++) {
    if (pointInPoly(punchPt, layers[i].poly)) {
      hitCount++
      const orig = applyMat(layers[i].toOrig, punchPt)
      if (!holes.some(h => Math.hypot(h.x - orig.x, h.y - orig.y) < 0.015)) {
        holes.push({x: orig.x, y: orig.y})
      }
    }
  }
  return {holes, hitCount}
}

function getSheetCenterPoint(layers) {
  let bestPt = {x: 0.25, y: 0.25},
    bestScore = -1
  const N = 17
  for (let gx = 1; gx < N; gx++) {
    for (let gy = 1; gy < N; gy++) {
      const pt = {x: gx / N, y: gy / N}
      let count = 0,
        minEdge = Infinity
      for (let i = 0; i < layers.length; i++) {
        if (pointInPoly(pt, layers[i].poly)) {
          count++
          minEdge = Math.min(
            minEdge,
            minDistPointToPolyEdge(pt, layers[i].poly),
          )
        }
      }
      if (count > 0) {
        const score = count * 10 + Math.min(minEdge, 0.12) * 20
        if (score > bestScore) {
          bestScore = score
          bestPt = pt
        }
      }
    }
  }
  return bestPt
}

function evaluateAttempt(targetHoles, playerHoles) {
  const pairs = []
  for (let ti = 0; ti < targetHoles.length; ti++) {
    for (let pi = 0; pi < playerHoles.length; pi++) {
      const d = Math.hypot(
        targetHoles[ti].x - playerHoles[pi].x,
        targetHoles[ti].y - playerHoles[pi].y,
      )
      if (d <= MATCH_TOLERANCE) pairs.push({ti, pi, d})
    }
  }
  pairs.sort((a, b) => a.d - b.d)

  const matchedTarget = new Set()
  const matchedPlayer = new Set()
  for (let i = 0; i < pairs.length; i++) {
    const {ti, pi} = pairs[i]
    if (!matchedTarget.has(ti) && !matchedPlayer.has(pi)) {
      matchedTarget.add(ti)
      matchedPlayer.add(pi)
    }
  }

  const targetResults = targetHoles.map((h, idx) => ({
    x: h.x,
    y: h.y,
    matched: matchedTarget.has(idx),
  }))
  const extraPlayerHoles = playerHoles.filter(
    (_h, idx) => !matchedPlayer.has(idx),
  )
  const won =
    matchedTarget.size === targetHoles.length &&
    playerHoles.length === targetHoles.length
  return {
    won,
    matchedCount: matchedTarget.size,
    totalTarget: targetHoles.length,
    extraCount: extraPlayerHoles.length,
    targetResults,
    extraPlayerHoles,
  }
}

/* =========================================================================
 * 4. UTC DATE & DAILY PUZZLE GENERATOR (BACKWARD BY CONSTRUCTION)
 * ========================================================================= */
function getActiveUTCDate(offsetDays) {
  const now = new Date()
  return new Date(
    Date.UTC(
      now.getUTCFullYear(),
      now.getUTCMonth(),
      now.getUTCDate() + offsetDays,
    ),
  )
}

function formatUTCDateKey(date) {
  return `${date.getUTCFullYear()}-${String(date.getUTCMonth() + 1).padStart(2, '0')}-${String(date.getUTCDate()).padStart(2, '0')}`
}

function formatShortDate(date) {
  return `${MONTHS_SHORT[date.getUTCMonth()]} ${date.getUTCDate()}`
}

function prevUTCDateKey(dateKey) {
  const [y, m, d] = dateKey.split('-').map(Number)
  return formatUTCDateKey(new Date(Date.UTC(y, m - 1, d - 1)))
}

function getDifficultyProfile(dow) {
  switch (dow) {
    case 1:
      return {
        folds: 1,
        label: 'Mon · Gentle',
        pool: ['V', 'H'],
        requireDiag: 0,
        minHoles: 2,
      }
    case 2:
      return {
        folds: 1,
        label: 'Tue · Diagonal',
        pool: ['D1', 'D2'],
        requireDiag: 1,
        minHoles: 2,
      }
    case 3:
      return {
        folds: 2,
        label: 'Wed · Classic',
        pool: ['V', 'H'],
        requireDiag: 0,
        minHoles: 3,
      }
    case 4:
      return {
        folds: 2,
        label: 'Thu · Angled',
        pool: ['V', 'H', 'D1', 'D2'],
        requireDiag: 1,
        minHoles: 3,
      }
    case 5:
      return {
        folds: 2,
        label: 'Fri · Tricky',
        pool: ['V', 'H', 'D1', 'D2'],
        requireDiag: 1,
        minHoles: 4,
      }
    case 6:
      return {
        folds: 3,
        label: 'Sat · Deep',
        pool: ['V', 'H', 'D1', 'D2'],
        requireDiag: 0,
        minHoles: 4,
      }
    default:
      return {
        folds: 3,
        label: 'Sun · Master',
        pool: ['V', 'H', 'D1', 'D2'],
        requireDiag: 1,
        minHoles: 4,
      }
  }
}

function validateGeneratedHoles(holes, minHoles) {
  if (holes.length < minHoles) return false
  for (let i = 0; i < holes.length; i++) {
    const h = holes[i]
    if (h.x < 0.085 || h.x > 0.915 || h.y < 0.085 || h.y > 0.915) return false
    for (let j = i + 1; j < holes.length; j++) {
      if (Math.hypot(h.x - holes[j].x, h.y - holes[j].y) < 0.14) return false
    }
  }
  return true
}

function generateDailyPuzzle(utcDate) {
  const dateKey = formatUTCDateKey(utcDate)
  const profile = getDifficultyProfile(utcDate.getUTCDay())
  const rand = createPRNG(`CREASE-DAILY-v1-${dateKey}`)

  for (let attempt = 0; attempt < 90; attempt++) {
    const seq = []
    let diagCount = 0
    for (let f = 0; f < profile.folds; f++) {
      let pick = profile.pool[Math.floor(rand() * profile.pool.length)]
      if (f >= 2 && pick === seq[f - 1] && pick === seq[f - 2]) {
        pick =
          profile.pool[(profile.pool.indexOf(pick) + 1) % profile.pool.length]
      }
      if (pick === 'D1' || pick === 'D2') diagCount++
      seq.push(pick)
    }
    if (diagCount < profile.requireDiag) {
      const diagPool = ['D1', 'D2']
      seq[Math.floor(rand() * seq.length)] = diagPool[Math.floor(rand() * 2)]
    }

    const sim = simulateFoldSequence(seq)
    const candidates = []
    for (let ix = 1; ix < 15; ix++) {
      for (let iy = 1; iy < 15; iy++) {
        const pt = {
          x: (ix + (rand() - 0.5) * 0.35) / 15,
          y: (iy + (rand() - 0.5) * 0.35) / 15,
        }
        let hits = 0,
          minEdge = Infinity
        for (let l = 0; l < sim.layers.length; l++) {
          if (pointInPoly(pt, sim.layers[l].poly)) {
            hits++
            minEdge = Math.min(
              minEdge,
              minDistPointToPolyEdge(pt, sim.layers[l].poly),
            )
          }
        }
        if (hits >= 2 && minEdge >= 0.05) {
          const {holes} = punchLayers(sim.layers, pt)
          if (validateGeneratedHoles(holes, profile.minHoles)) {
            candidates.push({pt, holes, hits})
          }
        }
      }
    }

    if (candidates.length > 0) {
      candidates.sort((a, b) => b.hits - a.hits)
      const top = candidates.slice(0, Math.min(8, candidates.length))
      const chosen = top[Math.floor(rand() * top.length)]
      return {
        id: `daily-${dateKey}`,
        isDaily: true,
        dateKey,
        shortDate: formatShortDate(utcDate),
        difficultyLabel: profile.label,
        solutionFolds: seq,
        solutionPunch: chosen.pt,
        targetHoles: chosen.holes,
      }
    }
  }

  const fbSeq =
    profile.folds === 1
      ? ['V']
      : profile.folds === 2
        ? ['V', 'H']
        : ['V', 'H', 'D1']
  const fbSim = simulateFoldSequence(fbSeq)
  const fbPt = getSheetCenterPoint(fbSim.layers)
  return {
    id: `daily-${dateKey}`,
    isDaily: true,
    dateKey,
    shortDate: formatShortDate(utcDate),
    difficultyLabel: profile.label,
    solutionFolds: fbSeq,
    solutionPunch: fbPt,
    targetHoles: punchLayers(fbSim.layers, fbPt).holes,
  }
}

function buildStarterCommunityPuzzles() {
  const specs = [
    {
      id: 'starter-lantern',
      name: 'Paper Lantern',
      folds: ['V', 'H'],
      punch: {x: 0.24, y: 0.26},
    },
    {
      id: 'starter-kite',
      name: 'Origami Kite',
      folds: ['D1', 'D2'],
      punch: {x: 0.22, y: 0.5},
    },
    {
      id: 'starter-crown',
      name: 'Folded Crown',
      folds: ['V', 'H', 'D1'],
      punch: {x: 0.16, y: 0.34},
    },
  ]
  return specs.map(s => ({
    ...s,
    targetHoles: punchLayers(simulateFoldSequence(s.folds).layers, s.punch)
      .holes,
    createdAt: Date.UTC(2026, 0, 1),
    starter: true,
    author: 'Crease',
  }))
}

export {
  applyMat,
  buildStarterCommunityPuzzles,
  cleanPolygon,
  clipPolygonHalfPlane,
  clipPolyToConvex,
  computeFoldLine,
  createBlankSheet,
  createPRNG,
  evaluateAttempt,
  FOLD_META,
  FOLD_ORDER,
  formatShortDate,
  formatUTCDateKey,
  generateDailyPuzzle,
  getActiveUTCDate,
  getDifficultyProfile,
  getSheetCenterPoint,
  HOLE_RADIUS,
  hashString,
  IDENTITY_MAT,
  invertRigidMat,
  MATCH_TOLERANCE,
  MAX_FOLDS,
  MAX_TRIES,
  MONTHS_SHORT,
  minDistPointToPolyEdge,
  multiplyMat,
  pointInPoly,
  prevUTCDateKey,
  punchLayers,
  reflectMatForLine,
  reflectPoint,
  signedPolyArea,
  simulateFoldSequence,
  splitLayersForFold,
  validateGeneratedHoles,
}
