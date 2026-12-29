import type { HookEvent, TabId, TabStatus } from '../shared/types'
import { ticketOf, workBranch, type SessionTicket } from '../shared/session-ticket'
import { blankRecord, withName, type SessionIndex, type SessionRecord } from './session-index'

/** The tool the term-bridge mod gives the session for naming itself. */
export const NAME_TOOL = 'mcp__term-bridge__SetSessionName'

/** Why the session is asked to name itself at its next prompt. */
type Ask = 'first' | 'ticket' | 'branch'

interface TabNaming {
  sessionId: string | null
  /** a name waiting to reach Claude Code at the next hook reply */
  wanted: string | null
  ask: Ask | null
  /** `session_name` from the statusline: the custom name, else the AI title */
  live: string | null
}

const MAX_NAME = 60

/** A name as given, tidied: one line, no wrapping quotes, not too long. */
export function cleanName(raw: string): string | null {
  const name = raw
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/^["'“”‘’]+|["'“”‘’]+$/g, '')
    .trim()
  return name ? name.slice(0, MAX_NAME).trim() : null
}

/** Claude Code adds " (2)" when a live session already has the name. */
export const withoutSuffix = (name: string): string => name.replace(/ \(\d+\)$/, '')

/** A name the old launcher gave: a branch, or a trunk's name. */
export function looksLikeBranchName(name: string): boolean {
  const n = withoutSuffix(name)
  return /^(main|master|develop)$/.test(n) || /^[\w.-]+\/\S+$/.test(n)
}

/** The note claude-term adds to a prompt, so the session names its work. */
export function namingNote(
  ask: Ask | null,
  rec: Pick<SessionRecord, 'name' | 'manual'>,
  ticket: SessionTicket | null,
  branch: string | null
): string | null {
  const work = [
    ticket ? `ticket ${ticket.key}${ticket.title ? ` "${ticket.title}"` : ''}` : null,
    branch ? `branch ${branch}` : null
  ]
    .filter(Boolean)
    .join(', ')
  const how =
    `call ${NAME_TOOL} with 2 or 3 plain English words that say what the work is` +
    ' (no ticket key, branch or folder in it)'
  if (ask) {
    const why =
      ask === 'ticket' ? 'It moved on to new work' : ask === 'branch' ? 'Its branch changed' : null
    return [
      `claude-term: name this session.${why ? ` ${why}.` : ''}`,
      `Before you start on the prompt, ${how}.`,
      work ? `It works on ${work}.` : null
    ]
      .filter(Boolean)
      .join(' ')
  }
  if (rec.manual || !rec.name) return null
  return (
    `claude-term: this session is named "${withoutSuffix(rec.name)}". ` +
    `Only if this prompt starts clearly different work, ${how}.`
  )
}

export interface NamingDeps {
  index: SessionIndex
  now?: () => number
  /** the tab's shown name changed */
  changed: (tabId: TabId) => void
}

/**
 * One name per session, held by Claude Code. claude-term asks the session to
 * name its work, hands names to Claude Code through its hook replies, and
 * notices a name set anywhere else (`/rename`, claude.ai) as the developer's.
 */
export class SessionNaming {
  private tabs = new Map<TabId, TabNaming>()
  private readonly now: () => number

  constructor(private readonly deps: NamingDeps) {
    this.now = deps.now ?? Date.now
  }

  private tab(tabId: TabId): TabNaming {
    let t = this.tabs.get(tabId)
    if (!t) {
      t = { sessionId: null, wanted: null, ask: null, live: null }
      this.tabs.set(tabId, t)
    }
    return t
  }

  private record(sessionId: string): SessionRecord {
    return this.deps.index.get(sessionId) ?? blankRecord(sessionId, this.now())
  }

  removeTab(tabId: TabId): void {
    this.tabs.delete(tabId)
  }

  /** The name to show for the tab's session; null while it has none. */
  display(tabId: TabId): string | null {
    const t = this.tabs.get(tabId)
    if (!t?.sessionId) return null
    const rec = this.deps.index.get(t.sessionId)
    const name = t.wanted ?? rec?.name ?? t.live ?? rec?.title
    return name ? withoutSuffix(name) : null
  }

  /** The tab's session as the index knows it. */
  recordOf(tabId: TabId): SessionRecord | null {
    const id = this.tabs.get(tabId)?.sessionId
    return id ? this.deps.index.get(id) : null
  }

  /** Every status update: follow the session id, its name, branch, ticket and folders. */
  observe(status: TabStatus): void {
    const t = this.tab(status.tabId)
    const before = this.display(status.tabId)
    if (!status.claudeActive || !status.sessionId) {
      if (!status.claudeActive)
        Object.assign(t, { sessionId: null, wanted: null, ask: null, live: null })
      if (before !== this.display(status.tabId)) this.deps.changed(status.tabId)
      return
    }
    if (t.sessionId !== status.sessionId) {
      // a /clear hands its name over in the SessionStart reply; anything else starts afresh
      t.sessionId = status.sessionId
      t.live = null
      t.wanted ??= this.deps.index.get(status.sessionId)?.wanted ?? null
    }
    let rec = this.record(status.sessionId)
    const live = status.payload?.session_name ? withoutSuffix(status.payload.session_name) : null
    if (live !== t.live) {
      t.live = live
      if (live && t.wanted && live === withoutSuffix(t.wanted)) {
        rec = { ...withName(rec, live), lastSet: live, wanted: undefined }
        t.wanted = null
      } else if (live && rec.name && live !== withoutSuffix(rec.name) && live !== rec.lastSet) {
        // with a custom name known, the statusline only shows another custom one: set elsewhere
        rec = { ...withName(rec, live), manual: true }
      }
    }
    rec = this.followWork(t, rec, status)
    const now = this.now()
    // a status update comes every few seconds; the index needs minutes
    this.deps.index.put({
      ...rec,
      lastActive: now - rec.lastActive > 60_000 ? now : rec.lastActive
    })
    if (before !== this.display(status.tabId)) this.deps.changed(status.tabId)
  }

  private followWork(t: TabNaming, rec: SessionRecord, status: TabStatus): SessionRecord {
    const ticket = ticketOf(status.git)
    const branch = workBranch(status.git)
    const folders = [status.cwd, ...status.addedDirs.filter((d) => d !== status.cwd)]
    const out = { ...rec, folders }
    if (!status.git) return out
    const seen = rec.branch !== null || rec.ticket !== null
    if (ticket && ticket.key !== rec.ticket?.key) {
      if (seen || rec.name) {
        t.ask = 'ticket'
        out.manual = false
      }
    } else if (seen && branch && branch !== rec.branch && !rec.manual) {
      t.ask = t.ask ?? 'branch'
    }
    out.ticket = ticket
      ? { key: ticket.key, title: ticket.title ?? rec.ticket?.title ?? null }
      : null
    out.branch = branch
    return out
  }

  /**
   * claude-term's answer to a SessionStart or UserPromptSubmit hook: the name to
   * hand Claude Code, and the note asking the session to name its work.
   */
  hookReply(status: TabStatus | null, evt: HookEvent): Record<string, unknown> | null {
    const event = evt.hook_event_name
    const sessionId = typeof evt.session_id === 'string' ? evt.session_id : null
    if (!status || !sessionId || (event !== 'SessionStart' && event !== 'UserPromptSubmit')) {
      return null
    }
    const t = this.tab(status.tabId)
    if (event === 'SessionStart') return this.onStart(status, t, sessionId, evt.source)
    // a background agent started from this tab fires its hooks here too
    if (status.sessionId && status.sessionId !== sessionId) return null
    t.sessionId = sessionId
    let rec = this.record(sessionId)
    const custom = typeof evt.session_title === 'string' ? cleanName(evt.session_title) : null
    if (custom && custom !== rec.name && custom !== rec.lastSet && custom !== t.wanted) {
      const legacy = !rec.lastSet && !rec.name && looksLikeBranchName(custom)
      rec = { ...withName(rec, custom), manual: legacy ? false : true }
      if (legacy) t.ask = 'first'
    }
    if (!custom && !t.wanted && !rec.name) t.ask = t.ask ?? 'first'
    const out: Record<string, unknown> = { hookEventName: 'UserPromptSubmit' }
    if (t.wanted) {
      out.sessionTitle = t.wanted
      rec = { ...withName(rec, t.wanted), lastSet: t.wanted, wanted: undefined }
      t.wanted = null
    }
    // a task notification, wakeup or peer message is no new work: keep the ask for a real prompt
    const typed = evt.source === undefined || evt.source === 'user'
    const note = typed ? namingNote(t.ask, rec, rec.ticket, rec.branch) : null
    if (note) out.additionalContext = note
    if (typed) t.ask = null
    this.deps.index.put({ ...rec, lastActive: this.now() })
    return Object.keys(out).length > 1 ? { hookSpecificOutput: out } : null
  }

  private onStart(
    status: TabStatus,
    t: TabNaming,
    sessionId: string,
    source: unknown
  ): Record<string, unknown> | null {
    // /clear starts a new session in the same tab: the work, and so the name, carry on
    if (source !== 'clear' || !t.sessionId || t.sessionId === sessionId) return null
    const name = this.display(status.tabId)
    const prev = this.deps.index.get(t.sessionId)
    t.sessionId = sessionId
    t.live = null
    t.wanted = null
    if (!name) {
      if (prev?.moved) this.deps.index.put({ ...this.record(sessionId), moved: true })
      return null
    }
    this.deps.index.put({
      ...blankRecord(sessionId, this.now()),
      name,
      lastSet: name,
      manual: prev?.manual ?? false,
      moved: prev?.moved,
      ticket: prev?.ticket ?? null,
      branch: prev?.branch ?? null,
      folders: prev?.folders ?? []
    })
    return { hookSpecificOutput: { hookEventName: 'SessionStart', sessionTitle: name } }
  }

  /** The session named itself (the mod's tool). Returns what the model reads. */
  fromSession(tabId: TabId, sessionId: string | null, raw: string): string {
    const t = this.tab(tabId)
    const name = cleanName(raw)
    if (!name) return 'No name given.'
    const id = sessionId ?? t.sessionId
    if (!id || (t.sessionId && id !== t.sessionId))
      return "Not this tab's session: name not changed."
    const rec = this.record(id)
    if (rec.manual) {
      return `Kept "${rec.name ?? name}": the developer chose this name.`
    }
    this.want(tabId, t, id, name)
    return `Named "${name}".`
  }

  /** The tab's session goes on as `to`: same work, same name. */
  sessionMoved(tabId: TabId, from: string, to: string): void {
    const t = this.tab(tabId)
    this.deps.index.carryOver(from, to, this.now())
    if (t.live) this.deps.index.put({ ...this.record(to), title: t.live })
    t.sessionId = to
    t.live = null
  }

  /** The developer renamed the tab's session (tab bar, phone, Claudia). */
  rename(tabId: TabId, raw: string): boolean {
    const t = this.tab(tabId)
    const name = cleanName(raw)
    if (!name || !t.sessionId) return false
    const rec = this.record(t.sessionId)
    this.deps.index.put({ ...rec, manual: true })
    this.want(tabId, t, t.sessionId, name)
    return true
  }

  private want(tabId: TabId, t: TabNaming, sessionId: string, name: string): void {
    const before = this.display(tabId)
    t.wanted = name
    this.deps.index.put({ ...this.record(sessionId), wanted: name })
    t.ask = null
    if (before !== this.display(tabId)) this.deps.changed(tabId)
  }
}
