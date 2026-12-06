// @ts-nocheck
// Ported from the Crease prototype (gemini-oneshot/crease-files/game.js) by tools/port_client.py,
// then hand-edited (waves 2-3). Do not rerun `npm run port`: it would drop those fixes.
import {navigateTo} from '@devvit/web/client'
import {
  applyMat,
  clipPolyToConvex,
  computeFoldLine,
  createBlankSheet,
  createPRNG,
  evaluateAttempt,
  FOLD_META,
  FOLD_ORDER,
  generateDailyPuzzle,
  getSheetCenterPoint,
  HOLE_RADIUS,
  MAX_FOLDS,
  MAX_TRIES,
  minDistPointToPolyEdge,
  pointInPoly,
  punchLayers,
  simulateFoldSequence,
  splitLayersForFold,
} from '../shared/crease.ts'
import {loginNote, newerStats} from '../shared/guard.ts'
import {dateFromKey, hintFor, playControls} from '../shared/logic.ts'
import {createSound} from '../shared/sound.ts'
import {
  isStarterPuzzle,
  makerLoginNote,
  makerSaveUi,
  puzzleByline,
  START_HINT,
  buildShareText as shareTextFor,
} from '../shared/ux.ts'

function prefersReducedMotion() {
  return window.matchMedia?.('(prefers-reduced-motion: reduce)').matches
}

async function api(path, body) {
  const send = () =>
    fetch(
      `/${path}`,
      body === undefined
        ? undefined
        : {
            method: 'POST',
            headers: {'Content-Type': 'application/json'},
            body: JSON.stringify(body),
          },
    )
  let rsp = await send()
  // Share: a cold-start gateway error or "thread not ready" 503 gets one retry.
  if (path === 'api/share' && [502, 503, 504].includes(rsp.status)) {
    await new Promise(r => setTimeout(r, 1500))
    rsp = await send()
  }
  const json = await rsp.json()
  if (!rsp.ok)
    throw Object.assign(new Error(json.error || `HTTP ${rsp.status}`), {
      status: rsp.status,
    })
  return json
}

async function main() {
  // The first /api/init after a cold start can fail; retry before giving up.
  let init
  for (let i = 0; ; i++) {
    try {
      init = await api('api/init')
      break
    } catch (e) {
      if (i >= 2) throw e
      await new Promise(r => setTimeout(r, 1500 * (i + 1)))
    }
  }
  const cache = {
    post: init.post,
    streak: init.streak,
    daily: init.daily,
    community: init.community,
    solved: init.solved,
    stats: init.stats,
    shared: !!init.shared,
    username: init.username,
    dailyDate: dateFromKey(
      init.post.kind === 'daily'
        ? init.post.dateKey
        : new Date().toISOString().slice(0, 10),
    ),
  }
  /* =========================================================================
   * 5. PROCEDURAL COTTON PAPER TEXTURE & 3D CANVAS RENDERER
   * ========================================================================= */
  function createPaperPattern(baseHex, fibreAlpha) {
    const tile = document.createElement('canvas')
    tile.width = 160
    tile.height = 160
    const tctx = tile.getContext('2d')
    tctx.fillStyle = baseHex
    tctx.fillRect(0, 0, 160, 160)

    const rand = createPRNG(`PAPER-${baseHex}`)
    for (let i = 0; i < 240; i++) {
      const x = rand() * 160,
        y = rand() * 160,
        len = 3 + rand() * 9,
        ang = rand() * Math.PI * 2
      tctx.strokeStyle = `${rand() > 0.45 ? 'rgba(130,108,78,' : 'rgba(255,255,255,'}${(fibreAlpha * (0.35 + rand() * 0.65)).toFixed(3)})`
      tctx.lineWidth = 0.7
      tctx.beginPath()
      tctx.moveTo(x, y)
      tctx.lineTo(x + Math.cos(ang) * len, y + Math.sin(ang) * len)
      tctx.stroke()
    }
    for (let i = 0; i < 340; i++) {
      const r = 0.4 + rand() * 0.7
      tctx.fillStyle =
        rand() > 0.5
          ? `rgba(118,96,68,${(fibreAlpha * 0.55).toFixed(3)})`
          : `rgba(255,253,248,${(fibreAlpha * 0.75).toFixed(3)})`
      tctx.fillRect(rand() * 160, rand() * 160, r, r)
    }
    return tile
  }

  const frontTile = createPaperPattern('#faf6ee', 0.11)
  const backTile = createPaperPattern('#ede4d2', 0.13)

  function project3DFoldPoint(pt, line, angleRad) {
    const dx = pt.x - line.cx,
      dy = pt.y - line.cy
    const s = dx * line.ux + dy * line.uy
    const d = dx * line.nx + dy * line.ny
    const dNew = d * Math.cos(angleRad)
    const zNew = -d * Math.sin(angleRad)
    const x3 = line.cx + s * line.ux + dNew * line.nx
    const y3 = line.cy + s * line.uy + dNew * line.ny
    const camD = 3.1
    const scale = camD / Math.max(0.8, camD - zNew)
    return {x: 0.5 + (x3 - 0.5) * scale, y: 0.5 + (y3 - 0.5) * scale}
  }

  function buildClippedHolePoly(center, radius, segments, hostPoly) {
    const ring = []
    for (let i = 0; i < segments; i++) {
      const a = (i / segments) * Math.PI * 2
      ring.push({
        x: center.x + Math.cos(a) * radius,
        y: center.y + Math.sin(a) * radius,
      })
    }
    return hostPoly ? clipPolyToConvex(ring, hostPoly) : ring
  }

  // pad is a number (sheet fills the box) or {x, y} canvas offsets from the viewport.
  function toCanvasCoords(pt, pad, size) {
    const ox = typeof pad === 'number' ? pad : pad.x,
      oy = typeof pad === 'number' ? pad : pad.y
    return {x: ox + pt.x * size, y: oy + pt.y * size}
  }

  function tracePolyPath(ctx, poly, pad, size) {
    if (!poly || poly.length < 3) return
    const p0 = toCanvasCoords(poly[0], pad, size)
    ctx.moveTo(p0.x, p0.y)
    for (let i = 1; i < poly.length; i++) {
      const p = toCanvasCoords(poly[i], pad, size)
      ctx.lineTo(p.x, p.y)
    }
    ctx.closePath()
  }

  function drawPaperPiece(ctx, opts) {
    const {
      poly,
      holes = [],
      flipped = false,
      layerDepth = 0,
      totalLayers = 1,
      pad,
      size,
      shadeAlpha = 0,
      shadowBlur = 10,
      shadowOffsetY = 4,
      shadowAlpha = 0.14,
      frontPattern,
      backPattern,
    } = opts
    if (!poly || poly.length < 3) return

    ctx.save()
    // Cut each hole with its own clip: an evenodd fill would refill where two holes overlap.
    for (let i = 0; i < holes.length; i++) {
      ctx.beginPath()
      ctx.rect(-1e4, -1e4, 2e4, 2e4)
      tracePolyPath(ctx, holes[i], pad, size)
      ctx.clip('evenodd')
    }
    ctx.beginPath()
    tracePolyPath(ctx, poly, pad, size)

    ctx.save()
    ctx.shadowColor = `rgba(42,30,18,${shadowAlpha.toFixed(3)})`
    ctx.shadowBlur = shadowBlur
    ctx.shadowOffsetY = shadowOffsetY
    ctx.fillStyle = flipped ? backPattern : frontPattern
    ctx.fill()
    ctx.restore()

    const totalShade = Math.min(
      0.28,
      Math.max(0, totalLayers - 1 - layerDepth) * 0.032 + shadeAlpha,
    )
    if (totalShade > 0.002) {
      ctx.fillStyle = `rgba(74,56,36,${totalShade.toFixed(3)})`
      ctx.fill()
    }

    ctx.lineWidth = 1.25
    ctx.strokeStyle = flipped ? 'rgba(92,74,52,0.28)' : 'rgba(110,90,66,0.22)'
    ctx.stroke()

    for (let i = 0; i < holes.length; i++) {
      ctx.beginPath()
      tracePolyPath(ctx, holes[i], pad, size)
      ctx.lineWidth = 1.35
      ctx.strokeStyle = 'rgba(56,42,26,0.28)'
      ctx.stroke()
    }
    ctx.restore()
  }

  function drawEmbossedCreases(ctx, creases, pad, size) {
    if (!creases?.length) return
    ctx.save()
    ctx.lineCap = 'round'
    for (let i = 0; i < creases.length; i++) {
      const ca = toCanvasCoords(creases[i][0], pad, size)
      const cb = toCanvasCoords(creases[i][1], pad, size)
      ctx.beginPath()
      ctx.moveTo(ca.x, ca.y)
      ctx.lineTo(cb.x, cb.y)
      ctx.strokeStyle = 'rgba(96,76,52,0.2)'
      ctx.lineWidth = 2.1
      ctx.stroke()
      ctx.beginPath()
      ctx.moveTo(ca.x + 1, ca.y + 1)
      ctx.lineTo(cb.x + 1, cb.y + 1)
      ctx.strokeStyle = 'rgba(255,253,248,0.65)'
      ctx.lineWidth = 1
      ctx.stroke()
    }
    ctx.restore()
  }

  function drawFoldPreviewLine(ctx, line, pad, size) {
    const tCenter = line.cx * line.ux + line.cy * line.uy
    const p1 = {
      x: line.cx + line.ux * (line.tMin - 0.08 - tCenter),
      y: line.cy + line.uy * (line.tMin - 0.08 - tCenter),
    }
    const p2 = {
      x: line.cx + line.ux * (line.tMax + 0.08 - tCenter),
      y: line.cy + line.uy * (line.tMax + 0.08 - tCenter),
    }
    const c1 = toCanvasCoords(p1, pad, size),
      c2 = toCanvasCoords(p2, pad, size)

    ctx.save()
    ctx.setLineDash([7, 6])
    ctx.lineWidth = 2.2
    ctx.strokeStyle = 'rgba(184,74,50,0.72)'
    ctx.beginPath()
    ctx.moveTo(c1.x, c1.y)
    ctx.lineTo(c2.x, c2.y)
    ctx.stroke()

    ctx.setLineDash([])
    const aStart = toCanvasCoords(
      {x: line.cx - line.nx * 0.14, y: line.cy - line.ny * 0.14},
      pad,
      size,
    )
    const aEnd = toCanvasCoords(
      {x: line.cx + line.nx * 0.04, y: line.cy + line.ny * 0.04},
      pad,
      size,
    )
    const ang = Math.atan2(aEnd.y - aStart.y, aEnd.x - aStart.x)
    ctx.strokeStyle = 'rgba(184,74,50,0.85)'
    ctx.lineCap = 'round'
    ctx.beginPath()
    ctx.moveTo(aStart.x, aStart.y)
    ctx.lineTo(aEnd.x, aEnd.y)
    ctx.moveTo(
      aEnd.x - 8 * Math.cos(ang - 0.55),
      aEnd.y - 8 * Math.sin(ang - 0.55),
    )
    ctx.lineTo(aEnd.x, aEnd.y)
    ctx.lineTo(
      aEnd.x - 8 * Math.cos(ang + 0.55),
      aEnd.y - 8 * Math.sin(ang + 0.55),
    )
    ctx.stroke()
    ctx.restore()
  }

  function drawCreaseShadow(ctx, line, pad, size, intensity) {
    if (!line || intensity <= 0.01) return
    const mid = toCanvasCoords({x: line.cx, y: line.cy}, pad, size)
    const halfLen = size * 0.75,
      gradW = size * 0.065
    ctx.save()
    const grad = ctx.createLinearGradient(
      mid.x - line.nx * gradW,
      mid.y - line.ny * gradW,
      mid.x + line.nx * gradW,
      mid.y + line.ny * gradW,
    )
    grad.addColorStop(0, 'rgba(54,38,22,0)')
    grad.addColorStop(0.5, `rgba(54,38,22,${(0.22 * intensity).toFixed(3)})`)
    grad.addColorStop(1, 'rgba(54,38,22,0)')
    ctx.strokeStyle = grad
    ctx.lineWidth = gradW * 1.4
    ctx.beginPath()
    ctx.moveTo(mid.x - line.ux * halfLen, mid.y - line.uy * halfLen)
    ctx.lineTo(mid.x + line.ux * halfLen, mid.y + line.uy * halfLen)
    ctx.stroke()
    ctx.restore()
  }

  function drawAimReticle(ctx, pt, pad, size, isValid) {
    const c = toCanvasCoords(pt, pad, size)
    const r = HOLE_RADIUS * size
    ctx.save()
    ctx.beginPath()
    ctx.arc(c.x, c.y, r, 0, Math.PI * 2)
    ctx.fillStyle = isValid ? 'rgba(184,74,50,0.14)' : 'rgba(110,96,80,0.1)'
    ctx.fill()
    ctx.setLineDash([4, 3])
    ctx.lineWidth = 2
    ctx.strokeStyle = isValid ? '#b84a32' : 'rgba(110,96,80,0.45)'
    ctx.stroke()
    ctx.setLineDash([])
    ctx.lineWidth = 1.5
    ctx.beginPath()
    ctx.moveTo(c.x - 5, c.y)
    ctx.lineTo(c.x + 5, c.y)
    ctx.moveTo(c.x, c.y - 5)
    ctx.lineTo(c.x, c.y + 5)
    ctx.stroke()
    ctx.restore()
  }

  function drawEvaluationOverlay(ctx, evalResult, pad, size) {
    if (!evalResult) return
    const r = HOLE_RADIUS * size
    ctx.save()
    for (let i = 0; i < evalResult.extraPlayerHoles.length; i++) {
      const c = toCanvasCoords(evalResult.extraPlayerHoles[i], pad, size)
      ctx.beginPath()
      ctx.arc(c.x, c.y, r + 5, 0, Math.PI * 2)
      ctx.setLineDash([4, 3])
      ctx.lineWidth = 2.4
      ctx.strokeStyle = 'rgba(199,62,44,0.72)'
      ctx.stroke()
    }
    ctx.setLineDash([])
    for (let i = 0; i < evalResult.targetResults.length; i++) {
      const tr = evalResult.targetResults[i]
      const c = toCanvasCoords(tr, pad, size)
      if (!tr.matched) {
        ctx.beginPath()
        ctx.arc(c.x, c.y, r * 0.85, 0, Math.PI * 2)
        ctx.fillStyle = 'rgba(199,62,44,0.13)'
        ctx.fill()
      }
      ctx.beginPath()
      ctx.arc(c.x, c.y, r + 5.5, 0, Math.PI * 2)
      ctx.lineWidth = 3.2
      ctx.strokeStyle = tr.matched ? '#2a7d52' : '#c73e2c'
      ctx.stroke()
      // Shape mark too (tick = matched, cross = missed): readable without telling red from green.
      const m = Math.max(3, r * 0.5)
      ctx.beginPath()
      if (tr.matched) {
        ctx.moveTo(c.x - m, c.y)
        ctx.lineTo(c.x - m * 0.25, c.y + m * 0.7)
        ctx.lineTo(c.x + m, c.y - m * 0.7)
      } else {
        ctx.moveTo(c.x - m * 0.7, c.y - m * 0.7)
        ctx.lineTo(c.x + m * 0.7, c.y + m * 0.7)
        ctx.moveTo(c.x + m * 0.7, c.y - m * 0.7)
        ctx.lineTo(c.x - m * 0.7, c.y + m * 0.7)
      }
      ctx.lineWidth = 2.2
      ctx.lineCap = 'round'
      ctx.stroke()
    }
    ctx.restore()
  }

  function drawStaticTargetCanvas(canvas, holes, evalResult) {
    const ctx = canvas.getContext('2d')
    const w = canvas.width
    ctx.clearRect(0, 0, w, canvas.height)
    const pad = w * 0.1,
      size = w - pad * 2
    const squarePoly = [
      {x: 0, y: 0},
      {x: 1, y: 0},
      {x: 1, y: 1},
      {x: 0, y: 1},
    ]
    const holePolys = (holes || [])
      .map(pt => buildClippedHolePoly(pt, HOLE_RADIUS, 20, squarePoly))
      .filter(p => p.length >= 3)

    drawPaperPiece(ctx, {
      poly: squarePoly,
      holes: holePolys,
      pad,
      size,
      shadowBlur: w * 0.045,
      shadowOffsetY: w * 0.018,
      shadowAlpha: 0.16,
      frontPattern: ctx.createPattern(frontTile, 'repeat'),
      backPattern: ctx.createPattern(backTile, 'repeat'),
    })
    if (evalResult) drawEvaluationOverlay(ctx, evalResult, pad, size)
  }

  /* =========================================================================
   * 6. INTERACTIVE SHEET CONTROLLER
   * ========================================================================= */
  class SheetController {
    constructor(canvas, callbacks) {
      this.canvas = canvas
      this.ctx = canvas.getContext('2d')
      this.frontPattern = this.ctx.createPattern(frontTile, 'repeat')
      this.backPattern = this.ctx.createPattern(backTile, 'repeat')
      this.cb = callbacks
      this.reset()
      this._bindPointerEvents()
    }

    // Box (sheet units) holding the square and every layer of every step: compound folds overhang [0,1].
    _targetView() {
      let x0 = 0,
        y0 = 0,
        x1 = 1,
        y1 = 1
      const lists = [this.layers, ...this.steps.map(s => s.beforeLayers)]
      for (const layers of lists)
        for (const l of layers)
          for (const p of l.poly) {
            x0 = Math.min(x0, p.x)
            y0 = Math.min(y0, p.y)
            x1 = Math.max(x1, p.x)
            y1 = Math.max(y1, p.y)
          }
      const span = Math.max(x1 - x0, y1 - y0, 1)
      return {x0: (x0 + x1 - span) / 2, y0: (y0 + y1 - span) / 2, span}
    }

    // Canvas mapping for a box of width w: {pad: {x, y} offsets, size: px per sheet unit}.
    _viewMap(w) {
      const v = this.view || this._targetView()
      const edge = w * 0.095,
        size = (w - edge * 2) / v.span
      return {pad: {x: edge - v.x0 * size, y: edge - v.y0 * size}, size}
    }

    // Eases the viewport toward the target box; true while still moving.
    _stepView() {
      const t = this._targetView()
      if (!this.view) {
        this.view = t
        return false
      }
      const v = this.view,
        k = 0.2
      const d =
        Math.abs(t.x0 - v.x0) +
        Math.abs(t.y0 - v.y0) +
        Math.abs(t.span - v.span)
      if (d < 0.002) {
        this.view = t
        return false
      }
      this.view = {
        x0: v.x0 + (t.x0 - v.x0) * k,
        y0: v.y0 + (t.y0 - v.y0) * k,
        span: v.span + (t.span - v.span) * k,
      }
      return true
    }

    _getNorm(evt) {
      const rect = this.canvas.getBoundingClientRect()
      const {pad, size} = this._viewMap(rect.width)
      return {
        x: (evt.clientX - rect.left - pad.x) / size,
        y: (evt.clientY - rect.top - pad.y) / size,
      }
    }

    _isOnPaper(pt) {
      return this.layers.some(l => pointInPoly(pt, l.poly))
    }

    _bindPointerEvents() {
      this.canvas.addEventListener('pointerdown', e => {
        if (this.locked || this.anim || e.button !== 0) return
        this.isPointerDown = true
        this.canvas.setPointerCapture(e.pointerId)
        this.aimPt = this._getNorm(e)
        this.render()
      })
      this.canvas.addEventListener('pointermove', e => {
        if (this.locked || this.anim) return
        if (e.pointerType === 'mouse' || this.isPointerDown) {
          this.aimPt = this._getNorm(e)
          this.render()
        }
      })
      this.canvas.addEventListener('pointerup', e => {
        if (!this.isPointerDown) return
        this.isPointerDown = false
        if (this.canvas.hasPointerCapture(e.pointerId))
          this.canvas.releasePointerCapture(e.pointerId)
        if (this.locked || this.anim) return
        const pt = this._getNorm(e)
        this.aimPt = pt
        this.tryPunchAt(pt)
      })
      // A scroll or system gesture steals the pointer: drop the press, never punch.
      this.canvas.addEventListener('pointercancel', () => {
        this.isPointerDown = false
      })
    }

    reset() {
      this.cancelAnimation()
      this.folds = []
      this.layers = createBlankSheet()
      this.steps = []
      this.creases = []
      this.punchedHoles = null
      this.evalResult = null
      this.previewFoldType = this.previewFoldType || 'V'
      // No dashed line on a fresh sheet: it only previews a fold button being chosen.
      this.showPreview = false
      this.aimPt = null
      this.isPointerDown = false
      this.locked = false
      this.chadParticle = null
      this.punchRing = null
      this.render()
    }

    setPreviewFold(foldType, show = true) {
      this.previewFoldType = foldType
      this.showPreview = show
      if (!this.anim && !this.locked) this.render()
    }

    nudgeAim(dx, dy) {
      if (this.locked || this.anim) return
      const base = this.aimPt || getSheetCenterPoint(this.layers)
      const v = this.view || this._targetView(),
        m = v.span * 0.04
      const clamp = (n, lo) => Math.max(lo + m, Math.min(lo + v.span - m, n))
      this.aimPt = {x: clamp(base.x + dx, v.x0), y: clamp(base.y + dy, v.y0)}
      this.render()
    }

    applyFold(foldType) {
      if (this.locked || this.anim || this.folds.length >= MAX_FOLDS)
        return false
      const split = splitLayersForFold(this.layers, foldType)
      const stepRecord = {foldType, beforeLayers: this.layers, ...split}
      this.showPreview = false
      this.anim = {
        kind: 'fold',
        step: stepRecord,
        startTime: performance.now(),
        duration: prefersReducedMotion() ? 1 : 360,
      }

      if (this.cb.onFoldStart) this.cb.onFoldStart()
      this._startLoop(() => {
        this.folds.push(foldType)
        this.steps.push(stepRecord)
        this.creases.push(...split.creaseSegmentsOrig)
        this.layers = split.nextLayers
        this.aimPt = getSheetCenterPoint(this.layers)
        this.anim = null
        this.render()
        if (this.cb.onFoldComplete) this.cb.onFoldComplete(this.folds)
      })
      return true
    }

    undoFold() {
      if (this.locked || this.anim || !this.folds.length) return false
      const lastStep = this.steps[this.steps.length - 1]
      this.anim = {
        kind: 'undo',
        step: lastStep,
        startTime: performance.now(),
        duration: prefersReducedMotion() ? 1 : 280,
      }

      this._startLoop(() => {
        this.folds.pop()
        this.steps.pop()
        this.layers = lastStep.beforeLayers
        this.creases = []
        for (let i = 0; i < this.steps.length; i++)
          this.creases.push(...this.steps[i].creaseSegmentsOrig)
        this.aimPt = this.folds.length ? getSheetCenterPoint(this.layers) : null
        this.anim = null
        this.render()
        if (this.cb.onFoldComplete) this.cb.onFoldComplete(this.folds)
      })
      return true
    }

    tryPunchAt(pt) {
      if (this.locked || this.anim) return false
      if (!this.folds.length) {
        if (this.cb.onNeedsFold) this.cb.onNeedsFold()
        return false
      }
      const targetPt = pt || this.aimPt || getSheetCenterPoint(this.layers)
      if (!this._isOnPaper(targetPt)) {
        if (this.cb.onOffPaperPunch) this.cb.onOffPaperPunch()
        return false
      }
      const {holes} = punchLayers(this.layers, targetPt)
      if (!holes.length) return false

      this.locked = true
      this.showPreview = false
      this.aimPt = null
      this.punchedHoles = holes
      if (this.cb.onPunchStart) this.cb.onPunchStart()

      const reduced = prefersReducedMotion()
      if (!reduced) {
        this.chadParticle = {
          x: targetPt.x,
          y: targetPt.y,
          vx: (targetPt.x < 0.5 ? -1 : 1) * 0.24,
          vy: -0.52,
          vrot: 7.5,
          startTime: performance.now(),
          duration: 620,
        }
        this.punchRing = {
          x: targetPt.x,
          y: targetPt.y,
          startTime: performance.now(),
          duration: 320,
        }
      }

      this.anim = {
        kind: 'unfoldSequence',
        origHoles: holes,
        stepsReversed: [...this.steps].reverse(),
        stepIndex: -1,
        phaseStart: performance.now(),
        punchDuration: reduced ? 1 : 340,
        stepDuration: reduced ? 1 : 380,
      }

      this._startLoop(() => {
        this.layers = createBlankSheet()
        this.anim = null
        this.chadParticle = null
        this.punchRing = null
        if (this.cb.onPunchUnfolded) {
          this.cb.onPunchUnfolded({
            folds: [...this.folds],
            punch: {...targetPt},
            holes,
          })
        }
        this.render()
      })
      return true
    }

    showCompletedState(holes, creases, evalResult) {
      this.cancelAnimation()
      this.layers = createBlankSheet()
      this.punchedHoles = holes
      this.creases = creases || []
      this.evalResult = evalResult || null
      this.locked = true
      this.showPreview = false
      this.aimPt = null
      this.render()
    }

    cancelAnimation() {
      if (this.rafId != null) {
        cancelAnimationFrame(this.rafId)
        this.rafId = null
      }
      this.anim = null
    }

    _startLoop(onDone) {
      if (this.rafId != null) cancelAnimationFrame(this.rafId)
      const tick = now => {
        if (!this.anim) return
        if (this.anim.kind === 'fold' || this.anim.kind === 'undo') {
          this.render(now)
          if (now - this.anim.startTime >= this.anim.duration) {
            this.rafId = null
            onDone()
            return
          }
        } else {
          const a = this.anim
          const elapsed = now - a.phaseStart
          if (a.stepIndex === -1 && elapsed >= a.punchDuration) {
            a.stepIndex = 0
            a.phaseStart += a.punchDuration
          } else if (a.stepIndex >= 0 && elapsed >= a.stepDuration) {
            a.stepIndex++
            a.phaseStart += a.stepDuration
            if (a.stepIndex >= a.stepsReversed.length) {
              this.rafId = null
              onDone()
              return
            }
          }
          this.render(now)
        }
        this.rafId = requestAnimationFrame(tick)
      }
      this.rafId = requestAnimationFrame(tick)
    }

    _ease(t) {
      return t < 0.5 ? 4 * t * t * t : 1 - (-2 * t + 2) ** 3 / 2
    }

    _clippedHolesOnPiece(poly, fromOrig, origHoles) {
      if (!origHoles?.length) return []
      // Hole clipping is the costliest part of a frame; pieces are immutable, so cache per piece.
      if (this._holeCacheKey !== origHoles) {
        this._holeCacheKey = origHoles
        this._holeCache = new WeakMap()
      }
      const cached = this._holeCache.get(poly)
      if (cached) return cached
      const out = []
      for (let i = 0; i < origHoles.length; i++) {
        const local = applyMat(fromOrig, origHoles[i])
        if (
          pointInPoly(local, poly) ||
          minDistPointToPolyEdge(local, poly) < HOLE_RADIUS
        ) {
          const clipped = buildClippedHolePoly(local, HOLE_RADIUS, 18, poly)
          if (clipped.length >= 3) out.push(clipped)
        }
      }
      this._holeCache.set(poly, out)
      return out
    }

    render(now = performance.now()) {
      const ctx = this.ctx,
        w = this.canvas.width
      ctx.clearRect(0, 0, w, this.canvas.height)
      // The dashed fold guide is fixed and not a control: no grab or crosshair
      // until there is folded paper to punch.
      this.canvas.style.cursor =
        this.folds.length && !this.locked ? 'crosshair' : 'default'
      const moving = this._stepView()
      const {pad, size} = this._viewMap(w)
      if (moving && !this.anim && !this._viewRaf) {
        this._viewRaf = requestAnimationFrame(() => {
          this._viewRaf = 0
          if (!this.anim) this.render()
        })
      }

      if (this.anim) this._renderAnim(ctx, pad, size, now)
      else this._renderStatic(ctx, pad, size)

      if (this.punchRing) {
        const t = Math.min(
          1,
          (now - this.punchRing.startTime) / this.punchRing.duration,
        )
        if (t < 1) {
          const c = toCanvasCoords(this.punchRing, pad, size)
          ctx.save()
          ctx.beginPath()
          ctx.arc(
            c.x,
            c.y,
            HOLE_RADIUS * size * (0.9 + t * 0.85),
            0,
            Math.PI * 2,
          )
          ctx.strokeStyle = `rgba(184,74,50,${(1 - t) * 0.85})`
          ctx.lineWidth = 3 * (1 - t * 0.5)
          ctx.stroke()
          ctx.restore()
        }
      }

      if (this.chadParticle) {
        const p = this.chadParticle
        const dt = (now - p.startTime) / 1000
        const life = Math.min(1, (now - p.startTime) / p.duration)
        if (life < 1) {
          const c = toCanvasCoords(
            {x: p.x + p.vx * dt, y: p.y + p.vy * dt + 1.35 * dt * dt},
            pad,
            size,
          )
          const r = HOLE_RADIUS * size * (1 + Math.sin(life * Math.PI) * 0.25)
          ctx.save()
          ctx.globalAlpha = 1 - life ** 2.2
          ctx.translate(c.x, c.y)
          ctx.rotate(p.vrot * dt)
          ctx.scale(1, Math.max(0.28, Math.abs(Math.cos(dt * 9))))
          ctx.shadowColor = 'rgba(42,30,18,0.28)'
          ctx.shadowBlur = 10
          ctx.shadowOffsetY = 8
          ctx.beginPath()
          ctx.arc(0, 0, r, 0, Math.PI * 2)
          ctx.fillStyle = '#faf6ee'
          ctx.fill()
          ctx.lineWidth = 1.2
          ctx.strokeStyle = 'rgba(110,90,66,0.35)'
          ctx.stroke()
          ctx.restore()
        }
      }
    }

    _renderStatic(ctx, pad, size) {
      const total = this.layers.length
      const showHoles = Boolean(this.locked && this.punchedHoles)
      for (let i = 0; i < total; i++) {
        const layer = this.layers[i]
        const holes = showHoles
          ? this._clippedHolesOnPiece(
              layer.poly,
              layer.fromOrig,
              this.punchedHoles,
            )
          : []
        drawPaperPiece(ctx, {
          poly: layer.poly,
          holes,
          flipped: layer.flipped,
          layerDepth: i,
          totalLayers: total,
          pad,
          size,
          shadowBlur: i === 0 ? 18 : 6,
          shadowOffsetY: i === 0 ? 8 : 2,
          shadowAlpha: i === 0 ? 0.18 : 0.08,
          frontPattern: this.frontPattern,
          backPattern: this.backPattern,
        })
      }
      if (this.locked && this.creases.length)
        drawEmbossedCreases(ctx, this.creases, pad, size)
      if (!this.locked && this.steps.length)
        drawCreaseShadow(
          ctx,
          this.steps[this.steps.length - 1].line,
          pad,
          size,
          0.55,
        )
      if (
        this.showPreview &&
        !this.locked &&
        this.folds.length < MAX_FOLDS &&
        this.previewFoldType
      ) {
        drawFoldPreviewLine(
          ctx,
          computeFoldLine(this.layers, this.previewFoldType),
          pad,
          size,
        )
      }
      if (!this.locked && this.folds.length > 0 && this.aimPt) {
        drawAimReticle(ctx, this.aimPt, pad, size, this._isOnPaper(this.aimPt))
      }
      if (this.evalResult)
        drawEvaluationOverlay(ctx, this.evalResult, pad, size)
    }

    _renderAnim(ctx, pad, size, now) {
      const a = this.anim
      if (a.kind === 'fold' || a.kind === 'undo') {
        const eased = this._ease(Math.min(1, (now - a.startTime) / a.duration))
        const angle =
          a.kind === 'fold' ? eased * Math.PI : (1 - eased) * Math.PI
        this._drawFoldTransition(ctx, a.step, angle, null, pad, size)
        return
      }
      if (a.stepIndex === -1) {
        const total = this.layers.length
        for (let i = 0; i < total; i++) {
          const layer = this.layers[i]
          drawPaperPiece(ctx, {
            poly: layer.poly,
            holes: this._clippedHolesOnPiece(
              layer.poly,
              layer.fromOrig,
              a.origHoles,
            ),
            flipped: layer.flipped,
            layerDepth: i,
            totalLayers: total,
            pad,
            size,
            shadowBlur: i === 0 ? 18 : 6,
            shadowOffsetY: i === 0 ? 8 : 2,
            shadowAlpha: i === 0 ? 0.18 : 0.08,
            frontPattern: this.frontPattern,
            backPattern: this.backPattern,
          })
        }
        return
      }
      const step = a.stepsReversed[a.stepIndex]
      const eased = this._ease(
        Math.min(1, (now - a.phaseStart) / a.stepDuration),
      )
      this._drawFoldTransition(
        ctx,
        step,
        (1 - eased) * Math.PI,
        a.origHoles,
        pad,
        size,
      )
    }

    _drawStayPieces(ctx, stayPieces, totalAll, origHoles, pad, size) {
      for (let i = 0; i < stayPieces.length; i++) {
        const sp = stayPieces[i]
        drawPaperPiece(ctx, {
          poly: sp.poly,
          holes: origHoles
            ? this._clippedHolesOnPiece(sp.poly, sp.fromOrig, origHoles)
            : [],
          flipped: sp.flipped,
          layerDepth: i,
          totalLayers: totalAll,
          pad,
          size,
          shadowBlur: i === 0 ? 18 : 5,
          shadowOffsetY: i === 0 ? 8 : 2,
          shadowAlpha: i === 0 ? 0.18 : 0.07,
          frontPattern: this.frontPattern,
          backPattern: this.backPattern,
        })
      }
    }

    _drawFoldTransition(ctx, step, angleRad, origHoles, pad, size) {
      const {line, stayPieces, movePieces} = step
      const totalAll = stayPieces.length + movePieces.length
      const lift = Math.sin(angleRad)

      // Stay pieces do not move during a step: draw them (blurred shadows are costly) once, then blit.
      const stayKey = this._stayCacheKey
      if (
        !stayKey ||
        stayKey.step !== step ||
        stayKey.holes !== origHoles ||
        stayKey.w !== ctx.canvas.width
      ) {
        if (!this._stayCanvas)
          this._stayCanvas = document.createElement('canvas')
        const off = this._stayCanvas
        off.width = ctx.canvas.width
        off.height = ctx.canvas.height
        this._drawStayPieces(
          off.getContext('2d'),
          stayPieces,
          totalAll,
          origHoles,
          pad,
          size,
        )
        this._stayCacheKey = {step, holes: origHoles, w: ctx.canvas.width}
      }
      ctx.drawImage(this._stayCanvas, 0, 0)

      drawCreaseShadow(ctx, line, pad, size, 0.35 + lift * 0.65)

      const pastHalf = angleRad >= Math.PI * 0.5
      const ordered = pastHalf ? [...movePieces].reverse() : movePieces
      const tiltShade = Math.abs(Math.sin(angleRad)) * 0.14

      for (let i = 0; i < ordered.length; i++) {
        const mp = ordered[i]
        const projPoly = mp.prePoly.map(pt =>
          project3DFoldPoint(pt, line, angleRad),
        )
        const projHoles = origHoles
          ? this._clippedHolesOnPiece(
              mp.prePoly,
              mp.preFromOrig,
              origHoles,
            ).map(hp => hp.map(p => project3DFoldPoint(p, line, angleRad)))
          : []
        drawPaperPiece(ctx, {
          poly: projPoly,
          holes: projHoles,
          flipped: pastHalf ? mp.postFlipped : mp.preFlipped,
          layerDepth: stayPieces.length + i,
          totalLayers: totalAll,
          pad,
          size,
          shadeAlpha: tiltShade,
          shadowBlur: 12 + lift * 22,
          shadowOffsetY: 4 + lift * 16,
          shadowAlpha: 0.14 + lift * 0.12,
          frontPattern: this.frontPattern,
          backPattern: this.backPattern,
        })
      }
    }
  }

  /* =========================================================================
   * 7. STATE, UI CONTROLS & MODES
   * ========================================================================= */
  const $ = id => document.getElementById(id)
  const els = {
    dateBadge: $('dateBadge'),
    streakCount: $('streakCount'),
    helpBtn: $('helpBtn'),
    tabs: Array.from(document.querySelectorAll('.tab-btn')),
    panelPlay: $('panelPlay'),
    panelMaker: $('panelMaker'),
    panelCommunity: $('panelCommunity'),
    communityCount: $('communityCount'),
    targetCanvas: $('targetCanvas'),
    targetZoomBtn: $('targetZoomBtn'),
    playPuzzleTitle: $('playPuzzleTitle'),
    backToCommunityBtn: $('backToCommunityBtn'),
    difficultyBadge: $('difficultyBadge'),
    foldCounter: $('foldCounter'),
    triesPips: $('triesPips'),
    viewResultBtn: $('viewResultBtn'),
    paperCanvas: $('paperCanvas'),
    statusLine: $('statusLine'),
    playFoldBtns: Array.from(document.querySelectorAll('[data-fold]')),
    undoFoldBtn: $('undoFoldBtn'),
    resetSheetBtn: $('resetSheetBtn'),
    primaryActionBtn: $('primaryActionBtn'),
    retryOverlayBtn: $('retryOverlayBtn'),
    hintLine: $('hintLine'),
    makerPreviewCanvas: $('makerPreviewCanvas'),
    makerFoldCounter: $('makerFoldCounter'),
    makerHoleCounter: $('makerHoleCounter'),
    makerNameInput: $('makerNameInput'),
    makerSaveBtn: $('makerSaveBtn'),
    makerLoginNote: $('makerLoginNote'),
    soundBtn: $('soundBtn'),
    makerCanvas: $('makerCanvas'),
    makerStatusLine: $('makerStatusLine'),
    makerFoldBtns: Array.from(document.querySelectorAll('[data-maker-fold]')),
    makerUndoBtn: $('makerUndoBtn'),
    makerResetBtn: $('makerResetBtn'),
    makerPunchBtn: $('makerPunchBtn'),
    communityList: $('communityList'),
    communityMakeBtn: $('communityMakeBtn'),
    resultModal: $('resultModal'),
    closeResultBtn: $('closeResultBtn'),
    resultEyebrow: $('resultEyebrow'),
    resultTitle: $('resultTitle'),
    resultCanvas: $('resultCanvas'),
    statTries: $('statTries'),
    statPlayers: $('statPlayers'),
    commentBtn: $('commentBtn'),
    statStreak: $('statStreak'),
    sharePreview: $('sharePreview'),
    solutionReveal: $('solutionReveal'),
    solutionSteps: $('solutionSteps'),
    shareBtn: $('shareBtn'),
    resultMakeBtn: $('resultMakeBtn'),
    resultCommunityBtn: $('resultCommunityBtn'),
    targetModal: $('targetModal'),
    closeTargetModalBtn: $('closeTargetModalBtn'),
    targetZoomCanvas: $('targetZoomCanvas'),
    targetModalCaption: $('targetModalCaption'),
    helpModal: $('helpModal'),
    closeHelpBtn: $('closeHelpBtn'),
    helpGotItBtn: $('helpGotItBtn'),
    toast: $('toast'),
    todayLink: $('todayLink'),
  }

  const state = {
    mode: 'daily',
    dayOffset: 0,
    dailyPuzzle: null,
    currentPuzzle: null,
    attempts: [],
    status: 'playing',
    lastEval: null,
    selectedFoldIndex: 0,
    makerSelectedFoldIndex: 0,
    makerDraft: null,
    communityPuzzles: [],
    communitySolved: {},
    toastTimer: null,
    sharedFor: null,
  }

  function showToast(msg) {
    els.toast.textContent = msg
    els.toast.hidden = false
    clearTimeout(state.toastTimer)
    state.toastTimer = setTimeout(() => {
      els.toast.hidden = true
    }, 2200)
  }

  function setStatus(text, tone = '') {
    els.statusLine.textContent = text
    els.statusLine.className = `status-line${tone ? ` ${tone}` : ''}`
  }

  function setMakerStatus(text, tone = '') {
    els.makerStatusLine.textContent = text
    els.makerStatusLine.className = `status-line${tone ? ` ${tone}` : ''}`
  }

  function refreshMakerSave() {
    const ui = makerSaveUi(cache.username, Boolean(state.makerDraft))
    els.makerSaveBtn.textContent = ui.label
    els.makerSaveBtn.disabled = ui.disabled
  }

  const sound = createSound({
    storage: (() => {
      try {
        return window.localStorage
      } catch {
        return null
      }
    })(),
    makeContext: () => {
      const AC = window.AudioContext || window.webkitAudioContext
      return AC ? new AC() : null
    },
  })
  function renderSoundBtn() {
    const on = sound.isOn()
    els.soundBtn.textContent = on ? '🔊' : '🔇'
    els.soundBtn.setAttribute('aria-pressed', on ? 'true' : 'false')
    els.soundBtn.setAttribute('aria-label', on ? 'Sound on' : 'Sound off')
    els.soundBtn.title = on ? 'Sound on' : 'Sound off'
  }

  const playSheet = new SheetController(els.paperCanvas, {
    onFoldStart: () => sound.play('fold'),
    onPunchStart: () => sound.play('punch'),
    onFoldComplete(folds) {
      updatePlayControls()
      if (folds.length === MAX_FOLDS)
        setStatus(
          '3 folds ready — tap the folded paper or press Space to punch.',
        )
      else if (folds.length > 0)
        setStatus(
          `Folded ${folds.length}/${MAX_FOLDS}. Fold again or tap the paper to punch.`,
        )
      else setStatus(START_HINT)
    },
    onNeedsFold() {
      setStatus('Fold the paper at least once before punching.', 'is-miss')
    },
    onOffPaperPunch() {
      setStatus(
        'Tap directly on the folded paper to place your punch.',
        'is-miss',
      )
    },
    onPunchUnfolded(result) {
      handlePlayAttemptComplete(result)
    },
  })

  const makerSheet = new SheetController(els.makerCanvas, {
    onFoldStart: () => sound.play('fold'),
    onPunchStart: () => sound.play('punch'),
    onFoldComplete(folds) {
      updateMakerControls()
      setMakerStatus(
        folds.length
          ? `Folded ${folds.length}/${MAX_FOLDS}. Add another fold or tap the paper to punch.`
          : 'Fold 1–3 times, then tap the folded paper to punch your pattern.',
      )
    },
    onNeedsFold() {
      setMakerStatus(
        'Add at least 1 fold before punching your puzzle.',
        'is-miss',
      )
    },
    onOffPaperPunch() {
      setMakerStatus('Tap inside the folded paper to punch.', 'is-miss')
    },
    onPunchUnfolded(result) {
      state.makerDraft = result
      drawStaticTargetCanvas(els.makerPreviewCanvas, result.holes, null)
      els.makerHoleCounter.textContent = `${result.holes.length} hole${result.holes.length === 1 ? '' : 's'}`
      refreshMakerSave()
      setMakerStatus(
        cache.username
          ? `Pattern created (${result.holes.length} holes). Name it above and press Save!`
          : `Pattern created (${result.holes.length} holes). ${makerLoginNote(cache.username)}`,
        'is-match',
      )
      updateMakerControls()
      els.makerNameInput.focus()
    },
  })

  async function sendResult(puzzle) {
    // Logged out: the note was shown before play; a 401 per fold helps no one.
    if (!cache.username) return
    const done = state.status === 'won' || state.status === 'lost'
    try {
      const rsp = await api('api/result', {
        puzzleId: puzzle.id,
        dateKey: puzzle.isDaily ? puzzle.dateKey : undefined,
        state: {
          status: done ? state.status : 'playing',
          attempts: state.attempts.map(a => ({
            folds: a.folds,
            punch: a.punch,
            holes: a.holes,
          })),
        },
      })
      cache.streak = rsp.streak
      cache.stats = rsp.stats
      els.streakCount.textContent = String(rsp.streak.count)
      if (puzzle.isDaily)
        cache.daily = {
          status: done ? state.status : 'playing',
          attempts: state.attempts,
        }
      if (!els.resultModal.hidden) renderStats()
    } catch (err) {
      showToast(String(err.message || err))
    }
  }

  let pipsLive = false

  function renderTriesPips() {
    els.triesPips.querySelectorAll('.pip').forEach((pip, idx) => {
      const was =
        pip.classList.contains('is-win') || pip.classList.contains('is-miss')
      pip.className = 'pip'
      if (state.attempts[idx])
        pip.classList.add(state.attempts[idx].won ? 'is-win' : 'is-miss')
      // Pop only the pip this try just filled, not ones restored on load.
      if (state.attempts[idx] && !was && pipsLive) pip.classList.add('is-new')
    })
    pipsLive = true
    els.triesPips.setAttribute(
      'aria-label',
      `${Math.max(0, MAX_TRIES - state.attempts.length)} of ${MAX_TRIES} tries remaining`,
    )
  }

  function selectPlayFold(index, syncFocus = false, show = true) {
    state.selectedFoldIndex =
      ((index % FOLD_ORDER.length) + FOLD_ORDER.length) % FOLD_ORDER.length
    const foldId = FOLD_ORDER[state.selectedFoldIndex]
    els.playFoldBtns.forEach(btn => {
      const active = show && btn.dataset.fold === foldId
      btn.classList.toggle('is-selected', active)
      btn.setAttribute('aria-pressed', active ? 'true' : 'false')
      if (active && syncFocus && !btn.disabled) btn.focus()
    })
    playSheet.setPreviewFold(foldId, show)
  }

  function selectMakerFold(index, syncFocus = false, show = true) {
    state.makerSelectedFoldIndex =
      ((index % FOLD_ORDER.length) + FOLD_ORDER.length) % FOLD_ORDER.length
    const foldId = FOLD_ORDER[state.makerSelectedFoldIndex]
    els.makerFoldBtns.forEach(btn => {
      const active = show && btn.dataset.makerFold === foldId
      btn.classList.toggle('is-selected', active)
      btn.setAttribute('aria-pressed', active ? 'true' : 'false')
      if (active && syncFocus && !btn.disabled) btn.focus()
    })
    makerSheet.setPreviewFold(foldId, show)
  }

  function updatePlayControls() {
    const foldCount = playSheet.folds.length
    els.foldCounter.textContent = `Folds: ${foldCount} / ${MAX_FOLDS}`
    renderTriesPips()

    const finished = state.status === 'won' || state.status === 'lost'
    const c = playControls(
      state.status,
      foldCount,
      state.attempts.length,
      Boolean(state.currentPuzzle?.isDaily),
    )
    els.playFoldBtns.forEach(btn => {
      btn.disabled = c.foldsDisabled
    })
    els.undoFoldBtn.disabled = c.editDisabled
    els.resetSheetBtn.disabled = c.editDisabled
    els.viewResultBtn.classList.toggle('is-hidden', !finished)
    els.primaryActionBtn.disabled = c.primaryDisabled
    els.primaryActionBtn.textContent = c.primary
    els.primaryActionBtn.setAttribute('aria-label', c.primary)
    els.retryOverlayBtn.classList.toggle('is-hidden', !c.retryLabel)
    if (c.retryLabel) els.retryOverlayBtn.textContent = c.retryLabel

    const hint = state.currentPuzzle
      ? hintFor(
          state.currentPuzzle.solutionFolds,
          state.attempts.length,
          state.status,
        )
      : null
    els.hintLine.textContent = hint ?? ''
    els.hintLine.classList.toggle('is-hidden', !hint)
  }

  /** Starts the next try after a miss; shared by every retry entry point. */
  function startNextTry() {
    if (state.status !== 'retry') return false
    state.status = 'playing'
    state.lastEval = null
    playSheet.reset()
    selectPlayFold(0, false, false)
    updatePlayControls()
    setStatus('Fresh sheet! Choose your folds and punch.')
    return true
  }

  function updateMakerControls() {
    const hasDraft = Boolean(state.makerDraft)
    const foldCount = makerSheet.folds.length
    els.makerFoldCounter.textContent = `Folds: ${foldCount} / ${MAX_FOLDS}`
    els.makerFoldBtns.forEach(btn => {
      btn.disabled = hasDraft || foldCount >= MAX_FOLDS
    })
    els.makerUndoBtn.disabled = hasDraft || foldCount === 0
    els.makerResetBtn.disabled = !hasDraft && foldCount === 0
    els.makerPunchBtn.disabled = !hasDraft && foldCount === 0
    els.makerPunchBtn.textContent = hasDraft ? 'New sheet' : 'Punch'
  }

  function handlePlayAttemptComplete({folds, punch, holes}) {
    const puzzle = state.currentPuzzle
    const evalResult = evaluateAttempt(puzzle.targetHoles, holes)
    state.lastEval = evalResult
    playSheet.evalResult = evalResult
    state.attempts.push({
      folds,
      punch,
      holes,
      matchedCount: evalResult.matchedCount,
      totalTarget: evalResult.totalTarget,
      won: evalResult.won,
    })

    if (evalResult.won) {
      state.status = 'won'
      setStatus(
        `Exact match! Solved in ${state.attempts.length} ${state.attempts.length === 1 ? 'try' : 'tries'}.`,
        'is-match',
      )
    } else if (state.attempts.length >= MAX_TRIES) {
      state.status = 'lost'
      setStatus(
        `Matched ${evalResult.matchedCount}/${evalResult.totalTarget} holes — out of tries.`,
        'is-miss',
      )
    } else {
      state.status = 'retry'
      const left = MAX_TRIES - state.attempts.length
      const extraNote =
        evalResult.extraCount > 0 ? ` (${evalResult.extraCount} extra)` : ''
      setStatus(
        `Matched ${evalResult.matchedCount}/${evalResult.totalTarget} holes${extraNote}. ${left} ${left === 1 ? 'try' : 'tries'} left.`,
        'is-miss',
      )
    }
    if (!evalResult.won) shakeStage()
    if (puzzle.isDaily && (state.status === 'won' || state.status === 'lost'))
      setTimeout(() => sound.play('finish'), 350)

    if (!puzzle.isDaily && state.status === 'won') {
      state.communitySolved[puzzle.id] = true
      renderCommunityList()
    }
    // Every fold is reported, so the server can append it and count the tries.
    if (state.status !== 'playing') cache.stats = null
    void sendResult(puzzle)

    updatePlayControls()
    if (state.status === 'won' || state.status === 'lost') {
      setTimeout(
        () => {
          if (state.mode === 'daily') openResultModal()
        },
        prefersReducedMotion() ? 160 : 600,
      )
    }
  }

  function loadPuzzleIntoPlay(puzzle, savedDaily) {
    state.currentPuzzle = puzzle
    state.attempts = []
    state.status = 'playing'
    state.lastEval = null

    els.playPuzzleTitle.textContent = puzzle.isDaily
      ? 'Daily Puzzle'
      : puzzle.name
    els.difficultyBadge.textContent = puzzle.isDaily
      ? puzzle.difficultyLabel
      : `${puzzle.solutionFolds.length} ${puzzle.solutionFolds.length === 1 ? 'fold' : 'folds'}`
    els.backToCommunityBtn.classList.toggle(
      'is-hidden',
      Boolean(puzzle.isDaily),
    )

    drawStaticTargetCanvas(els.targetCanvas, puzzle.targetHoles, null)
    playSheet.reset()
    selectPlayFold(0, false, false)

    if (
      savedDaily &&
      Array.isArray(savedDaily.attempts) &&
      savedDaily.attempts.length > 0
    ) {
      state.attempts = savedDaily.attempts
      const last = state.attempts[state.attempts.length - 1]
      if (savedDaily.status === 'won' || savedDaily.status === 'lost') {
        state.status = savedDaily.status
        const evalRes = evaluateAttempt(puzzle.targetHoles, last.holes)
        state.lastEval = evalRes
        playSheet.showCompletedState(
          last.holes,
          simulateFoldSequence(last.folds).creases,
          evalRes,
        )
        setStatus(
          state.status === 'won'
            ? `Solved today's Crease in ${state.attempts.length} ${state.attempts.length === 1 ? 'try' : 'tries'}!`
            : 'Out of tries for today. Tap Result to view the solution.',
          state.status === 'won' ? 'is-match' : 'is-miss',
        )
      } else {
        const left = MAX_TRIES - state.attempts.length
        setStatus(
          `Welcome back — ${left} ${left === 1 ? 'try' : 'tries'} left today.`,
        )
      }
    } else {
      setStatus(START_HINT)
    }
    updatePlayControls()
  }

  function loadDailyForCurrentOffset() {
    const utcDate = cache.dailyDate
    const puzzle = generateDailyPuzzle(utcDate)
    state.dailyPuzzle = puzzle
    els.dateBadge.textContent = `${puzzle.shortDate} UTC`
    els.streakCount.textContent = String(cache.streak.count)
    loadPuzzleIntoPlay(puzzle, cache.daily)
  }

  /* =========================================================================
   * 8. RESULT CARD, SHARE & MODALS
   * ========================================================================= */
  /** A missed punch nudges the paper sideways, like a wrong key in a word game. */
  function shakeStage() {
    const stage = els.paperCanvas.closest('.desk-stage')
    if (!stage || prefersReducedMotion()) return
    stage.classList.remove('is-shake')
    void stage.offsetWidth
    stage.classList.add('is-shake')
    stage.addEventListener(
      'animationend',
      () => stage.classList.remove('is-shake'),
      {once: true},
    )
  }

  function buildShareText() {
    const puzzle = state.currentPuzzle
    return shareTextFor({
      isDaily: Boolean(puzzle.isDaily),
      shortDate: puzzle.shortDate,
      name: puzzle.name,
      id: puzzle.id,
      author: puzzle.author,
      starter: Boolean(puzzle.starter),
      tries: state.attempts.length,
      won: state.status === 'won',
      maxTries: MAX_TRIES,
      streak: cache.streak.count,
    })
  }

  function openResultModal() {
    const puzzle = state.currentPuzzle
    const won = state.status === 'won'
    els.resultEyebrow.textContent = puzzle.isDaily
      ? `Daily · ${puzzle.shortDate}`
      : 'Community Puzzle'
    els.resultTitle.textContent = won
      ? state.attempts.length === 1
        ? 'First-try perfection!'
        : 'Clean cut!'
      : 'Out of tries'
    els.statTries.textContent = `${state.attempts.length} / ${MAX_TRIES}`
    els.statStreak.textContent = `🔥 ${cache.streak.count}`
    renderStats()
    void refreshStats(puzzle)

    const last = state.attempts[state.attempts.length - 1]
    drawStaticTargetCanvas(
      els.resultCanvas,
      last ? last.holes : [],
      state.lastEval,
    )
    els.sharePreview.textContent = buildShareText()
    // One comment per finished puzzle; a new puzzle gets a fresh button.
    setShareButton(cache.shared || state.sharedFor === puzzle.id)
    els.solutionSteps.textContent = puzzle.solutionFolds
      .map(f => FOLD_META[f].short)
      .join('  →  ')
    els.solutionReveal.classList.toggle('is-hidden', won)
    els.resultModal.hidden = false
    els.shareBtn.focus()
  }

  /** Late visitors: other players may have finished since load; refetch the post's stats. */
  async function refreshStats(puzzle) {
    const p = cache.post
    const same =
      p.kind === 'daily'
        ? puzzle.isDaily && puzzle.dateKey === p.dateKey
        : puzzle.id === p.puzzleId
    if (!same) return
    try {
      const fresh = await api('api/init')
      cache.stats = newerStats(cache.stats, fresh.stats)
      if (!els.resultModal.hidden && state.currentPuzzle === puzzle)
        renderStats()
    } catch {
      // Keep the stats we have.
    }
  }

  function renderStats() {
    const s = cache.stats
    els.statPlayers.textContent = s?.played ? `${s.solved}/${s.played}` : '…'
    els.statStreak.textContent = `🔥 ${cache.streak.count}`
  }

  function setShareButton(shared) {
    els.commentBtn.disabled = shared
    els.commentBtn.textContent = shared ? 'Shared ✓' : 'Post result as comment'
  }

  async function postShareComment() {
    els.commentBtn.disabled = true
    try {
      await api('api/share', {text: buildShareText()})
      state.sharedFor = state.currentPuzzle.id
      cache.shared = true
      setShareButton(true)
      showToast('Posted your result as a comment')
    } catch (err) {
      if (err.status === 409) {
        // Already shared (reload, second device): a calm Shared state, no error.
        cache.shared = true
        setShareButton(true)
        showToast('You already shared your result')
        return
      }
      showToast(String(err.message || err))
      els.commentBtn.disabled = false
    }
  }

  function closeAllModals() {
    els.resultModal.hidden = true
    els.targetModal.hidden = true
    els.helpModal.hidden = true
  }

  async function copyShareText() {
    const text = buildShareText()
    try {
      if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(text)
        showToast('Copied result to clipboard')
        return
      }
    } catch (_err) {
      /* Fallback below for strict webviews */
    }

    const ta = document.createElement('textarea')
    ta.value = text
    ta.setAttribute('readonly', '')
    ta.style.position = 'fixed'
    ta.style.opacity = '0'
    document.body.appendChild(ta)
    ta.select()
    try {
      document.execCommand('copy')
      showToast('Copied result to clipboard')
    } catch (_err) {
      showToast('Select the summary text above to copy')
    } finally {
      document.body.removeChild(ta)
    }
  }

  /* =========================================================================
   * 9. MAKER & COMMUNITY LIST
   * ========================================================================= */
  function resetMakerWorkspace() {
    state.makerDraft = null
    makerSheet.reset()
    selectMakerFold(0, false, false)
    drawStaticTargetCanvas(els.makerPreviewCanvas, [], null)
    els.makerHoleCounter.textContent = '0 holes'
    refreshMakerSave()
    setMakerStatus(
      'Fold 1–3 times, then tap the folded paper to punch your pattern.',
    )
    updateMakerControls()
  }

  function saveMakerPuzzle() {
    if (!state.makerDraft || !cache.username) return
    const name =
      els.makerNameInput.value.trim() ||
      `Untitled Sheet #${state.communityPuzzles.length + 1}`
    els.makerSaveBtn.disabled = true
    setMakerStatus('Posting your puzzle…')
    api('api/maker', {
      name,
      folds: [...state.makerDraft.folds],
      punch: {...state.makerDraft.punch},
    })
      .then(rsp => {
        state.communityPuzzles = [rsp.puzzle, ...state.communityPuzzles]
        els.makerNameInput.value = ''
        renderCommunityList()
        showToast(`Posted "${rsp.puzzle.name}"`)
        resetMakerWorkspace()
        navigateTo(rsp.postUrl)
      })
      .catch(err => {
        refreshMakerSave()
        setMakerStatus(String(err.message || err), 'is-miss')
      })
  }

  function loadCommunityData() {
    state.communityPuzzles = cache.community
    state.communitySolved = Object.fromEntries(
      cache.solved.map(id => [id, true]),
    )
    renderCommunityList()
  }

  function playCommunity(item) {
    switchMode('daily', true)
    loadPuzzleIntoPlay(
      {
        id: item.id,
        isDaily: false,
        name: item.name,
        author: item.author,
        starter: isStarterPuzzle(item),
        solutionFolds: item.folds,
        solutionPunch: item.punch,
        targetHoles: item.targetHoles,
      },
      null,
    )
  }

  function renderCommunityList() {
    els.communityCount.textContent = String(state.communityPuzzles.length)
    els.communityList.innerHTML = ''

    if (!state.communityPuzzles.length) {
      const empty = document.createElement('p')
      empty.className = 'community-empty'
      empty.textContent =
        'No community puzzles yet. Make one and it shows up here.'
      els.communityList.appendChild(empty)
      return
    }

    state.communityPuzzles.forEach(item => {
      const card = document.createElement('button')
      card.type = 'button'
      card.className = 'community-card'
      card.setAttribute('role', 'listitem')
      card.setAttribute(
        'aria-label',
        `Play ${item.name}, ${item.folds.length} folds`,
      )

      if (state.communitySolved[item.id]) {
        const badge = document.createElement('span')
        badge.className = 'solved-badge'
        badge.textContent = '✓'
        badge.title = 'Solved'
        card.appendChild(badge)
      }

      const thumbWrap = document.createElement('div')
      thumbWrap.className = 'community-thumb'
      const thumb = document.createElement('canvas')
      thumb.width = 160
      thumb.height = 160
      drawStaticTargetCanvas(thumb, item.targetHoles, null)
      thumbWrap.appendChild(thumb)

      const titleEl = document.createElement('span')
      titleEl.className = 'community-name'
      titleEl.textContent = item.name

      const metaEl = document.createElement('span')
      metaEl.className = 'community-meta'
      metaEl.textContent = `${item.folds.length} ${item.folds.length === 1 ? 'fold' : 'folds'} · ${item.targetHoles.length} holes`

      const byEl = document.createElement('span')
      byEl.className = 'community-meta community-by'
      byEl.textContent = puzzleByline(item)

      if (isStarterPuzzle(item)) {
        const chip = document.createElement('span')
        chip.className = 'starter-badge'
        chip.textContent = 'Starter'
        card.appendChild(chip)
      }
      card.append(thumbWrap, titleEl, byEl, metaEl)
      card.addEventListener('click', () => playCommunity(item))
      els.communityList.appendChild(card)
    })
  }

  /* =========================================================================
   * 10. EVENT BINDINGS & KEYBOARD CONTROLS
   * ========================================================================= */
  function switchMode(nextMode, keepCommunityPuzzle = false) {
    state.mode = nextMode
    els.tabs.forEach(tab => {
      const active = tab.dataset.mode === nextMode
      tab.classList.toggle('is-active', active)
      tab.setAttribute('aria-selected', active ? 'true' : 'false')
    })
    els.panelPlay.classList.toggle('is-active', nextMode === 'daily')
    els.panelPlay.hidden = nextMode !== 'daily'
    els.panelMaker.classList.toggle('is-active', nextMode === 'maker')
    els.panelMaker.hidden = nextMode !== 'maker'
    els.panelCommunity.classList.toggle('is-active', nextMode === 'community')
    els.panelCommunity.hidden = nextMode !== 'community'

    if (
      nextMode === 'daily' &&
      !keepCommunityPuzzle &&
      !state.currentPuzzle?.isDaily
    ) {
      loadDailyForCurrentOffset()
    }
    if (nextMode === 'maker') makerSheet.render()
  }

  els.tabs.forEach(tab => {
    tab.addEventListener('click', () => switchMode(tab.dataset.mode))
  })

  els.playFoldBtns.forEach((btn, idx) => {
    btn.addEventListener('click', () => {
      // After a miss, picking a fold starts the next try on a fresh sheet.
      startNextTry()
      selectPlayFold(idx)
      playSheet.applyFold(btn.dataset.fold)
    })
    btn.addEventListener('mouseenter', () => {
      if (!btn.disabled) selectPlayFold(idx)
    })
    btn.addEventListener('mouseleave', () =>
      playSheet.setPreviewFold(FOLD_ORDER[idx], false),
    )
  })
  els.undoFoldBtn.addEventListener('click', () => playSheet.undoFold())
  els.resetSheetBtn.addEventListener('click', () => {
    playSheet.reset()
    selectPlayFold(state.selectedFoldIndex, false, false)
    updatePlayControls()
    setStatus('Sheet cleared. Pick a fold below.')
  })
  els.retryOverlayBtn.addEventListener('click', () => startNextTry())
  els.primaryActionBtn.addEventListener('click', () => {
    if (startNextTry()) return
    if (state.status === 'won' || state.status === 'lost') {
      if (state.currentPuzzle.isDaily) openResultModal()
      else loadPuzzleIntoPlay(state.currentPuzzle, null)
      return
    }
    playSheet.tryPunchAt(playSheet.aimPt)
  })
  els.viewResultBtn.addEventListener('click', openResultModal)
  els.backToCommunityBtn.addEventListener('click', () =>
    switchMode('community'),
  )

  els.makerFoldBtns.forEach((btn, idx) => {
    btn.addEventListener('click', () => {
      selectMakerFold(idx)
      makerSheet.applyFold(btn.dataset.makerFold)
    })
    btn.addEventListener('mouseenter', () => {
      if (!btn.disabled) selectMakerFold(idx)
    })
    btn.addEventListener('mouseleave', () =>
      makerSheet.setPreviewFold(FOLD_ORDER[idx], false),
    )
  })
  els.makerUndoBtn.addEventListener('click', () => makerSheet.undoFold())
  els.makerResetBtn.addEventListener('click', resetMakerWorkspace)
  els.makerPunchBtn.addEventListener('click', () => {
    if (state.makerDraft) resetMakerWorkspace()
    else makerSheet.tryPunchAt(makerSheet.aimPt)
  })
  els.makerSaveBtn.addEventListener('click', saveMakerPuzzle)
  els.soundBtn.addEventListener('click', () => {
    sound.toggle()
    renderSoundBtn()
  })
  els.makerNameInput.addEventListener('keydown', e => {
    if (e.key === 'Enter' && !els.makerSaveBtn.disabled) {
      e.preventDefault()
      saveMakerPuzzle()
    }
  })
  els.communityMakeBtn.addEventListener('click', () => switchMode('maker'))

  els.targetZoomBtn.addEventListener('click', () => {
    if (!state.currentPuzzle) return
    drawStaticTargetCanvas(
      els.targetZoomCanvas,
      state.currentPuzzle.targetHoles,
      null,
    )
    els.targetModalCaption.textContent = `${state.currentPuzzle.targetHoles.length} target holes · Match in up to 3 folds and 1 punch.`
    els.targetModal.hidden = false
    els.closeTargetModalBtn.focus()
  })

  els.shareBtn.addEventListener('click', copyShareText)
  els.commentBtn.addEventListener('click', postShareComment)
  els.resultMakeBtn.addEventListener('click', () => {
    closeAllModals()
    switchMode('maker')
  })
  els.resultCommunityBtn.addEventListener('click', () => {
    closeAllModals()
    switchMode('community')
  })
  els.helpBtn.addEventListener('click', () => {
    els.helpModal.hidden = false
    els.helpGotItBtn.focus()
  })
  els.closeResultBtn.addEventListener('click', closeAllModals)
  els.closeTargetModalBtn.addEventListener('click', closeAllModals)
  els.closeHelpBtn.addEventListener('click', closeAllModals)
  els.helpGotItBtn.addEventListener('click', closeAllModals)

  ;[els.resultModal, els.targetModal, els.helpModal].forEach(b => {
    b.addEventListener('click', e => {
      if (e.target === b) closeAllModals()
    })
  })

  document.addEventListener('keydown', e => {
    const tag = document.activeElement ? document.activeElement.tagName : ''
    if (tag === 'INPUT' || tag === 'TEXTAREA') return
    if (e.key === 'Escape') {
      closeAllModals()
      return
    }
    if (
      !els.resultModal.hidden ||
      !els.targetModal.hidden ||
      !els.helpModal.hidden ||
      state.mode === 'community'
    )
      return

    const isMaker = state.mode === 'maker'
    const sheet = isMaker ? makerSheet : playSheet
    const activeIsFoldBtn =
      document.activeElement?.classList.contains('fold-btn')

    if (e.key === 'ArrowRight' || e.key === 'ArrowDown') {
      e.preventDefault()
      if (isMaker)
        selectMakerFold(state.makerSelectedFoldIndex + 1, activeIsFoldBtn)
      else selectPlayFold(state.selectedFoldIndex + 1, activeIsFoldBtn)
      return
    }
    if (e.key === 'ArrowLeft' || e.key === 'ArrowUp') {
      e.preventDefault()
      if (isMaker)
        selectMakerFold(state.makerSelectedFoldIndex - 1, activeIsFoldBtn)
      else selectPlayFold(state.selectedFoldIndex - 1, activeIsFoldBtn)
      return
    }
    if (e.key === 'Enter') {
      if (
        document.activeElement &&
        document.activeElement.tagName === 'BUTTON' &&
        !activeIsFoldBtn
      )
        return
      e.preventDefault()
      if (!isMaker && state.status === 'retry') {
        els.primaryActionBtn.click()
        return
      }
      sheet.applyFold(
        FOLD_ORDER[
          isMaker ? state.makerSelectedFoldIndex : state.selectedFoldIndex
        ],
      )
      return
    }
    if (e.key === ' ' || e.code === 'Space') {
      // A focused non-fold button keeps its native Space press.
      if (
        document.activeElement &&
        document.activeElement.tagName === 'BUTTON' &&
        !activeIsFoldBtn
      )
        return
      e.preventDefault()
      if (!isMaker && state.status === 'retry') {
        els.primaryActionBtn.click()
        return
      }
      sheet.tryPunchAt(sheet.aimPt)
      return
    }
    const step = 0.045
    if (e.key === 'w' || e.key === 'W') {
      e.preventDefault()
      sheet.nudgeAim(0, -step)
    } else if (e.key === 's' || e.key === 'S') {
      e.preventDefault()
      sheet.nudgeAim(0, step)
    } else if (e.key === 'a' || e.key === 'A') {
      e.preventDefault()
      sheet.nudgeAim(-step, 0)
    } else if (e.key === 'd' || e.key === 'D') {
      e.preventDefault()
      sheet.nudgeAim(step, 0)
    } else if (e.key === 'Backspace' || e.key === 'z' || e.key === 'Z') {
      e.preventDefault()
      sheet.undoFold()
    }
  })

  loadCommunityData()
  resetMakerWorkspace()
  const own =
    cache.post.kind === 'maker' &&
    cache.community.find(p => p.id === cache.post.puzzleId)
  if (own) playCommunity(own)
  else loadDailyForCurrentOffset()
  const note = loginNote(cache.username)
  if (note) setStatus(note)
  const mNote = makerLoginNote(cache.username)
  if (mNote) {
    els.makerLoginNote.textContent = mNote
    els.makerLoginNote.hidden = false
  }
  refreshMakerSave()
  renderSoundBtn()
  if (init.todayPostUrl) {
    els.todayLink.href = init.todayPostUrl
    els.todayLink.hidden = false
    els.todayLink.addEventListener('click', e => {
      e.preventDefault()
      navigateTo(init.todayPostUrl)
    })
  }
}

main().catch(err => {
  const el = document.getElementById('statusLine')
  if (el) el.textContent = `Could not load: ${err.message || err}`
  console.error(err)
})
