import {navigateTo, requestExpandedMode} from '@devvit/web/client'
import type {InitRsp, Pt} from '../shared/api.ts'
import {
  formatShortDate,
  generateDailyPuzzle,
  HOLE_RADIUS,
} from '../shared/crease.ts'
import {loginNote} from '../shared/guard.ts'
import {dateFromKey, splashState} from '../shared/logic.ts'

const startBtn = document.getElementById('start-btn') as HTMLButtonElement
const badge = document.getElementById('dateBadge') as HTMLElement
const sub = document.getElementById('splashSub') as HTMLElement
const meta = document.getElementById('splashMeta') as HTMLElement
const todayLink = document.getElementById('todayLink') as HTMLAnchorElement
const specimen = document.getElementById('specimen') as HTMLCanvasElement
startBtn.addEventListener('click', ev => requestExpandedMode(ev, 'game'))

/** Palette token from style.css :root; never a literal colour here. */
function token(name: string): string {
  return getComputedStyle(document.documentElement)
    .getPropertyValue(name)
    .trim()
}

/** Draw the target pattern as real punched holes on a small paper sheet. */
function drawSpecimen(holes: Pt[] | null): void {
  const css = specimen.getBoundingClientRect().width || 120
  const dpr = Math.min(3, window.devicePixelRatio || 1)
  specimen.width = specimen.height = Math.round(css * dpr)
  const ctx = specimen.getContext('2d')
  if (!ctx) return
  ctx.scale(dpr, dpr)
  const pad = css * 0.08
  const side = css - pad * 2
  ctx.fillStyle = token('--mat-bg')
  ctx.fillRect(0, 0, css, css)
  ctx.save()
  ctx.shadowColor = token('--crease')
  ctx.shadowBlur = 6
  ctx.shadowOffsetY = 2
  ctx.fillStyle = token('--paper-front')
  ctx.fillRect(pad, pad, side, side)
  ctx.restore()
  ctx.strokeStyle = token('--crease')
  ctx.setLineDash([3, 4])
  ctx.beginPath()
  ctx.moveTo(pad + side / 2, pad)
  ctx.lineTo(pad + side / 2, pad + side)
  ctx.moveTo(pad, pad + side / 2)
  ctx.lineTo(pad + side, pad + side / 2)
  ctx.stroke()
  ctx.setLineDash([])
  if (!holes) return
  for (const h of holes) {
    const x = pad + h.x * side
    const y = pad + h.y * side
    const r = Math.max(3, HOLE_RADIUS * side)
    ctx.fillStyle = token('--mat-bg')
    ctx.beginPath()
    ctx.arc(x, y, r, 0, Math.PI * 2)
    ctx.fill()
    ctx.strokeStyle = token('--ink-faint')
    ctx.lineWidth = 1
    ctx.stroke()
  }
}

function solveLine(stats: InitRsp['stats']): string {
  if (!stats || stats.played === 0) return 'Be the first to solve it'
  const pct = Math.round((stats.solved / stats.played) * 100)
  return `${stats.solved}\u00a0of\u00a0${stats.played}\u00a0solved ·\u00a0${pct}%`
}

async function main(): Promise<void> {
  drawSpecimen(null)
  // The first /api/init after a cold start can fail; retry before giving up.
  let init: InitRsp | null = null
  for (let i = 0; !init; i++) {
    try {
      const rsp = await fetch('/api/init')
      if (!rsp.ok) throw new Error(`HTTP ${rsp.status}`)
      init = (await rsp.json()) as InitRsp
    } catch (e) {
      if (i >= 2) throw e
      await new Promise(r => setTimeout(r, 1500 * (i + 1)))
    }
  }
  let holes: Pt[] | null = null
  let progress: string | null = null
  if (init.post.kind === 'daily') {
    const date = dateFromKey(init.post.dateKey)
    const p = generateDailyPuzzle(date)
    holes = p.targetHoles
    badge.textContent = `${formatShortDate(date)} · ${p.difficultyLabel}`
    const st = splashState(init.daily)
    startBtn.textContent = st.button
    progress = st.line
  } else {
    const id = init.post.puzzleId
    const p = init.community.find(c => c.id === id)
    badge.textContent = 'Community puzzle'
    if (p) {
      holes = p.targetHoles
      sub.textContent = `“${p.name}”${p.author ? ` by u/${p.author}` : ''}`
    }
  }
  drawSpecimen(holes)
  // Your own progress comes first: after a reload the card says where you are.
  meta.textContent = progress
    ? `${progress}\n${solveLine(init.stats)}`
    : solveLine(init.stats)
  meta.style.whiteSpace = 'pre-line'
  // Streak gets its own line so a narrow card never starts a line with a stray dot.
  if (init.streak.count > 0)
    meta.textContent += `\nstreak\u00a0${init.streak.count}`
  // Logged out: say it before play, not as an error after the last fold.
  const note = loginNote(init.username)
  if (note) meta.textContent += `\n${note}`
  // An older daily post links to today's, so yesterday's thread is never a dead end.
  const url = init.todayPostUrl
  if (url) {
    todayLink.href = url
    todayLink.hidden = false
    todayLink.addEventListener('click', ev => {
      ev.preventDefault()
      navigateTo(url)
    })
  }
}
main().catch(() => {})
