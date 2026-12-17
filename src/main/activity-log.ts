import { existsSync, readdirSync, readFileSync } from 'fs'
import { appendFile, mkdir, readFile, rename, unlink } from 'fs/promises'
import { homedir } from 'os'
import { basename, join } from 'path'
import type { ActivityBucket, ActivityDay, ActivityReport } from '../shared/types'
import { isWorkPath } from '../shared/work-projects'
import { branchTicket } from '../shared/jira-labels'
import { coverageByDate, readCoverage, type DayCoverage, type DaySpan } from './worklog-coverage'

/**
 * Aggregates the global activity heartbeat log written by
 * ~/.claude/hooks/log-activity.sh into per-ticket, per-day "engaged hours".
 *
 * Each log line is one heartbeat: {ts, event, session, cwd, branch, …}. We
 * reconstruct wall-clock engagement by walking a session's heartbeats in time
 * order and turning the gap between consecutive beats into a slice of engaged
 * time — but a gap longer than IDLE_CAP_SEC counts only up to the cap, so
 * stepping away from a session isn't billed. PostToolUse fires repeatedly
 * mid-turn, so long working turns stay fully counted; the cap only trims genuine
 * idle stretches between beats.
 *
 * Per-bucket hours SUM those slices (two sessions working in parallel is twice
 * the effort), but the workday length must not: it merges the work slices into
 * blocks instead — see workdaySeconds.
 */

const LOG_DIR = join(homedir(), '.claude', 'activity-hours')
/** The single file older hooks appended to; migrated into LOG_DIR by month. */
const LEGACY_LOG = join(homedir(), '.claude', 'activity-hours.jsonl')
const IDLE_CAP_SEC = 5 * 60
/** An acted-on ticket stays the agent's context until it is idle this long. */
const REF_IDLE_SEC = 30 * 60
/** Gaps up to this long inside the workday still count as working (a coffee, a
 *  call, a review in the browser); anything longer splits the day into blocks. */
const BREAK_TOLERANCE_SEC = 30 * 60
/** A settled day only re-opens for a real stretch of later work — a stray beat
 *  after the booked window is not an evening shift worth another worklog. */
const MIN_TAIL_SEC = 10 * 60
// Same shape statusline-command.sh uses: optional "prefix/" then TICKET, then
// optional "-description". Captures the ticket id (e.g. MTX-10302).

export interface RawEvent {
  ts: number
  /** hook event name; absent on lines written before it was logged */
  event?: string
  session: string
  cwd: string
  /** branch of `dir`, or of `cwd` when the beat named no folder */
  branch: string
  /** subagent the beat came from; absent for the main agent */
  agent?: string
  tool?: string
  /** repo (or folder) the tool worked in, when it named one */
  dir?: string
  /** ticket keys the tool call or prompt named */
  refs?: string[]
  /** how long such a reference holds: this turn, or while the agent keeps working */
  kind?: 'turn' | 'act'
  /** the session's tickets in the ai-commander tracker: still on, and left */
  tracked?: string[]
  left?: string[]
}

/** Beats that mark a session opening or closing — not someone working in it. */
const LIFECYCLE = new Set(['SessionStart', 'SessionEnd'])

interface Bucketed {
  key: string
  ticket: string | null
  label: string
  branch: string
  project: string
  /** billable work (a work checkout or a ticket branch) rather than a hobby repo */
  work: boolean
}

function classify(cwd: string, branch: string): Bucketed {
  const b = (branch || '').trim()
  const project = basename(cwd || '') || 'unknown'
  const ticket = branchTicket(b)
  // Ticket work aggregates across repos under one key; non-ticket work is kept
  // distinct per project+branch so personal/main-branch time isn't merged.
  const key = ticket ?? `${project}:${b || '—'}`
  const label = ticket ?? b ?? project
  return {
    key,
    ticket,
    label: label || project,
    branch: b,
    project,
    work: ticket !== null || isWorkPath(cwd)
  }
}

function localDate(tsSec: number): string {
  const d = new Date(tsSec * 1000)
  const y = d.getFullYear()
  const mo = String(d.getMonth() + 1).padStart(2, '0')
  const da = String(d.getDate()).padStart(2, '0')
  return `${y}-${mo}-${da}`
}

function round2(n: number): number {
  return Math.round(n * 100) / 100
}

/** Round up to the next 30 min — the granularity Jira worklogs use here. */
function ceilHalfHour(sec: number): number {
  return Math.ceil(sec / 1800) * 0.5
}

/** One bucket being accumulated: seconds plus every branch name seen for it. */
interface Acc {
  b: Bucketed
  sec: number
  /** the part of `sec` that falls after the day's settled window */
  unsettledSec: number
  branches: Set<string>
}

function toBucket({ b, sec, unsettledSec, branches }: Acc): ActivityBucket {
  return {
    key: b.key,
    ticket: b.ticket,
    label: b.label,
    branches: [...branches].sort(),
    project: b.project,
    work: b.work,
    hours: round2(sec / 3600),
    unsettledHours: round2(unsettledSec / 3600)
  }
}

/** Local YYYY-MM-DD of the oldest day included in a trailing rangeDays window. */
function cutoffDate(rangeDays: number, nowMs: number): string {
  const d = new Date(nowMs)
  d.setHours(0, 0, 0, 0)
  d.setDate(d.getDate() - (Math.max(1, rangeDays) - 1))
  return localDate(Math.floor(d.getTime() / 1000))
}

/** One stretch of engaged time, attributed to the day it started in. */
interface Slice {
  date: string
  b: Bucketed
  start: number
  end: number
}

const projectOf = (key: string): string => key.slice(0, key.lastIndexOf('-'))

/** Tools that run in the session folder when they name none; the rest (web,
 *  MCP, subagents) and the end of a turn belong to where the agent was working. */
const FOLDER_TOOLS = new Set(['Bash', 'Grep', 'Glob'])

interface Ref {
  key: string
  kind: 'turn' | 'act'
  turn: number
  seen: number
}

/**
 * The bucket of each beat of one session, in time order. A ticket comes from,
 * in turn: a ticket the beat itself names, the branch of the folder worked in
 * (unless the tracker says the session left that ticket), and on work paths:
 * the agent's (or the main agent's) last named ticket, the session folder's
 * branch, the session's one tracked ticket.
 */
function attribute(evs: RawEvent[], projects: Set<string>): Bucketed[] {
  let turn = 0
  let tracked: string[] = []
  let left: string[] = []
  let sessionBranch = ''
  const refs = new Map<string, Ref>()
  const places = new Map<string, { dir: string; branch: string; turn: number }>()
  const live = (r: Ref | undefined, ts: number): Ref | null =>
    r && (r.kind === 'turn' ? r.turn === turn : ts - r.seen <= REF_IDLE_SEC) ? r : null

  return evs.map((ev) => {
    const agent = ev.agent ?? ''
    if (ev.event === 'UserPromptSubmit' && !agent) turn++
    if (ev.tracked) {
      tracked = ev.tracked
      left = (ev.left ?? []).filter((k) => !ev.tracked!.includes(k))
    }
    if (!ev.dir) sessionBranch = ev.branch
    const named = (ev.refs ?? []).filter((k) => projects.has(projectOf(k)))
    const own = named.length === 1 ? named[0] : null
    const kind = ev.kind === 'act' ? 'act' : 'turn'
    const prev = refs.get(agent)
    if (own) refs.set(agent, { key: own, kind, turn, seen: ev.ts })
    else if (live(prev, ev.ts)) prev!.seen = ev.ts

    let place = { dir: ev.cwd, branch: ev.branch }
    if (ev.dir) {
      place = { dir: ev.dir, branch: ev.branch }
      places.set(agent, { ...place, turn })
    } else if (ev.event === 'Stop' || (ev.tool && !FOLDER_TOOLS.has(ev.tool))) {
      const last = places.get(agent)
      if (last?.turn === turn) place = last
    }

    const onTicket = (branch: string): string | null => {
      const t = branchTicket(branch)
      return t && !left.includes(t) ? t : null
    }
    const fromBranch = branchTicket(place.branch)
    const ticket =
      own ??
      onTicket(place.branch) ??
      (isWorkPath(place.dir)
        ? (live(refs.get(agent), ev.ts)?.key ??
          (agent ? live(refs.get(''), ev.ts)?.key : null) ??
          onTicket(sessionBranch) ??
          (tracked.length === 1 ? tracked[0] : null))
        : null)
    if (!ticket) return classify(place.dir, place.branch)
    return {
      key: ticket,
      ticket,
      label: ticket,
      branch: fromBranch === ticket ? place.branch : '',
      project: basename(place.dir || '') || 'unknown',
      work: true
    }
  })
}

/** Ticket projects seen in branch names or the tracker; other KEY-1 shapes
 *  (UTF-8, SHA-256) in prompts and tool output are not tickets. */
function knownProjects(events: RawEvent[]): Set<string> {
  const out = new Set<string>()
  for (const ev of events) {
    const t = branchTicket(ev.branch)
    if (t) out.add(projectOf(t))
    for (const k of ev.tracked ?? []) out.add(projectOf(k))
  }
  return out
}

/** Turn raw heartbeats into engaged-time slices, one timeline per session and
 *  agent. A gap counts for the beat that ends it (the work that just finished),
 *  except the gap before a prompt, which is reading what came before. */
function toSlices(events: RawEvent[]): Slice[] {
  const projects = knownProjects(events)
  const bySession = new Map<string, RawEvent[]>()
  for (const ev of events) {
    if (typeof ev.ts !== 'number') continue
    const arr = bySession.get(ev.session || '')
    if (arr) arr.push(ev)
    else bySession.set(ev.session || '', [ev])
  }
  const out: Slice[] = []
  for (const evs of bySession.values()) {
    evs.sort((a, z) => a.ts - z.ts)
    const buckets = attribute(evs, projects)
    const timelines = new Map<string, { ev: RawEvent; b: Bucketed }[]>()
    evs.forEach((ev, i) => {
      const agent = ev.agent ?? ''
      const line = timelines.get(agent)
      if (line) line.push({ ev, b: buckets[i] })
      else timelines.set(agent, [{ ev, b: buckets[i] }])
    })
    for (const line of timelines.values()) {
      for (let i = 1; i < line.length; i++) {
        const prev = line[i - 1]
        const cur = line[i]
        // Time is credited to the stretch leading up to engagement. claude-term
        // resumes every tab at launch and ends it at quit, so an untouched tab
        // leaves Start/End pairs that would otherwise bill up to the cap each.
        if (cur.ev.event && LIFECYCLE.has(cur.ev.event)) continue
        const delta = cur.ev.ts - prev.ev.ts
        if (delta <= 0) continue
        const start = prev.ev.ts
        out.push({
          date: localDate(start),
          b: cur.ev.event === 'UserPromptSubmit' ? prev.b : cur.b,
          start,
          end: start + Math.min(delta, IDLE_CAP_SEC)
        })
      }
    }
  }
  return out
}

interface Block {
  start: number
  end: number
}

/** Merge slices into blocks, bridging gaps up to `tolerance` and dropping
 *  anything that ended before `from`. */
export function mergeBlocks(slices: Block[], tolerance: number, from = 0): Block[] {
  const arr = slices
    .map((s) => ({ start: Math.max(s.start, from), end: s.end }))
    .filter((s) => s.end > s.start)
    .sort((a, z) => a.start - z.start)
  const out: Block[] = []
  for (const s of arr) {
    const last = out[out.length - 1]
    if (last && s.start <= last.end + tolerance) {
      if (s.end > last.end) last.end = s.end
    } else out.push({ ...s })
  }
  return out
}

/** Workday length in seconds: work slices merged across short breaks, counted
 *  once however many sessions ran in parallel. `from` clips a settled window. */
function workdaySeconds(slices: Slice[], from = 0): number {
  return mergeBlocks(
    slices.filter((s) => s.b.work),
    BREAK_TOLERANCE_SEC,
    from
  ).reduce((sum, b) => sum + (b.end - b.start), 0)
}

/** First→last work activity per day (the window a booking settles). */
export function workSpans(events: RawEvent[]): Record<string, DaySpan> {
  const out: Record<string, DaySpan> = {}
  for (const s of toSlices(events)) {
    if (!s.b.work) continue
    const cur = out[s.date]
    if (!cur) out[s.date] = { firstTs: s.start, lastTs: s.end }
    else {
      if (s.start < cur.firstTs) cur.firstTs = s.start
      if (s.end > cur.lastTs) cur.lastTs = s.end
    }
  }
  return out
}

export interface AggregateOptions {
  rangeDays: number
  /** settled windows per date, from the worklog coverage store */
  coverage?: Record<string, DayCoverage>
  nowMs?: number
}

export function aggregateActivity(events: RawEvent[], opts: AggregateOptions): ActivityReport {
  const { rangeDays, coverage = {}, nowMs = Date.now() } = opts
  const slices = toSlices(events)

  // perDay: date -> (bucket key -> accumulated seconds + branches seen)
  const perDay = new Map<string, Map<string, Acc>>()
  const perDaySlices = new Map<string, Slice[]>()
  for (const s of slices) {
    let day = perDay.get(s.date)
    if (!day) {
      day = new Map()
      perDay.set(s.date, day)
      perDaySlices.set(s.date, [])
    }
    perDaySlices.get(s.date)!.push(s)
    const settledTo = coverage[s.date]?.toTs ?? 0
    const sec = s.end - s.start
    const unsettledSec = Math.max(0, s.end - Math.max(s.start, settledTo))
    const cur = day.get(s.b.key)
    if (cur) {
      cur.sec += sec
      cur.unsettledSec += unsettledSec
      if (s.b.branch) cur.branches.add(s.b.branch)
    } else {
      day.set(s.b.key, {
        b: s.b,
        sec,
        unsettledSec,
        branches: new Set(s.b.branch ? [s.b.branch] : [])
      })
    }
  }

  const spans = workSpans(events)
  const cutoff = cutoffDate(rangeDays, nowMs)
  const dates = [...perDay.keys()]
    .filter((d) => d >= cutoff)
    .sort()
    .reverse()

  const days: ActivityDay[] = dates.map((date) => {
    const buckets = [...perDay.get(date)!.values()]
      .map(toBucket)
      .filter((x) => x.hours > 0)
      .sort((a, z) => z.hours - a.hours)
    const totalHours = round2(buckets.reduce((s, x) => s + x.hours, 0))
    const daySlices = perDaySlices.get(date) ?? []
    const settled = coverage[date]
    const span = spans[date]
    const openSec = workdaySeconds(daySlices, settled?.toTs ?? 0)
    return {
      date,
      totalHours,
      buckets,
      firstTs: span?.firstTs ?? 0,
      lastTs: span?.lastTs ?? 0,
      workHours: round2(workdaySeconds(daySlices) / 3600),
      settledFromTs: settled?.fromTs ?? 0,
      settledToTs: settled?.toTs ?? 0,
      settledHours: settled?.hours ?? 0,
      suggestedHours: settled && openSec < MIN_TAIL_SEC ? 0 : ceilHalfHour(openSec)
    }
  })

  // Totals across the whole window, per bucket key.
  const totalsMap = new Map<string, Acc>()
  for (const date of dates) {
    for (const acc of perDay.get(date)!.values()) {
      const cur = totalsMap.get(acc.b.key)
      if (cur) {
        cur.sec += acc.sec
        cur.unsettledSec += acc.unsettledSec
        for (const br of acc.branches) cur.branches.add(br)
      } else {
        totalsMap.set(acc.b.key, { ...acc, branches: new Set(acc.branches) })
      }
    }
  }
  const totals = [...totalsMap.values()]
    .map(toBucket)
    .filter((x) => x.hours > 0)
    .sort((a, z) => z.hours - a.hours)
  const totalHours = round2(totals.reduce((s, x) => s + x.hours, 0))

  return { rangeDays, totalHours, days, totals }
}

/** Log files holding beats from `fromDate` (YYYY-MM-DD) on: the month files,
 *  plus a legacy single file not migrated yet. */
export function logFiles(fromDate?: string, dir = LOG_DIR, legacy = LEGACY_LOG): string[] {
  const out = [legacy, `${legacy}.migrating`].filter((f) => existsSync(f))
  let names: string[] = []
  try {
    names = readdirSync(dir).filter((n) => /^\d{4}-\d{2}\.jsonl$/.test(n))
  } catch {
    /* no beats yet */
  }
  const fromMonth = fromDate?.slice(0, 7) ?? ''
  for (const n of names.sort()) if (n.slice(0, 7) >= fromMonth) out.push(join(dir, n))
  return out
}

const strings = (v: unknown): string[] | undefined =>
  Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : undefined

export function parseBeats(text: string): RawEvent[] {
  const out: RawEvent[] = []
  for (const line of text.split('\n')) {
    if (!line.trim()) continue
    try {
      const ev = JSON.parse(line) as Partial<RawEvent>
      if (typeof ev.ts !== 'number') continue
      out.push({
        ts: ev.ts,
        event: ev.event || undefined,
        session: ev.session || '',
        cwd: ev.cwd || '',
        branch: ev.branch || '',
        agent: ev.agent || undefined,
        tool: ev.tool || undefined,
        dir: ev.dir || undefined,
        refs: strings(ev.refs),
        kind: ev.kind === 'act' || ev.kind === 'turn' ? ev.kind : undefined,
        tracked: strings(ev.tracked),
        left: strings(ev.left)
      })
    } catch {
      /* skip a malformed / partially-written line */
    }
  }
  return out
}

function readEvents(fromDate?: string): RawEvent[] {
  const out: RawEvent[] = []
  for (const file of logFiles(fromDate)) {
    try {
      out.push(...parseBeats(readFileSync(file, 'utf8')))
    } catch {
      /* unreadable file: skip */
    }
  }
  return out
}

/** Move the legacy single log into month files, once. Lines a crash left
 *  behind may be copied twice; equal beats add no time. */
export async function migrateLegacyLog(dir = LOG_DIR, legacy = LEGACY_LOG): Promise<void> {
  const moving = `${legacy}.migrating`
  if (existsSync(legacy) && !existsSync(moving)) await rename(legacy, moving)
  if (!existsSync(moving)) return
  const byMonth = new Map<string, string[]>()
  for (const line of (await readFile(moving, 'utf8')).split('\n')) {
    const ts = /"ts":(\d+)/.exec(line)?.[1]
    if (!ts) continue
    const month = localDate(Number(ts)).slice(0, 7)
    const arr = byMonth.get(month)
    if (arr) arr.push(line)
    else byMonth.set(month, [line])
  }
  await mkdir(dir, { recursive: true })
  for (const [month, lines] of byMonth) {
    await appendFile(join(dir, `${month}.jsonl`), lines.join('\n') + '\n')
  }
  await unlink(moving)
}

export function buildActivityReport(rangeDays: number): ActivityReport {
  return aggregateActivity(readEvents(cutoffDate(rangeDays, Date.now())), {
    rangeDays,
    coverage: coverageByDate(readCoverage())
  })
}

/** First→last work activity of each day, for recording settled windows. */
export function workSpansForDates(dates: string[]): Record<string, DaySpan> {
  const wanted = new Set(dates)
  const all = workSpans(readEvents([...dates].sort()[0]))
  const out: Record<string, DaySpan> = {}
  for (const [date, span] of Object.entries(all)) if (wanted.has(date)) out[date] = span
  return out
}
