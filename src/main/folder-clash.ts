import type { HookEvent, TabId, TabStatus } from '../shared/types'
import { writtenPaths } from './shell-writes'
import { setNote, type WorktreeSet } from './worktree-set'

/** The session already writing in a folder another one wants. */
export interface Holder {
  tabId: TabId
  name: string
  /** the folder of the asking session that the holder writes in */
  folder: string
}

export type ClashChoice = 'goto' | 'worktree' | 'readOnly' | 'later'
/** `start`: a session starting in its own folder; `folder`: an extra folder it uses */
export type ClashKind = 'start' | 'folder'

const trim = (p: string): string => p.replace(/\/+$/, '') || '/'

/**
 * The same work: one folder, or one inside the other. Home and / hold
 * everything, so never; nor a checkout of its own nested inside (a worktree
 * under `.claude/worktrees`, a repo in a repo).
 */
export function overlaps(
  a: string,
  b: string,
  home: string,
  isCheckout: (dir: string) => boolean = () => false
): boolean {
  const x = trim(a)
  const y = trim(b)
  if (x === y) return true
  const [outer, inner] = x.length < y.length ? [x, y] : [y, x]
  if (outer === '/' || outer === trim(home) || !inner.startsWith(`${outer}/`)) return false
  for (let dir = inner; dir.length > outer.length; dir = dir.slice(0, dir.lastIndexOf('/'))) {
    if (isCheckout(dir)) return false
  }
  return true
}

/** Its own folder and what it /add-dir'd; the settings' extra folders count once it writes there. */
export function writingFolders(
  s: Pick<TabStatus, 'cwd' | 'addedDirs'>,
  fromSettings: (cwd: string) => string[]
): string[] {
  const shared = new Set(fromSettings(s.cwd))
  return [s.cwd, ...s.addedDirs.filter((d) => d !== s.cwd && !shared.has(d))]
}

export interface GuardDeps {
  snapshots: () => TabStatus[]
  snapshot: (tabId: TabId) => TabStatus | null
  isReadOnly: (sessionId: string) => boolean
  setReadOnly: (sessionId: string, on: boolean) => void
  name: (tabId: TabId) => string
  fromSettings: (cwd: string) => string[]
  /** a git checkout's root: a nested one is other work */
  isCheckout: (dir: string) => boolean
  /** nothing uncommitted in the checkout */
  isClean: (dir: string) => boolean
  /** the worktree set a folder is in */
  setOf: (dir: string) => WorktreeSet | null
  home: string
  /** asks the developer; `tabId` null while the tab isn't open yet */
  ask: (tabId: TabId | null, holder: Holder, kind: ClashKind) => Promise<ClashChoice>
  goto: (tabId: TabId) => void
  /** end the blocked tab's session, keeping its shell */
  endSession: (tabId: TabId) => void
  /** restart the tab's session in a new worktree of `folder`: a note for the session, null when that failed */
  moveToWorktree: (tabId: TabId, folder: string, sessionId: string) => Promise<string | null>
  /** the tab's clash or read-only state changed */
  changed: (tabId: TabId) => void
}

const READ_ONLY_NOTE =
  'claude-term: this session started read-only, because another session writes in its folder.' +
  ' Read, search and answer, but change no files there; every edit asks the developer.'

const readOnlyThere = (folders: string[]): string =>
  `claude-term: another session writes in ${folders.join(', ')}.` +
  ' Read there, but change no files in it.'

/** Manual: every change waits for the developer's yes. Any other mode makes changing easier. */
const MANUAL = 'default'

/** a checkout a session wrote in is free again after this long without a write, once it's clean */
export const CLAIM_QUIET_MS = 30 * 60_000

const WRITABLE_NOTE =
  'claude-term: this session is no longer read-only: no other session writes in its folder now.'

interface Blocked {
  holder: Holder
  sessionId: string
  kind: ClashKind
}

/**
 * One writing session per folder. A second session that starts in a folder
 * another one writes in is blocked until the developer sends it to that tab,
 * into a new worktree, or makes it read-only; an /add-dir'd folder another one
 * writes in waits until it is used read-only or removed again. Any other
 * checkout is the first session's that writes there, until it ends or leaves it
 * clean and quiet; what writes there from another one asks the developer.
 */
export class FolderGuard {
  /** each tab's own session, as its SessionStart said (the statusline's id comes late) */
  private sessions = new Map<TabId, string>()
  private restored = new Set<TabId>()
  private wantReadOnly = new Set<TabId>()
  private blocked = new Map<TabId, Blocked>()
  private asking = new Set<TabId>()
  private notes = new Map<TabId, string>()
  /** the session a tab was last told about its copies */
  private told = new Map<TabId, string>()
  private seen = new Map<TabId, string[]>()
  /** extra folders a session uses read-only, by session id */
  private readOnlyIn = new Map<string, string[]>()
  /** checkouts outside its own folders that the tab's session wrote in, and when it last did */
  private claims = new Map<TabId, Map<string, number>>()
  /** the permission mode the tab's session last reported */
  private modes = new Map<TabId, string>()

  constructor(private readonly deps: GuardDeps) {}

  /** A tab opened: a restored one keeps its session as it was; `readOnly` was chosen up front. */
  opened(tabId: TabId, opts: { restored?: boolean; readOnly?: boolean; note?: string }): void {
    if (opts.restored) this.restored.add(tabId)
    if (opts.readOnly) this.wantReadOnly.add(tabId)
    if (opts.note) this.notes.set(tabId, opts.note)
  }

  closed(tabId: TabId): void {
    for (const set of [this.restored, this.wantReadOnly, this.asking]) set.delete(tabId)
    for (const map of [
      this.sessions,
      this.blocked,
      this.notes,
      this.told,
      this.seen,
      this.modes,
      this.claims
    ]) {
      map.delete(tabId)
    }
  }

  private overlap(a: string, b: string): boolean {
    return overlaps(a, b, this.deps.home, this.deps.isCheckout)
  }

  /** The other session writing where `folders` are, if any. */
  holderFor(folders: string[], self?: TabId): Holder | null {
    for (const s of this.deps.snapshots()) {
      const id = this.sessions.get(s.tabId) ?? s.sessionId
      if (s.tabId === self || !s.claudeActive || !id) continue
      if (this.deps.isReadOnly(id) || this.blocked.has(s.tabId)) continue
      const shared = this.readOnlyIn.get(id) ?? []
      const claimed = [...(this.claims.get(s.tabId)?.keys() ?? [])]
      for (const theirs of [...writingFolders(s, this.deps.fromSettings), ...claimed]) {
        if (shared.some((f) => this.overlap(f, theirs))) continue
        const mine = folders.find((f) => this.overlap(f, theirs))
        if (mine && !this.lapsed(s.tabId, theirs))
          return { tabId: s.tabId, name: this.deps.name(s.tabId), folder: mine }
      }
    }
    return null
  }

  /** Whether the tab's claim on `folder` is over; its own folders never lapse. */
  private lapsed(tabId: TabId, folder: string): boolean {
    const claims = this.claims.get(tabId)
    const at = claims?.get(folder)
    if (!claims || at === undefined || Date.now() - at < CLAIM_QUIET_MS) return false
    if (this.deps.isClean(folder)) return claims.delete(folder)
    // work left behind there: looked at again after as long
    claims.set(folder, Date.now())
    return false
  }

  /** The checkout `path` is in; null outside one, home itself included. */
  private checkoutOf(path: string): string | null {
    const home = trim(this.deps.home)
    for (let dir = trim(path); dir.includes('/') && dir !== home;) {
      if (this.deps.isCheckout(dir)) return dir
      dir = dir.slice(0, dir.lastIndexOf('/'))
    }
    return null
  }

  clash(tabId: TabId): Holder | null {
    return this.blocked.get(tabId)?.holder ?? null
  }

  readOnly(tabId: TabId): boolean {
    const id = this.sessions.get(tabId)
    return !!id && !!this.deps.snapshot(tabId)?.claudeActive && this.deps.isReadOnly(id)
  }

  /** Every hook: a session starting in a tab is where a clash is noticed. */
  onHook(tabId: TabId, evt: HookEvent): void {
    const own = this.sessions.get(tabId)
    if (typeof evt.permission_mode === 'string' && (!own || evt.session_id === own)) {
      this.modes.set(tabId, evt.permission_mode)
    }
    if (evt.hook_event_name !== 'SessionStart' || typeof evt.session_id !== 'string') return
    const snap = this.deps.snapshot(tabId)
    if (!snap) return
    const prev = this.sessions.get(tabId)
    if (prev) {
      // /clear and /resume swap the tab's session; a background agent's start is not the tab's
      if (prev !== evt.session_id && (evt.source === 'clear' || evt.source === 'resume')) {
        this.sessions.set(tabId, evt.session_id)
        this.claims.delete(tabId)
        if (evt.source === 'clear' && this.deps.isReadOnly(prev)) {
          this.deps.setReadOnly(evt.session_id, true)
        }
        const shared = this.readOnlyIn.get(prev)
        if (shared) this.readOnlyIn.set(evt.session_id, shared)
        this.deps.changed(tabId)
      }
      return
    }
    const cwd = typeof evt.cwd === 'string' && evt.cwd ? evt.cwd : snap.cwd
    this.start(tabId, evt.session_id, writingFolders({ ...snap, cwd }, this.deps.fromSettings), cwd)
  }

  /** The tab's session goes on under another id. */
  sessionMoved(tabId: TabId, from: string, to: string): void {
    if (this.sessions.has(tabId)) this.sessions.set(tabId, to)
    const shared = this.readOnlyIn.get(from)
    if (shared) this.readOnlyIn.set(to, shared)
  }

  /** Every status update. */
  observe(status: TabStatus): void {
    const { tabId } = status
    if (!status.claudeActive) {
      this.sessions.delete(tabId)
      this.modes.delete(tabId)
      this.seen.delete(tabId)
      this.claims.delete(tabId)
      this.blocked.delete(tabId)
      this.deps.changed(tabId)
    } else {
      const id = this.sessions.get(tabId)
      const folders = writingFolders(status, this.deps.fromSettings)
      if (!id) {
        // missed its SessionStart: the statusline's session is the tab's own
        if (status.payload && status.sessionId) {
          this.start(tabId, status.sessionId, folders, status.cwd)
        }
      } else if (!this.blocked.has(tabId)) {
        const before = this.seen.get(tabId) ?? []
        const added = folders.filter((f) => !before.includes(f))
        this.seen.set(tabId, folders)
        if (added.length) this.check(tabId, id, added, 'folder')
      }
    }
    // free again when the holder ended, moved or went read-only, or the folder was dropped
    for (const [id, b] of this.blocked) {
      const s = this.deps.snapshot(id)
      const wanted =
        !!s &&
        writingFolders(s, this.deps.fromSettings).some((f) => this.overlap(f, b.holder.folder))
      if (!wanted || !this.holderFor([b.holder.folder], id)) {
        this.blocked.delete(id)
        if (s) this.seen.set(id, writingFolders(s, this.deps.fromSettings))
        this.deps.changed(id)
      }
    }
  }

  private start(tabId: TabId, sessionId: string, folders: string[], cwd: string): void {
    this.sessions.set(tabId, sessionId)
    this.seen.set(tabId, folders)
    if (this.wantReadOnly.delete(tabId)) this.deps.setReadOnly(sessionId, true)
    else if (this.restored.delete(tabId)) {
      // a restored session comes back as it was
    } else if (this.deps.isReadOnly(sessionId)) {
      // read-only only ever answered a clash: resumed in a free folder, it may write again
      if (!this.holderFor(folders, tabId)) {
        this.deps.setReadOnly(sessionId, false)
        this.notes.set(tabId, WRITABLE_NOTE)
      }
    } else {
      const holder = this.holderFor([cwd], tabId)
      if (holder) this.block(tabId, sessionId, holder, 'start')
      else this.check(tabId, sessionId, folders, 'folder')
    }
    this.deps.changed(tabId)
  }

  private check(tabId: TabId, sessionId: string, folders: string[], kind: ClashKind): void {
    if (this.deps.isReadOnly(sessionId)) return
    const holder = this.holderFor(folders, tabId)
    if (holder) this.block(tabId, sessionId, holder, kind)
  }

  private block(tabId: TabId, sessionId: string, holder: Holder, kind: ClashKind): void {
    this.blocked.set(tabId, { holder, sessionId, kind })
    this.deps.changed(tabId)
    void this.offer(tabId)
  }

  /** Ask what to do with the blocked session; once at a time per tab. */
  async offer(tabId: TabId): Promise<void> {
    const b = this.blocked.get(tabId)
    if (!b || this.asking.has(tabId)) return
    this.asking.add(tabId)
    let choice: ClashChoice
    try {
      choice = await this.deps.ask(tabId, b.holder, b.kind)
    } finally {
      this.asking.delete(tabId)
    }
    if (this.blocked.get(tabId) !== b || choice === 'later') return
    if (choice === 'worktree' && b.kind === 'start') {
      const note = await this.deps.moveToWorktree(tabId, b.holder.folder, b.sessionId)
      if (note === null) return
      this.notes.set(tabId, note)
    } else if (choice === 'goto' && b.kind === 'start') {
      this.deps.goto(b.holder.tabId)
      this.deps.endSession(tabId)
    } else if (choice === 'readOnly' && b.kind === 'start') {
      this.deps.setReadOnly(b.sessionId, true)
    } else if (choice === 'readOnly') {
      const shared = this.readOnlyIn.get(b.sessionId) ?? []
      this.readOnlyIn.set(b.sessionId, [...shared, b.holder.folder])
      this.notes.set(tabId, readOnlyThere([b.holder.folder]))
      // the folder no longer counts as one it writes in, so it can't block others either
      this.seen.set(tabId, [...(this.seen.get(tabId) ?? []), b.holder.folder])
    } else return
    this.blocked.delete(tabId)
    this.deps.changed(tabId)
  }

  /** The guard's part of a hook reply: a block, a forced ask, or notes for the model. */
  hookReply(tabId: TabId, evt: HookEvent): Record<string, unknown> | null {
    const own = this.sessions.get(tabId)
    if (evt.hook_event_name === 'PreToolUse') return this.writeAsk(tabId, own, evt)
    // a background agent started from this tab fires its hooks here too
    if (own && evt.session_id && evt.session_id !== own) return null
    // a compaction may have dropped the note
    if (evt.hook_event_name === 'SessionStart') this.told.delete(tabId)
    if (evt.hook_event_name !== 'UserPromptSubmit') return null
    const mode =
      typeof evt.permission_mode === 'string' ? evt.permission_mode : this.modes.get(tabId)
    if (this.readOnly(tabId) && mode && mode !== MANUAL) {
      return {
        decision: 'block',
        reason:
          'claude-term: this session is read-only, because another session writes in its folder.' +
          ' Only Manual mode is allowed here: switch with ⇧Tab and send again.'
      }
    }
    const b = this.blocked.get(tabId)
    if (b) {
      void this.offer(tabId)
      return {
        decision: 'block',
        reason:
          `claude-term: "${b.holder.name}" already writes in ${b.holder.folder}. ` +
          (b.kind === 'start'
            ? 'Choose in the dialog: go to that tab, a new worktree, or read-only.'
            : 'Choose in the dialog to use it read-only, or remove it with /ct-remove-dir.')
      }
    }
    const typed = evt.source === undefined || evt.source === 'user'
    if (!typed) return null
    const shared = own ? (this.readOnlyIn.get(own) ?? []) : []
    const notes = [
      this.notes.get(tabId),
      this.copiesNote(tabId, evt.session_id ?? ''),
      this.readOnly(tabId) ? READ_ONLY_NOTE : shared.length ? readOnlyThere(shared) : null
    ].filter((n): n is string => !!n)
    this.notes.delete(tabId)
    return notes.length
      ? {
          hookSpecificOutput: {
            hookEventName: 'UserPromptSubmit',
            additionalContext: [...new Set(notes)].join('\n\n')
          }
        }
      : null
  }

  /** Which folders are its own copies, with a session's first prompt. */
  private copiesNote(tabId: TabId, sessionId: string): string | null {
    const cwd = this.deps.snapshot(tabId)?.cwd
    const set = cwd ? this.deps.setOf(cwd) : null
    if (!set || this.told.get(tabId) === sessionId) return null
    this.told.set(tabId, sessionId)
    return setNote(set)
  }

  /**
   * Writing where another session writes waits for the developer, in any mode,
   * and so does every file edit of a read-only session. A checkout no one
   * writes in becomes this session's.
   */
  private writeAsk(
    tabId: TabId,
    own: string | undefined,
    evt: HookEvent
  ): Record<string, unknown> | null {
    const background = !!own && !!evt.session_id && evt.session_id !== own
    const s = this.deps.snapshot(tabId)
    if (!s) return null
    const paths = writtenPaths(evt.tool_name, evt.tool_input, evt.cwd, this.deps.home)
    // its own folders were settled when it started, or when they were added
    const mine = writingFolders(s, this.deps.fromSettings)
    const elsewhere = paths.filter((p) => !mine.some((f) => this.overlap(f, p)))
    const shared = own && !background ? (this.readOnlyIn.get(own) ?? []) : []
    const used = paths.find((p) => shared.some((f) => this.overlap(f, p)))
    const copy = this.deps
      .setOf(s.cwd)
      ?.copies.find((c) => elsewhere.some((p) => this.overlap(c.original, p)))
    const holder = this.holderFor(elsewhere, tabId)
    const where =
      !background && this.readOnly(tabId) && (evt.tool_name !== 'Bash' || paths.length)
        ? 'this session is read-only; another session writes there.'
        : used
          ? `${used} is in a folder this session uses read-only; another session writes there.`
          : copy
            ? `${copy.original} is shared; this session has its own copy in ${copy.path}.`
            : holder
              ? `"${holder.name}" writes in ${this.checkoutOf(holder.folder) ?? holder.folder}.` +
                ' Work in a git worktree of your own instead.'
              : null
    if (!where) {
      this.claim(tabId, elsewhere)
      return null
    }
    return {
      hookSpecificOutput: {
        hookEventName: 'PreToolUse',
        permissionDecision: 'ask',
        permissionDecisionReason: `claude-term: ${where}`
      }
    }
  }

  private claim(tabId: TabId, paths: string[]): void {
    for (const path of paths) {
      const checkout = this.checkoutOf(path)
      // a tool's own folder (~/.ai-commander): every session writes there
      if (!checkout || checkout.startsWith(`${trim(this.deps.home)}/.`)) continue
      const claims = this.claims.get(tabId) ?? new Map<string, number>()
      this.claims.set(tabId, claims.set(checkout, Date.now()))
    }
  }
}

/** One reply from the guard's and the naming's: a block wins, notes add up. */
export function mergeReplies(
  guard: Record<string, unknown> | null,
  naming: () => Record<string, unknown> | null
): Record<string, unknown> | null {
  if (guard?.decision === 'block') return guard
  const named = naming()
  if (!guard) return named
  if (!named) return guard
  const a = (guard.hookSpecificOutput ?? {}) as Record<string, unknown>
  const b = (named.hookSpecificOutput ?? {}) as Record<string, unknown>
  const context = [a.additionalContext, b.additionalContext].filter(Boolean).join('\n\n')
  return {
    ...named,
    hookSpecificOutput: { ...a, ...b, ...(context ? { additionalContext: context } : {}) }
  }
}
