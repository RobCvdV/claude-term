import type { SessionMatch } from 'claude-term-protocol'
import type { SessionTicket } from './session-ticket'

/** What a session is found by: the index's record of it. */
export interface Findable {
  sessionId: string
  name: string | null
  aliases: string[]
  ticket: SessionTicket | null
  branch: string | null
  folders: string[]
  lastActive: number
}

const WEIGHTS = { name: 5, key: 5, alias: 3, title: 3, branch: 2, folder: 2, path: 1 }

const words = (text: string): string[] =>
  text
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter(Boolean)
const base = (path: string): string => path.split('/').filter(Boolean).pop() ?? path

function fields(r: Findable): [string, number][] {
  return [
    ...(r.name ? [[r.name, WEIGHTS.name] as [string, number]] : []),
    ...(r.ticket ? [[r.ticket.key, WEIGHTS.key] as [string, number]] : []),
    ...(r.ticket?.title ? [[r.ticket.title, WEIGHTS.title] as [string, number]] : []),
    ...r.aliases.map((a) => [a, WEIGHTS.alias] as [string, number]),
    ...(r.branch ? [[r.branch, WEIGHTS.branch] as [string, number]] : []),
    ...r.folders.map((f) => [base(f), WEIGHTS.folder] as [string, number]),
    ...r.folders.map((f) => [f, WEIGHTS.path] as [string, number])
  ]
}

/** How well one query word fits a field: a whole word best, then a word's start, then anywhere. */
function fit(token: string, field: string): number {
  const lower = field.toLowerCase()
  if (lower === token) return 4
  const ws = words(field)
  if (ws.includes(token)) return 3
  if (ws.some((w) => w.startsWith(token))) return 2
  return lower.includes(token) ? 1 : 0
}

/** 0 when a query word fits nothing: every word has to be found somewhere. */
export function sessionScore(r: Findable, query: string): number {
  const tokens = query.toLowerCase().split(/\s+/).filter(Boolean)
  const all = fields(r)
  let score = 0
  for (const t of tokens) {
    const best = Math.max(0, ...all.map(([text, w]) => fit(t, text) * w))
    if (!best) return 0
    score += best
  }
  return score
}

/** Sessions, open or ended, best match first; an empty query gives the most recent. */
export function searchSessions(
  records: Findable[],
  query: string,
  liveTab: (sessionId: string) => string | null,
  limit = 20
): SessionMatch[] {
  const q = query.trim()
  const scored = records
    .filter((r) => r.name || r.folders.length)
    .map((r) => ({ r, score: q ? sessionScore(r, q) : 1 }))
    .filter((s) => s.score > 0)
  scored.sort((a, b) => b.score - a.score || b.r.lastActive - a.r.lastActive)
  return scored.slice(0, limit).map(({ r }) => ({
    sessionId: r.sessionId,
    name: r.name ?? base(r.folders[0] ?? ''),
    aliases: r.aliases,
    ticket: r.ticket,
    branch: r.branch,
    folders: r.folders,
    lastActive: r.lastActive,
    tabId: liveTab(r.sessionId)
  }))
}
