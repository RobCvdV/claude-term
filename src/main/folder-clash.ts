import type { HookEvent, TabId, TabStatus } from '../shared/types'

/** The session already writing in a folder another one wants. */
export interface Holder {
  tabId: TabId
  name: string
  folder: string
}

export type ClashChoice = 'goto' | 'worktree' | 'readOnly' | 'later'

const trim = (p: string): string => p.replace(/\/+$/, '') || '/'

/** The same work: one folder, or one inside the other. Home and / hold everything, so never. */
export function overlaps(a: string, b: string, home: string): boolean {
  const x = trim(a)
  const y = trim(b)
  if (x === y) return true
  const [outer, inner] = x.length < y.length ? [x, y] : [y, x]
  if (outer === '/' || outer === trim(home)) return false
  return inner.startsWith(`${outer}/`)
}

/** Its own folder and what it /add-dir'd; the settings' extra folders are shared by design. */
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
  home: string
  /** asks the developer; `tabId` null while the tab isn't open yet */
  ask: (tabId: TabId | null, holder: Holder, canWorktree: boolean) => Promise<ClashChoice>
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
  ' Read, search and answer, but change no files there.'

const WRITABLE_NOTE =
  'claude-term: this session is no longer read-only: no other session writes in its folder now.'

/**
 * One writing session per folder. A second session that starts in a folder
 * another one writes in (its own folder or an /add-dir'd one) is blocked until
 * the developer sends it to that tab, into a new worktree, or makes it
 * read-only. Read-only is a promise the session is told about, not enforced.
 */
export class FolderGuard {
  private started = new Set<TabId>()
  private restored = new Set<TabId>()
  private wantReadOnly = new Set<TabId>()
  private blocked = new Map<TabId, { holder: Holder; sessionId: string; own: boolean }>()
  private asking = new Set<TabId>()
  private notes = new Map<TabId, string>()
  private seen = new Map<TabId, string[]>()

  constructor(private readonly deps: GuardDeps) {}

  /** A tab opened: a restored one keeps its session as it was; `readOnly` was chosen up front. */
  opened(tabId: TabId, opts: { restored?: boolean; readOnly?: boolean; note?: string }): void {
    if (opts.restored) this.restored.add(tabId)
    if (opts.readOnly) this.wantReadOnly.add(tabId)
    if (opts.note) this.notes.set(tabId, opts.note)
  }

  closed(tabId: TabId): void {
    for (const set of [this.started, this.restored, this.wantReadOnly, this.asking]) {
      set.delete(tabId)
    }
    this.blocked.delete(tabId)
    this.notes.delete(tabId)
    this.seen.delete(tabId)
  }

  /** The other session writing where `folders` are, if any. */
  holderFor(folders: string[], self?: TabId): Holder | null {
    for (const s of this.deps.snapshots()) {
      if (s.tabId === self || !s.claudeActive || !s.sessionId) continue
      if (this.deps.isReadOnly(s.sessionId) || this.blocked.has(s.tabId)) continue
      for (const theirs of writingFolders(s, this.deps.fromSettings)) {
        const mine = folders.find((f) => overlaps(f, theirs, this.deps.home))
        if (mine) return { tabId: s.tabId, name: this.deps.name(s.tabId), folder: mine }
      }
    }
    return null
  }

  clash(tabId: TabId): Holder | null {
    return this.blocked.get(tabId)?.holder ?? null
  }

  readOnly(tabId: TabId): boolean {
    const snap = this.deps.snapshot(tabId)
    return !!snap?.claudeActive && !!snap.sessionId && this.deps.isReadOnly(snap.sessionId)
  }

  /** Every hook: a session starting in a tab is where a clash is noticed. */
  onHook(tabId: TabId, evt: HookEvent): void {
    if (evt.hook_event_name !== 'SessionStart' || typeof evt.session_id !== 'string') return
    const snap = this.deps.snapshot(tabId)
    if (!snap) return
    // /clear starts a new session in the same tab: it stays what the old one was
    const prev = snap.sessionId
    if (this.started.has(tabId) && evt.source === 'clear' && prev && prev !== evt.session_id) {
      if (this.deps.isReadOnly(prev)) this.deps.setReadOnly(evt.session_id, true)
      return
    }
    const cwd = typeof evt.cwd === 'string' && evt.cwd ? evt.cwd : snap.cwd
    this.start(tabId, evt.session_id, writingFolders({ ...snap, cwd }, this.deps.fromSettings), cwd)
  }

  /** Every status update. */
  observe(status: TabStatus): void {
    const { tabId } = status
    if (!status.claudeActive) {
      this.started.delete(tabId)
      this.seen.delete(tabId)
      this.blocked.delete(tabId)
      this.deps.changed(tabId)
    } else if (status.sessionId) {
      const folders = writingFolders(status, this.deps.fromSettings)
      if (!this.started.has(tabId)) {
        // missed its SessionStart: the statusline's session is the tab's own
        if (status.payload) this.start(tabId, status.sessionId, folders, status.cwd)
      } else if (!this.blocked.has(tabId)) {
        const before = this.seen.get(tabId) ?? []
        const added = folders.filter((f) => !before.includes(f))
        this.seen.set(tabId, folders)
        if (added.length) this.check(tabId, status.sessionId, added, false)
      }
    }
    // a holder that ended, moved or went read-only lets its blocked sessions go
    for (const [id, b] of this.blocked) {
      const s = this.deps.snapshot(id)
      const still = s ? this.holderFor([b.holder.folder], id) : null
      if (!still) {
        this.blocked.delete(id)
        this.deps.changed(id)
      }
    }
  }

  private start(tabId: TabId, sessionId: string, folders: string[], cwd: string): void {
    if (this.started.has(tabId)) return
    this.started.add(tabId)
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
    } else this.check(tabId, sessionId, folders, true, cwd)
    this.deps.changed(tabId)
  }

  private check(
    tabId: TabId,
    sessionId: string,
    folders: string[],
    starting: boolean,
    cwd?: string
  ): void {
    if (this.deps.isReadOnly(sessionId)) return
    const holder = this.holderFor(folders, tabId)
    if (!holder) return
    // a worktree only replaces the session's own folder, not an /add-dir'd one
    const own = starting && !!cwd && overlaps(holder.folder, cwd, this.deps.home)
    this.blocked.set(tabId, { holder, sessionId, own })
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
      choice = await this.deps.ask(tabId, b.holder, b.own)
    } finally {
      this.asking.delete(tabId)
    }
    if (this.blocked.get(tabId) !== b) return
    if (choice === 'later') return
    if (choice === 'worktree') {
      const note = await this.deps.moveToWorktree(tabId, b.holder.folder, b.sessionId)
      if (note === null) return
      this.notes.set(tabId, note)
    } else if (choice === 'goto') {
      this.deps.goto(b.holder.tabId)
      this.deps.endSession(tabId)
    } else {
      this.deps.setReadOnly(b.sessionId, true)
    }
    this.blocked.delete(tabId)
    this.deps.changed(tabId)
  }

  /** The guard's part of a UserPromptSubmit reply: a block, or notes for the model. */
  hookReply(tabId: TabId, evt: HookEvent): Record<string, unknown> | null {
    if (evt.hook_event_name !== 'UserPromptSubmit') return null
    const snap = this.deps.snapshot(tabId)
    // a background agent started from this tab fires its hooks here too
    if (snap?.sessionId && evt.session_id && evt.session_id !== snap.sessionId) return null
    const b = this.blocked.get(tabId)
    if (b) {
      void this.offer(tabId)
      return {
        decision: 'block',
        reason:
          `claude-term: "${b.holder.name}" already writes in ${b.holder.folder}. ` +
          'Choose in the dialog: go to that tab, a new worktree, or read-only.'
      }
    }
    const typed = evt.source === undefined || evt.source === 'user'
    if (!typed) return null
    const notes = [this.notes.get(tabId), this.readOnly(tabId) ? READ_ONLY_NOTE : null].filter(
      (n): n is string => !!n
    )
    this.notes.delete(tabId)
    return notes.length
      ? {
          hookSpecificOutput: {
            hookEventName: 'UserPromptSubmit',
            additionalContext: notes.join('\n\n')
          }
        }
      : null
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
