import { readFileSync, renameSync, writeFileSync } from 'fs'
import type { SessionTicket } from '../shared/session-ticket'
import type { SavedWork } from './running-work'

/** What claude-term remembers of a session, open or ended, by session id. */
export interface SessionRecord {
  sessionId: string
  /** the name Claude Code holds for it, as far as we know */
  name: string | null
  /** earlier names, newest first */
  aliases: string[]
  /** the developer chose the name: only new work replaces it */
  manual: boolean
  /** the last name claude-term gave Claude; a different one was set elsewhere */
  lastSet: string | null
  /** chosen, but Claude Code gets it only with the next prompt */
  wanted?: string
  ticket: SessionTicket | null
  branch: string | null
  /** every folder it worked in, its own first */
  folders: string[]
  lastActive: number
  /** started read-only, so it may share a folder with a writing session */
  readOnly?: boolean
  /** claude-term moved it to the background for an update, so it is still its tab's own */
  moved?: boolean
  /** a moved session's title from Claude Code itself, which it reports only when it works */
  title?: string
  /** what it had running in the background at the last quit */
  running?: SavedWork
}

const MAX_RECORDS = 3000
const MAX_ALIASES = 8
const SAVE_DELAY_MS = 1000

export function blankRecord(sessionId: string, now: number): SessionRecord {
  return {
    sessionId,
    name: null,
    aliases: [],
    manual: false,
    lastSet: null,
    ticket: null,
    branch: null,
    folders: [],
    lastActive: now
  }
}

/** `name` becomes the record's name; the one it replaces goes to the aliases. */
export function withName(rec: SessionRecord, name: string): SessionRecord {
  if (rec.name === name) return rec
  const aliases = rec.name ? [rec.name, ...rec.aliases.filter((a) => a !== rec.name)] : rec.aliases
  return {
    ...rec,
    name,
    aliases: aliases.filter((a) => a !== name).slice(0, MAX_ALIASES)
  }
}

/** Session records kept in one JSON file, written a moment after a change. */
export class SessionIndex {
  private loaded: Map<string, SessionRecord> | null = null
  private timer: NodeJS.Timeout | null = null

  /** `file` null keeps the index in memory only. */
  constructor(private readonly file: (() => string) | null) {}

  private get records(): Map<string, SessionRecord> {
    if (this.loaded) return this.loaded
    this.loaded = new Map()
    if (!this.file) return this.loaded
    try {
      const list = JSON.parse(readFileSync(this.file(), 'utf8')) as SessionRecord[]
      for (const r of Array.isArray(list) ? list : []) {
        if (r && typeof r.sessionId === 'string') this.loaded.set(r.sessionId, r)
      }
    } catch {
      /* first run, or unreadable: start empty */
    }
    return this.loaded
  }

  get(sessionId: string): SessionRecord | null {
    return this.records.get(sessionId) ?? null
  }

  all(): SessionRecord[] {
    return [...this.records.values()]
  }

  put(rec: SessionRecord): void {
    const old = this.records.get(rec.sessionId)
    if (old && JSON.stringify(old) === JSON.stringify(rec)) return
    this.records.set(rec.sessionId, rec)
    this.scheduleSave()
  }

  /** A /clear gave a session a new id: its process is still the moved one. */
  keepMoved(from: string, to: string, now: number): void {
    if (!this.records.get(from)?.moved) return
    this.put({ ...(this.records.get(to) ?? blankRecord(to, now)), moved: true })
  }

  saveRunning(sessionId: string, saved: SavedWork, now: number): void {
    const rec = this.records.get(sessionId) ?? blankRecord(sessionId, now)
    this.put({ ...rec, running: saved.work.length > 0 ? saved : undefined })
  }

  /** The session goes on under a new id (moved to the background). */
  carryOver(from: string, to: string, now: number): void {
    const old = this.records.get(from) ?? blankRecord(from, now)
    this.records.delete(from)
    this.put({ ...old, sessionId: to, lastActive: now, moved: true })
  }

  flush(): void {
    if (this.timer) clearTimeout(this.timer)
    this.timer = null
    if (!this.file || !this.loaded) return
    const path = this.file()
    const list = this.all()
      .sort((a, b) => b.lastActive - a.lastActive)
      .slice(0, MAX_RECORDS)
    try {
      writeFileSync(`${path}.tmp`, JSON.stringify(list))
      renameSync(`${path}.tmp`, path)
    } catch {
      /* best effort: names live on in Claude Code itself */
    }
  }

  private scheduleSave(): void {
    if (!this.file || this.timer) return
    this.timer = setTimeout(() => this.flush(), SAVE_DELAY_MS)
  }
}
