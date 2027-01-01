import { ticketOf } from '../../shared/session-ticket'
import { sessionStage } from '../../shared/session-stage'
import { folderTitle } from '../../shared/status-folders'
import type {
  AskKind,
  AssistantInfo,
  AwakeSchedule,
  AwakeState,
  BoardDigestItem,
  BoardItem,
  ClientFrame,
  CompanionSession,
  ProjectInfo,
  SessionMatch
} from 'claude-term-protocol'
import type { TabId, TabStatus } from '../../shared/types'
import type { Presence } from '../presence'
import { addAllowRule } from './allow-rule'
import type { ConversationFeed } from './conversation-feed'
import type { Notifier } from './notifier'
import type { PushSender, PushTarget } from './push-sender'
import { promptWithImages } from './prompt-images'
import type { ParkedPrompts } from './parked-prompts'
import { tabCanTakeInput, type PromptQueue } from './prompt-queue'
import type { CompanionServer } from './server'

/** How often a followed conversation is checked for new turns. A poll is a stat
 *  plus a tail read of whatever bytes were appended, so this is cheap. */
export const FEED_POLL_MS = 1_000

/** Project a tab's status into what a phone needs to render a list row. */
export function toSession(
  status: TabStatus,
  pendingPromptIds: string[],
  title?: string,
  aliases: string[] = [],
  readOnly = false
): CompanionSession {
  const stage = sessionStage(status)
  return {
    tabId: status.tabId,
    sessionId: status.sessionId,
    folder: folderTitle(status.payload?.workspace?.current_dir ?? status.cwd),
    cwd: status.cwd,
    activity: status.activity,
    busySince: status.busySince,
    claudeActive: status.claudeActive,
    branch: status.git?.branch ?? null,
    model: status.payload?.model?.display_name ?? null,
    pendingPromptIds,
    doing: status.activity === 'busy' ? (status.doing ?? null) : null,
    running: status.running ?? [],
    ...(title ? { title } : {}),
    ticket: ticketOf(status.git),
    folders: [status.cwd, ...status.addedDirs.filter((d) => d !== status.cwd)],
    aliases,
    ...(readOnly ? { readOnly } : {}),
    stage: stage.stage,
    stageWhy: stage.why
  }
}

/** The board, the local projects, and starting sessions, for assistant devices. */
export interface AssistantHooks {
  board: () => Promise<BoardItem[]>
  projects: () => Promise<ProjectInfo[]>
  /** one of `folder`, `itemId`, `sessionId` (focus its tab, or resume it when it
   *  ended) or `reuseTabId` (start over in a done session's tab) */
  open: (req: {
    folder?: string
    itemId?: string
    sessionId?: string
    reuseTabId?: string
    prompt?: string
  }) => Promise<OpenResult>
}

/** The keep-awake hold, for every device to show and set. */
export interface AwakeHooks {
  state: () => AwakeState
  /** null lets the Mac sleep now */
  set: (until: number | null) => void
  setSchedule: (schedule: AwakeSchedule) => void
}

export type OpenResult =
  { ok: true; folder: string | null; worktree?: boolean } | { ok: false; error: string }

export interface CompanionHubDeps {
  server: CompanionServer
  parked: ParkedPrompts
  feed: ConversationFeed
  queue: PromptQueue
  notifier: Notifier
  push: PushSender
  /** Every paired device that has given us a push token — connected or not. */
  pushTargets: () => PushTarget[]
  /** How many devices are paired, connected or not. */
  pairedCount: () => number
  snapshots: () => TabStatus[]
  snapshot: (tabId: TabId) => TabStatus | null
  /** Add a permission rule to the project's Claude Code settings. */
  addRule?: (cwd: string, rule: string) => boolean
  /** The tab's visible terminal rows, or null if the renderer did not answer. */
  screen: (tabId: TabId) => Promise<string[] | null>
  /** The session's name, as every app shows it. */
  tabTitle?: (tabId: TabId) => string | null
  /** Names the tab's session had before, newest first. */
  aliasesOf?: (tabId: TabId) => string[]
  /** the tab's session started read-only */
  readOnlyOf?: (tabId: TabId) => boolean
  /** Rename the tab's live session; false when it has none. */
  rename?: (tabId: TabId, name: string) => boolean
  /** Sessions, open or ended, matching what a device searched for. */
  findSessions?: (query: string) => SessionMatch[]
  /** Bring the tab's window forward and switch to the tab. */
  focusTab?: (tabId: TabId) => void
  /** Close the tab; whoever asked has confirmed it. */
  closeTab?: (tabId: TabId) => void
  /** Until when the Mac is kept awake; devices are told only when this is given. */
  awake?: AwakeHooks
}

/**
 * Joins the transport to the app: which sessions exist, which prompts are held,
 * and what a device is allowed to do about either.
 *
 * A prompt is held for as long as any device is paired, connected or not: the
 * session's own dialog is always on screen too, and a phone that reconnects
 * later is handed everything still waiting.
 */
export class CompanionHub {
  private pollTimer: NodeJS.Timeout | null = null
  /** Set once the Work board exists: what in it needs the user, for `board` asks. */
  boardDigest: (() => Promise<BoardDigestItem[]>) | null = null
  /** Set once the Work board exists: what assistant devices may look at and start. */
  assistant: AssistantHooks | null = null
  /** Assistant apps (Claudia) connected now, by device, and where phones reach them. */
  private assistants = new Map<string, AssistantInfo>()
  /** Where you are on this Mac, for assistant devices. */
  private presence: Presence = { tabId: null, typing: false }
  /** Starts still under way, by what they ask: a repeat waits for the same start. */
  private opening = new Map<string, Promise<OpenResult>>()
  /** Called when the assistants change, e.g. for the menu. */
  onAssistants: (assistants: AssistantInfo[]) => void = () => {}

  constructor(private readonly deps: CompanionHubDeps) {}

  start(): void {
    const { server, parked } = this.deps

    parked.canPark = () => this.deps.pairedCount() > 0
    parked.onParked = (prompt) => server.broadcast({ type: 'prompt', prompt })
    parked.onResolved = (prompt, outcome) =>
      server.broadcast({
        type: 'promptResolved',
        promptId: prompt.id,
        tabId: prompt.tabId,
        outcome
      })

    // A phone that was away gets everything still waiting for it.
    server.onReady = (deviceId) => {
      for (const prompt of parked.pending()) server.sendTo(deviceId, { type: 'prompt', prompt })
      // also tells an assistant this host knows the `assistant` frame
      server.sendTo(deviceId, { type: 'assistants', assistants: this.assistantList() })
      // also tells a device this host knows `setAwake`
      if (this.deps.awake)
        server.sendTo(deviceId, { type: 'awake', awake: this.deps.awake.state() })
    }
    server.onGone = (deviceId) => {
      this.deps.feed.unsubscribe(deviceId)
      this.stopPollingIfIdle()
      if (this.assistants.delete(deviceId)) this.assistantsChanged()
    }
    server.onFrame = (deviceId, frame) => this.handle(deviceId, frame)

    const { queue } = this.deps
    queue.onQueued = (tabId, position) =>
      server.broadcast({ type: 'submitQueued', tabId, position })
    queue.onDelivered = (tabId) => server.broadcast({ type: 'submitDelivered', tabId })
  }

  stop(): void {
    if (this.pollTimer) clearInterval(this.pollTimer)
    this.pollTimer = null
  }

  /** Only run the timer while someone is actually following a conversation. */
  private startPolling(): void {
    if (this.pollTimer) return
    this.pollTimer = setInterval(() => this.pushDeltas(), FEED_POLL_MS)
    // never hold the process open on account of a feed
    this.pollTimer.unref?.()
  }

  private stopPollingIfIdle(): void {
    if (this.deps.feed.active() > 0 || !this.pollTimer) return
    clearInterval(this.pollTimer)
    this.pollTimer = null
  }

  /** Exposed for tests; the timer calls this. */
  pushDeltas(): void {
    for (const delta of this.deps.feed.poll()) {
      this.deps.server.sendTo(
        delta.deviceId,
        delta.reset
          ? {
              type: 'conversation',
              tabId: delta.tabId,
              turns: delta.turns,
              cursor: delta.cursor,
              before: delta.before
            }
          : {
              type: 'conversationDelta',
              tabId: delta.tabId,
              turns: delta.turns,
              cursor: delta.cursor
            }
      )
    }
  }

  /** A tab changed — push just that session rather than the whole list. */
  publishStatus(status: TabStatus): void {
    // A dialog that just closed is the moment anything held becomes deliverable.
    if (tabCanTakeInput(status.activity)) this.deps.queue.flush(status.tabId)
    this.maybeNotify(status)
    this.deps.server.broadcast({
      type: 'session',
      session: this.session(status)
    })
  }

  sessionList(): CompanionSession[] {
    return this.deps.snapshots().map((status) => this.session(status))
  }

  /** Ask the connected assistant devices (Claudia) to look into something.
   *  Returns how many devices it reached. */
  ask(ask: AskKind, tabId: TabId): number {
    const heard = this.deps.server.authenticatedCount()
    if (ask !== 'board') {
      this.deps.server.broadcast({ type: 'ask', ask, tabId })
      return heard
    }
    // the board may need a sweep first; the command answers at once regardless
    const digest = this.boardDigest?.() ?? Promise.resolve([])
    void digest
      .catch(() => [])
      .then((board) => this.deps.server.broadcast({ type: 'ask', ask, tabId, board }))
    return heard
  }

  /** A tab was renamed, opened or closed: the titles devices show may be stale. */
  publishSessions(): void {
    this.deps.server.broadcast({ type: 'sessions', sessions: this.sessionList() })
  }

  private session(status: TabStatus): CompanionSession {
    const title = this.deps.tabTitle?.(status.tabId) ?? undefined
    const aliases = this.deps.aliasesOf?.(status.tabId) ?? []
    const readOnly = this.deps.readOnlyOf?.(status.tabId) ?? false
    return toSession(status, this.promptIds(status.tabId), title, aliases, readOnly)
  }

  /**
   * Tell phones that are not already watching this tab.
   *
   * Targets come from the paired-device registry, NOT from the live sockets: a
   * socket only exists while the app is running, and a phone whose app is shut
   * is exactly who a push is for. Drawing them from the connections meant the
   * only device ever notified was one with the app open but looking elsewhere.
   * A device with the session itself on screen is skipped — it already knows.
   */
  private maybeNotify(status: TabStatus): void {
    const notice = this.deps.notifier.consider(status)
    if (!notice) return
    const watching = this.deps.server.attentiveDevices(status.tabId)
    // A device with no token has notifications turned off; nothing to do.
    const targets = this.deps.pushTargets().filter((t) => !watching.has(t.deviceId))
    if (targets.length === 0) return
    void this.deps.push.send(targets, notice)
  }

  /** Persist the rule a prompt suggested, and say what happened. */
  private remember(deviceId: string, promptId: string): void {
    const prompt = this.deps.parked.pending().find((p) => p.id === promptId)
    if (!prompt?.suggestedRule) return
    const cwd = this.deps.snapshot(prompt.tabId)?.cwd
    if (!cwd) return
    const added = (this.deps.addRule ?? addAllowRule)(cwd, prompt.suggestedRule)
    this.deps.server.sendTo(deviceId, {
      type: 'ruleAdded',
      tabId: prompt.tabId,
      rule: prompt.suggestedRule,
      added
    })
  }

  /** You moved to another tab or app, or started or stopped typing: assistants hear it, phones don't need it. */
  setPresence(presence: Presence): void {
    this.presence = presence
    for (const deviceId of this.assistants.keys())
      this.deps.server.sendTo(deviceId, { type: 'presence', ...presence })
  }

  /** Have the assistants keep quiet until told otherwise, or talk again; how many heard it. */
  quiet(quiet: boolean): number {
    for (const deviceId of this.assistants.keys())
      this.deps.server.sendTo(deviceId, { type: 'quiet', quiet })
    return this.assistants.size
  }

  /** The hold or its daily times changed: every device's clock shows it. */
  awakeChanged(): void {
    if (this.deps.awake)
      this.deps.server.broadcast({ type: 'awake', awake: this.deps.awake.state() })
  }

  assistantList(): AssistantInfo[] {
    return [...this.assistants.values()]
  }

  private assistantsChanged(): void {
    const assistants = this.assistantList()
    this.deps.server.broadcast({ type: 'assistants', assistants })
    this.onAssistants(assistants)
  }

  private promptIds(tabId: TabId): string[] {
    return this.deps.parked.forTab(tabId).map((p) => p.id)
  }

  private handle(deviceId: string, frame: ClientFrame): void {
    const { server, parked } = this.deps
    switch (frame.type) {
      case 'sessions':
        server.sendTo(deviceId, { type: 'sessions', sessions: this.sessionList() })
        return

      case 'decide': {
        // "allow and stop asking" writes the rule first: if the write fails the
        // device still gets its approval, just without the rule.
        if (frame.decision.kind === 'allow' && frame.decision.remember) {
          this.remember(deviceId, frame.promptId)
        }
        if (parked.decide(frame.promptId, frame.decision)) return
        // Either it was already answered — commonly in the terminal, a moment
        // before this arrived — or this hook cannot carry that kind of answer.
        const known = parked.pending().some((p) => p.id === frame.promptId)
        server.sendTo(deviceId, {
          type: 'error',
          code: known ? 'undeliverable' : 'no-such-prompt',
          message: known
            ? 'that prompt cannot carry this kind of answer'
            : 'that prompt is no longer waiting'
        })
        return
      }

      case 'subscribe': {
        const status = this.deps.snapshot(frame.tabId)
        if (!status) {
          server.sendTo(deviceId, {
            type: 'error',
            code: 'no-such-session',
            message: 'no such tab'
          })
          return
        }
        const win = this.deps.feed.subscribe(deviceId, frame.tabId)
        this.startPolling()
        if (win) {
          server.sendTo(deviceId, {
            type: 'conversation',
            tabId: frame.tabId,
            turns: win.turns,
            cursor: win.cursor,
            before: win.before
          })
        } else {
          // Following it anyway — the transcript appears once the session speaks.
          server.sendTo(deviceId, {
            type: 'error',
            code: 'no-transcript',
            message: 'nothing written yet; following it'
          })
        }
        return
      }

      case 'unsubscribe':
        this.deps.feed.unsubscribe(deviceId)
        this.stopPollingIfIdle()
        return

      case 'screen': {
        const status = this.deps.snapshot(frame.tabId)
        if (!status) {
          server.sendTo(deviceId, {
            type: 'error',
            code: 'no-such-session',
            message: 'no such tab'
          })
          return
        }
        void this.deps.screen(frame.tabId).then((rows) => {
          if (!rows) {
            // The window is closed or busy; a snapshot only exists in the UI.
            server.sendTo(deviceId, {
              type: 'error',
              code: 'no-screen',
              message: 'the app did not answer with a screen'
            })
            return
          }
          server.sendTo(deviceId, {
            type: 'screen',
            tabId: frame.tabId,
            rows,
            at: Date.now()
          })
        })
        return
      }

      case 'submit': {
        const live = this.deps.snapshot(frame.tabId)?.claudeActive
        const images = frame.images ?? []
        let text = frame.text
        if (live && images.length) {
          try {
            text = promptWithImages(text, images)
          } catch (err) {
            console.error('[companion] could not save a picture:', err)
            server.sendTo(deviceId, {
              type: 'error',
              code: 'undeliverable',
              message: 'the Mac could not save the picture; nothing was sent'
            })
            return
          }
        }
        // a restored tab counts as live before its terminal starts, and it may never start
        if (!live || this.deps.queue.submit(frame.tabId, text, images.length) === null)
          server.sendTo(deviceId, {
            type: 'error',
            code: 'no-such-session',
            message: 'no live Claude session in that tab'
          })
        return
      }

      case 'board':
      case 'projects': {
        const assistant = this.assistant
        if (!assistant) return
        void (frame.type === 'board' ? assistant.board() : assistant.projects())
          .catch(() => [])
          .then((list) =>
            server.sendTo(
              deviceId,
              frame.type === 'board'
                ? { type: 'board', items: list as BoardItem[] }
                : { type: 'projects', projects: list as ProjectInfo[] }
            )
          )
        return
      }

      case 'openSession': {
        const { requestId, folder, itemId, sessionId, reuseTabId, prompt } = frame
        const refuse = (message: string): void =>
          server.sendTo(deviceId, { type: 'error', code: 'not-started', message })
        if (!this.assistant) return refuse('this host cannot start sessions')
        if ([folder, itemId, sessionId, reuseTabId].filter(Boolean).length !== 1)
          return refuse('give one of a folder, a board item, a session or a tab to reuse')
        const key = JSON.stringify([folder, itemId, sessionId, reuseTabId, prompt])
        let started = this.opening.get(key)
        if (!started) {
          started = this.assistant
            .open({ folder, itemId, sessionId, reuseTabId, prompt })
            .catch((err: unknown) => ({
              ok: false as const,
              error: err instanceof Error ? err.message : String(err)
            }))
            .finally(() => this.opening.delete(key))
          this.opening.set(key, started)
        }
        void started.then((res) =>
          res.ok
            ? server.sendTo(deviceId, {
                type: 'sessionOpened',
                requestId,
                folder: res.folder,
                ...(res.worktree ? { worktree: true } : {})
              })
            : refuse(res.error || 'claude-term gave no reason')
        )
        return
      }

      case 'findSessions':
        server.sendTo(deviceId, {
          type: 'foundSessions',
          requestId: frame.requestId,
          sessions: this.deps.findSessions?.(frame.query) ?? []
        })
        return

      case 'rename':
        if (!this.deps.rename?.(frame.tabId, frame.name)) {
          server.sendTo(deviceId, {
            type: 'error',
            code: 'no-such-session',
            message: 'no live session in that tab'
          })
        }
        return

      case 'focus':
      case 'close':
        if (!this.deps.snapshot(frame.tabId)) {
          server.sendTo(deviceId, {
            type: 'error',
            code: 'no-such-session',
            message: 'no such tab'
          })
          return
        }
        if (frame.type === 'close') this.deps.closeTab?.(frame.tabId)
        else this.deps.focusTab?.(frame.tabId)
        return

      case 'assistant': {
        const before = this.assistants.get(deviceId)
        if (JSON.stringify(before) === JSON.stringify(frame.assistant)) return
        const known = this.assistants.has(deviceId)
        this.assistants.set(deviceId, frame.assistant)
        this.assistantsChanged()
        if (!known) this.deps.server.sendTo(deviceId, { type: 'presence', ...this.presence })
        return
      }

      case 'setAwake':
        this.deps.awake?.set(frame.until)
        return

      case 'setAwakeSchedule':
        this.deps.awake?.setSchedule(frame.schedule)
        return

      case 'notify': {
        const notice = this.deps.notifier.fromDevice(deviceId, frame)
        if (!notice) return
        // to the other phones: the device that asked knows already
        const targets = this.deps.pushTargets().filter((t) => t.deviceId !== deviceId)
        if (targets.length) void this.deps.push.send(targets, notice)
        return
      }

      default:
        return
    }
  }
}
