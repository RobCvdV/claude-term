import { execFile } from 'child_process'
import {
  app,
  BrowserWindow,
  clipboard,
  dialog,
  ipcMain,
  Menu,
  powerMonitor,
  powerSaveBlocker,
  shell
} from 'electron'
import { basename, join, relative } from 'path'
import { homedir, hostname } from 'os'
import { randomUUID } from 'crypto'
import { existsSync, mkdirSync, readdirSync, readFileSync, unlinkSync, writeFileSync } from 'fs'
import type {
  ClaudeTask,
  CloseAnswer,
  ContentSearch,
  MissionTab,
  MissionTabs,
  CompletionRequest,
  EditRequest,
  AppSettingsPatch,
  CompanionInfo,
  PairingInfo,
  ConvoSearchResult,
  CreateDocResult,
  DocGroup,
  DocTarget,
  HandoffTarget,
  PersistedSession,
  PersistedSessionFile,
  TabHandoff,
  TabId,
  TabInfo,
  TabMenuChoice,
  GitMarks,
  PasteResult,
  RailMenuRequest,
  WindowBoot
} from '../shared/types'
import type { TerminalWindows } from './terminal-windows'
import { windowsOf } from './window-order'
import { hideDragGhost, moveDragGhost, showDragGhost } from './drag-ghost'
import { appSettings, onAppSettings, setAppSettings } from './app-settings'
import { integrationStatus } from './integrations'
import { completeWithClaude, editWithClaude, warmUpClaude } from './claude-complete'
import { DesktopNotifier } from './desktop-notifier'
import { WorkWatch } from './work-watch'
import { mergeNote, OwnMerges, sessionOfBranch } from './merge-news'
import { OpenPrs } from './open-prs'
import { recentlyMovedByUs } from './ticket-status'
import { PtyManager } from './pty-manager'
import { descendantCommands, parsePs, shellTaskAlive } from './background-liveness'
import { KeepAwake } from './keep-awake'
import { awakeState, clampUntil, schedulePatch } from './awake-schedule'
import { ConversationFeed } from './companion/conversation-feed'
import { Notifier } from './companion/notifier'
import { PromptQueue, tabCanTakeInput } from './companion/prompt-queue'
import { PushSender } from './companion/push-sender'
import { ScreenRequests } from './screen-requests'
import { logUiBridge } from './ui-bridge-log'
import { speaksForTab } from './mod-key-owner'
import { handleModRequest } from './companion/mod-requests'
import { logCompanion } from './companion/companion-log'
import { CompanionHub } from './companion/hub'
import { SessionClock } from './companion/session-clock'
import { ParkedPrompts } from './companion/parked-prompts'
import { DeviceRegistry } from './companion/devices'
import { Pairing } from './companion/pairing'
import { CompanionServer } from './companion/server'
import { reachableAddress } from './companion/bind-address'
import { StatusServer, type WorkingTab } from './status-server'
import { listBranchRefs, listBranches, listCommands, listDirs, searchFiles } from './completions'
import {
  isWorkspaceRoot,
  resolveSwitchTarget,
  workspaceBranchChoices,
  workspaceBranchGroups
} from './branch-list'
import { listNpmScripts } from './npm-scripts'
import { switchBranch } from './git-actions'
import {
  jobIdForRefusedResume,
  jobSessionSince,
  resolveRevive,
  stopBackgroundAgent,
  warmLiveAgents
} from './agents'
import { exitCodeReply, RestoreNotes } from './restore-notes'
import { moveToBackground, type MoveResult } from './session-move'
import { handOverSessions, type HandoverDeps } from './update-handover'
import { claudeConfigDirIn, prefetchConfigDirs } from './claude-dir'
import { buildActivityReport, workSpansForDates } from './activity-log'
import {
  allowed,
  createDoc,
  listProjectDocs,
  newFileStartPath,
  openDoc,
  planNewFile,
  revealDoc,
  readDoc,
  readImage,
  writeDoc
} from './docs'
import { insideAny, listTree } from './file-tree'
import { LOGGY_PATHS, MAX_OPEN_BYTES, planEdit, shellQuote } from './edit-file'
import { findFiles } from './file-find'
import { searchContents } from './content-search'
import { PanelWindow } from './panel-window'
import { WINDOW_KIND } from '../shared/window-titles'
import { resolveFileLink } from './file-link'
import { fileAtHead } from './git-diff'
import { gitMarks } from './git-marks'
import { copyFile, pasteFromClipboard } from './file-clipboard'
import { showRailMenu } from './file-rail-menu'
import { projectChanges } from './turn-changes'
import { readProjectSettings, writeProjectSettings } from './project-settings'
import { dropCheckpoint, revertFiles, takeCheckpoint, type Checkpoint } from './checkpoints'
import { CheckpointStore } from './checkpoint-store'
import { parseFileLink } from '../shared/file-link'
import { closeDocsWindowForTab, openOrFocusDocsWindow } from './docs-window'
import { listConfigFiles } from './config-files'
import { addedDirFromPrompt, mergeAddedDirs } from './added-dirs'
import {
  completeModCommand,
  MOD_COMMANDS,
  runModCommand,
  type ModCommandDeps
} from './mod-commands'
import {
  addedFolders,
  folderTitle,
  matchExtraDir,
  nameOf,
  type FolderChip
} from '../shared/status-folders'
import { sessionHomeDir } from './session-home'
import { disposeAll, disposeTab, type TabResources } from './tab-lifecycle'
import { settingsAddedDirs } from './project-dirs'
import { extraFolders, setOf } from './worktree-set'
import { askClose, closeOffer, type CloseOffer } from './worktree-remove'
import { tabIn, worktreeOf } from './worktree-work'
import { arrived } from './worktree-claim'
import type { InUse } from './worktree-ready'
import { removeWorktree } from './work-start'
import { readLoggedWorklogs, saveWorklogPlan } from './worklog-store'
import { recordCoverage } from './worklog-coverage'
import { bookWorklogs, fetchBooked, jiraConnect, jiraDisconnect, jiraStatus } from './jira-client'
import { getVolume, setVolume } from './volume'
import { showFolderContextMenu } from './folder-context-menu'
import { listOpenPrs, showPrContextMenu } from './pr-list'
import { rankPrs } from './pr-data'
import { repoDownloads } from './downloads'
import { fetchMyIssues, fetchTodos } from './jira-client'
import { mapMyJiraIssues } from './work-board-data'
import { startTicket } from './jira-start'
import { prepareWorktreeTab } from './worktree-tab'
import { confirmAndMove } from './board-actions'
import { jiraLabelsFor, ticketUrl, todoSearchUrl } from '../shared/jira-labels'
import { sessionDoing, sessionLastAsk } from './session-summary'
import { searchConversation, conversationTurns } from './conversation-search'
import { RateStore } from './rate-store'
import { BranchHistory } from './branch-history'
import { reflogBranches } from './branch-backfill'
import { parseRemote, type RepoRef } from '../shared/repo-links'
import { summonClaudia } from './claudia'
import { blankRecord, SessionIndex } from './session-index'
import { SessionNaming } from './session-naming'
import { repoOf, TabLooks } from './tab-looks'
import { FolderGuard, mergeReplies } from './folder-clash'
import { addSessionWorktree, askClash, isClean } from './folder-clash-actions'
import { transcriptPathFor } from './session-home'
import { searchSessions } from '../shared/session-search'
import type { SessionMatch } from 'claude-term-protocol'
import { updateNow } from './updater'
import type {
  JiraTodoGroup,
  TabLaunch,
  PrGroup,
  PrInfo,
  ProjectChanges,
  RepoDownloads,
  RevertResult,
  StartTicketResult,
  TurnStep
} from '../shared/types'
import type {
  AppSettings,
  BranchPr,
  EditFileResult,
  GitInfo,
  VolumeOp,
  WorklogPlan,
  WorklogPlanEntry
} from '../shared/types'
import { findOnPath } from './find-on-path'

/** How often the daily keep-awake times are checked. */
const AWAKE_TICK_MS = 60_000

/** Mod events that only report progress; kept out of ui-bridge.log. */
const PROGRESS_EVENTS = new Set(['spinner', 'tool.start', 'tool.end'])

export interface AppServices {
  ptys: PtyManager
  status: StatusServer
  rate: RateStore
  branches: BranchHistory
  checkpoints: CheckpointStore
  parked: ParkedPrompts
  queue: PromptQueue
  notifier: Notifier
  /** macOS notifications for PR / CI / Jira changes */
  desktop: DesktopNotifier
  companion: CompanionServer
  devices: DeviceRegistry
  pairing: Pairing
  hub: CompanionHub
  /** one name per session, held by Claude Code */
  naming: SessionNaming
  /** one writing session per folder */
  guard: FolderGuard
  /** a tab is in the folder, or a session writes there */
  inUse: InUse
  sessionIndex: SessionIndex
  /** sessions, open or ended, best match first */
  findSessions: (query: string) => SessionMatch[]
  /** when each session last stopped working */
  sessionClock: SessionClock
  screens: ScreenRequests
  mission: PanelWindow
  /** the Work board: open work across Jira, Bitbucket and GitHub */
  board: PanelWindow
  /** what the hidden Claude session looks up */
  connections: PanelWindow
  /** send to every app-wide panel (Mission control, Work board) */
  sendPanels: (channel: string, ...args: unknown[]) => void
  /** What restarted sessions still have to hear about the restart. */
  notes: RestoreNotes
  /** Before an update's restart: move working sessions to the background.
   *  Resolves whether the restart may go on. */
  handOver: (confirm: HandoverDeps['confirm']) => Promise<boolean>
  /** Show what an attached session had running at the last quit. */
  restoreWork: (tabId: TabId, sessionId: string) => void
  /** End the tab's session if claude-term moved it to the background: it is still the tab's own. */
  stopMoved: (tabId: TabId) => void
  /** Drop the wake lock — called on the way out. */
  releaseSleepBlocker: () => void
}

/** An idle session's mod asks for its note by itself, usually within a second. */
const NOTE_WAIT_MS = 12_000

const toolCall = (event: Record<string, unknown>): { id: string; agent: boolean } | null =>
  typeof event.id === 'string' ? { id: event.id, agent: event.agent === true } : null

const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms))

export function createServices(windows: TerminalWindows): AppServices {
  // stable endpoint (port+token survive restarts) so a background agent's
  // baked-in --settings keep reaching us after an app update
  const status = new StatusServer(() => join(app.getPath('userData'), 'status-endpoint.json'))
  // rate limits are account-global: every tab's payload feeds one shared store
  const rate = new RateStore(() => join(app.getPath('userData'), 'rate-samples.jsonl'))
  const branches = new BranchHistory(() => join(app.getPath('userData'), 'branch-history.json'))
  const sessionIndex = new SessionIndex(() => join(app.getPath('userData'), 'session-index.json'))
  const naming = new SessionNaming({
    index: sessionIndex,
    changed: (tabId) => status.setSessionName(tabId, naming.display(tabId))
  })
  // settings files are read on every status update otherwise
  const settingsCache = new Map<string, { at: number; dirs: string[] }>()
  const settingsDirs = (cwd: string): string[] => {
    const hit = settingsCache.get(cwd)
    if (hit && Date.now() - hit.at < 10_000) return hit.dirs
    const dirs = settingsAddedDirs(cwd)
    settingsCache.set(cwd, { at: Date.now(), dirs })
    return dirs
  }
  const inUse: InUse = (dir) => !!tabIn(status.allSnapshots(), dir) || !!guard.holderFor([dir])
  const guard: FolderGuard = new FolderGuard({
    snapshots: () => status.allSnapshots(),
    snapshot: (tabId) => status.snapshot(tabId),
    isReadOnly: (sessionId) => !!sessionIndex.get(sessionId)?.readOnly,
    setReadOnly: (sessionId, on) =>
      sessionIndex.put({
        ...(sessionIndex.get(sessionId) ?? blankRecord(sessionId, Date.now())),
        readOnly: on
      }),
    name: (tabId) => naming.display(tabId) ?? windows.titleOf(tabId) ?? 'another session',
    fromSettings: settingsDirs,
    isCheckout: (dir) => existsSync(join(dir, '.git')),
    isClean,
    setOf,
    home: homedir(),
    ask: (tabId, holder, kind) =>
      askClash(
        (tabId && windows.windowOfTab(tabId)) || windows.focusedOrPrimary(),
        holder,
        kind,
        !!tabId
      ),
    goto: (tabId) => windows.activate(tabId),
    endSession: (tabId) => {
      status.markRestarted(tabId)
      void ptys.restart(tabId)
    },
    moveToWorktree: async (tabId, folder, sessionId) => {
      const wt = await addSessionWorktree(folder, inUse)
      if ('error' in wt) {
        const win = windows.windowOfTab(tabId)
        const box = { type: 'error' as const, message: 'No worktree made', detail: wt.error }
        void (win ? dialog.showMessageBox(win, box) : dialog.showMessageBox(box))
        return null
      }
      const projects = join(await claudeConfigDirIn(wt.path), 'projects')
      const resume = transcriptPathFor(sessionId, projects) ? sessionId : undefined
      status.markRestarted(tabId)
      ptys.setCwd(tabId, wt.path)
      await ptys.restart(tabId, { resume, claude: true, setup: wt.setup })
      return wt.note
    },
    changed: (tabId) => status.setFolderState(tabId, guard.readOnly(tabId), guard.clash(tabId))
  })
  const notes = new RestoreNotes(() => join(app.getPath('userData'), 'restore-notes.json'))
  notes.load()
  status.hookReply = (tabId, evt) =>
    notes.hookReply(evt) ??
    mergeReplies(
      mergeReplies(guard.hookReply(tabId, evt), () =>
        naming.hookReply(status.snapshot(tabId), evt)
      ),
      () => exitCodeReply(evt, !!sessionIndex.get(evt.session_id ?? '')?.moved)
    )
  // an idle session has no tool result to read its note with
  status.promptFor = (tabId, event) =>
    event.kind === 'keys' &&
    event.state === 'prompt' &&
    status.snapshot(tabId)?.activity === 'idle' &&
    typeof event.session_id === 'string'
      ? notes.takeIdle(event.session_id)
      : null
  const findSessions = (query: string): SessionMatch[] => {
    const live = new Map(
      status
        .allSnapshots()
        .filter((s) => s.claudeActive && s.sessionId)
        .map((s) => [s.sessionId!, s.tabId] as const)
    )
    return searchSessions(sessionIndex.all(), query, (id) => live.get(id) ?? null)
  }
  // a checkpoint pins a commit with a ref, so eviction has to release it
  const checkpoints = new CheckpointStore((cp) => void dropCheckpoint(cp))
  // Prompts held open for a companion device. Until one is connected canPark
  // stays false, so every hook is answered instantly exactly as before.
  const parked = new ParkedPrompts()
  parked.log = logCompanion
  const devices = new DeviceRegistry(() => join(app.getPath('userData'), 'companion-devices.json'))
  const pairing = new Pairing()
  const companion = new CompanionServer({
    devices,
    pairing,
    hostName: hostname(),
    sessions: () => hub.sessionList()
    // No confirmation dialog: the code is the gate. It is single-use, expires in
    // two minutes, dies after five wrong guesses, and is only ever visible on
    // this screen — and a second modal on top of the code panel is what
    // deadlocked pairing in the first place.
  })

  // Awake only until the time /ct-awake set; kept in settings so a restart resumes it.
  const keepAwake = new KeepAwake(
    {
      start: (screen) =>
        powerSaveBlocker.start(screen ? 'prevent-display-sleep' : 'prevent-app-suspension'),
      stop: (id) => powerSaveBlocker.stop(id),
      wake: () => {
        if (process.platform === 'darwin')
          execFile('/usr/bin/caffeinate', ['-u', '-t', '1'], () => {})
      }
    },
    () => setAppSettings({ awakeUntil: null })
  )
  // The daily times take the hold up when the app starts or runs inside one, and
  // every device's clock hears of each change.
  let awakeSeen = ''
  const awakeChanged = (): void => {
    const now = JSON.stringify(awakeState(appSettings()))
    if (now === awakeSeen) return
    awakeSeen = now
    hub.awakeChanged()
  }
  const applySchedule = (before?: AppSettings): void => {
    const patch = schedulePatch(appSettings(), new Date(), before)
    if (patch) setAppSettings(patch)
  }
  // not before ready, and not in a duplicate instance that is quitting
  void app.whenReady().then(() => {
    applySchedule()
    keepAwake.hold(appSettings().awakeUntil, appSettings().awakeScreen)
    let last = appSettings()
    onAppSettings((s) => {
      const before = last
      last = s
      keepAwake.hold(s.awakeUntil, s.awakeScreen)
      awakeChanged()
      applySchedule(before)
    })
    setInterval(() => {
      applySchedule()
      // a hold that ran out while the Mac slept by hand
      awakeChanged()
    }, AWAKE_TICK_MS)
    powerMonitor.on('resume', () => applySchedule())
  })
  const releaseSleepBlocker = (): void => keepAwake.release()

  // Only the renderer's xterm knows what is on a tab's screen, so asking is a
  // round trip over the otherwise one-way main→renderer channel.
  const screens = new ScreenRequests((requestId, tabId) =>
    windows.sendForTab(tabId, 'screen:request', requestId, tabId)
  )
  // A dialog owns the keyboard, so a prompt arriving then would answer it
  // instead of asking anything — hold it until the tab can take input again.
  const queue = new PromptQueue({
    deliver: (tabId, text, images) => ptys.injectPrompt(tabId, text, images),
    ready: (tabId) => {
      const snap = status.snapshot(tabId)
      return !handingOver && Boolean(snap?.claudeActive) && tabCanTakeInput(snap?.activity)
    }
  })
  let handingOver = false
  const feed = new ConversationFeed({
    turnsFor: (sessionId) => conversationTurns(sessionId),
    sessionOf: (tabId) => status.snapshot(tabId)?.sessionId ?? null
  })
  const notifier = new Notifier({
    // Someone with the app in front of them does not need their phone to buzz.
    hostFocused: () => windows.anyFocused()
  })
  const push = new PushSender({
    fetch: (input, init) => fetch(input, init),
    onTokenRejected: (deviceId) => devices.clearPushToken(deviceId),
    log: (message) => console.warn(message)
  })
  const hub = new CompanionHub({
    server: companion,
    parked,
    feed,
    snapshots: () => status.allSnapshots(),
    snapshot: (tabId) => status.snapshot(tabId),
    queue,
    notifier,
    push,
    // Every paired device with a token, whether or not it holds a socket —
    // a phone with the app shut is the whole point of a push.
    pushTargets: () =>
      devices
        .list()
        .filter((d) => d.pushToken)
        .map((d) => ({ deviceId: d.deviceId, token: d.pushToken as string })),
    pairedCount: () => devices.list().length,
    screen: (tabId) => screens.request(tabId),
    tabTitle: (tabId) => naming.display(tabId) ?? windows.titleOf(tabId),
    aliasesOf: (tabId) => naming.recordOf(tabId)?.aliases ?? [],
    readOnlyOf: (tabId) => guard.readOnly(tabId),
    rename: (tabId, name) => naming.rename(tabId, name),
    findSessions,
    focusTab: (tabId) => windows.activate(tabId),
    closeTab: (tabId) => windows.sendForTab(tabId, 'tabs:close', tabId),
    awake: {
      state: () => awakeState(appSettings()),
      set: (until) => void setAppSettings({ awakeUntil: clampUntil(until) }),
      setSchedule: (awakeSchedule) => void setAppSettings({ awakeSchedule })
    }
  })
  hub.start()
  const hubReady = companion.onReady
  companion.onReady = (deviceId, name) => {
    logCompanion('device-ready', { device: deviceId.slice(0, 8), pending: parked.pending().length })
    hubReady(deviceId, name)
  }
  const hubGone = companion.onGone
  companion.onGone = (deviceId) => {
    logCompanion('device-gone', { device: deviceId.slice(0, 8) })
    hubGone(deviceId)
  }

  // every main→renderer message here is about one tab: it goes to that tab's window
  const send = (channel: string, tabId: TabId, ...args: unknown[]): void =>
    windows.sendForTab(tabId, channel, tabId, ...args)

  const ptys = new PtyManager(() => ({ port: status.port, token: status.token }), {
    data: (tabId, data) => send('pty:data', tabId, data),
    exit: (tabId, exitCode) => {
      status.markExited(tabId, exitCode)
      send('pty:exit', tabId, exitCode)
    },
    // The resume we chose was refused because the daemon has the session as a
    // live background agent — attach to it instead of leaving a dead tab.
    resumeRefused: (tabId, sessionId) => {
      void jobIdForRefusedResume(sessionId).then((jobId) => {
        if (jobId) {
          void ptys.attachInPlace(tabId, jobId)
          status.markAttached(tabId, sessionId, jobId)
        }
      })
    }
  })

  // A background shell stopped without a notification (killed from Claude
  // Code's task list) would keep its tab marked busy. Only a task once seen
  // running is dropped, so a wrapper we can't recognise never hides real work.
  const seenAlive = new Set<string>()
  const checkBackgroundShells = (): void => {
    const tabs = status.backgroundShells()
    if (tabs.length === 0) return
    execFile(
      findOnPath('ps'),
      ['-A', '-ww', '-o', 'pid=,ppid=,command='],
      { maxBuffer: 16 * 1024 * 1024 },
      (err, out) => {
        if (err) return
        const procs = parsePs(out)
        for (const { tabId, work } of tabs) {
          const pid = ptys.pid(tabId)
          if (!pid) continue
          // an attached session's commands run under Claude Code's own supervisor
          const commands = status.isAttached(tabId)
            ? procs.map((p) => p.command)
            : descendantCommands(procs, pid)
          for (const w of work) {
            const key = `${tabId}:${w.id}`
            if (shellTaskAlive(w, commands)) seenAlive.add(key)
            else if (seenAlive.delete(key)) status.markTaskEnded(tabId, w.id as string)
          }
        }
      }
    )
  }
  setInterval(checkBackgroundShells, 10_000).unref()

  const restoreWork = (tabId: TabId, sessionId: string): void => {
    const saved = sessionIndex.get(sessionId)?.running
    if (!saved) return
    status.restoreWork(tabId, saved)
    // seen in the last run, so one that ended meanwhile goes with the first check
    for (const w of saved.work) if (w.kind === 'shell' && w.id) seenAlive.add(`${tabId}:${w.id}`)
    checkBackgroundShells()
  }

  status.parkHook = (tabId, evt, res) => parked.tryPark(tabId, evt, res)
  const ownMerges = new OwnMerges()
  status.onHook = (tabId, evt) => {
    parked.noteHook(tabId, evt)
    guard.onHook(tabId, evt)
    ownMerges.onHook(tabId, evt)
  }
  const ignoredKeyEvents = new Map<string, string>()
  status.onModEvent = (tabId, event) => {
    // progress events would bury the keyboard trail this log is for
    // a heartbeat repeats what the log already says
    if (!PROGRESS_EVENTS.has(String(event.kind)) && !event.beat) logUiBridge(tabId, 'mod', event)
    // the foreground session's /clear: its successor speaks for the tab from now on
    if (event.kind === 'session.switch' && typeof event.from === 'string') {
      status.switchSession(tabId, event.from, String(event.session_id))
      sessionIndex.keepMoved(event.from, String(event.session_id), Date.now())
      return
    }
    // a /add-dir typed straight into Claude Code
    if (event.kind === 'command.start' && event.command === 'add-dir') {
      const cwd = status.getCwd(tabId)
      const dir = cwd ? addedDirFromPrompt(`/add-dir ${String(event.args ?? '')}`, cwd) : null
      if (dir && existsSync(dir)) status.addDirectory(tabId, dir)
    }
    const isKeyOwnerEvent = event.kind === 'keys' || event.kind === 'session.end'
    if (isKeyOwnerEvent && !speaksForTab(event.session_id, status.snapshot(tabId)?.sessionId)) {
      // once per session and state, so a background agent's heartbeats stay visible but quiet
      const key = `${tabId}:${String(event.session_id)}`
      const seen = `${event.kind}:${String(event.state ?? '')}`
      if (ignoredKeyEvents.get(key) !== seen) {
        ignoredKeyEvents.set(key, seen)
        logUiBridge(tabId, 'mod', { ...event, ignored: 'not the foreground session' })
      }
      return
    }
    if (event.kind === 'keys') {
      send('tab:uiKeys', tabId, event.state, event.text ?? null)
      parked.noteKeys(tabId, String(event.state))
      status.noteTyping(tabId, event.state === 'typing')
      if (event.state === 'prompt' || event.state === 'typing') status.dialogClosed(tabId)
      else if (event.state === 'dialog') status.noteDialogKeys(tabId)
    } else if (event.kind === 'session.end') send('tab:uiKeys', tabId, null)
    else if (event.kind === 'turn.start') status.markTurn(tabId, true)
    else if (event.kind === 'turn.complete') status.markTurn(tabId, false)
    else if (event.kind === 'command.end' && /^(exit|quit)$/.test(String(event.command)))
      stopMoved(tabId)
    else if (event.kind === 'spinner')
      status.markSpinner(tabId, String(event.word ?? ''), String(event.mode ?? ''))
    else if (event.kind === 'tool.start')
      status.markTool(
        tabId,
        String(event.tool ?? ''),
        typeof event.detail === 'string' ? event.detail : null,
        toolCall(event)
      )
    else if (event.kind === 'tool.end') status.markTool(tabId, null, null, toolCall(event))
    else if (event.kind === 'task.end') status.markTaskEnded(tabId, String(event.id ?? ''))
  }
  status.onModRequest = (tabId, action, body) =>
    handleModRequest({ parked, dialogOpen: (id) => status.markDialogOpen(id) }, tabId, action, body)
  ipcMain.on('tab:shellCommand', (_e, tabId: TabId, command: string | null) =>
    status.setShellCommand(tabId, command)
  )
  ipcMain.on('tab:shellCwd', (_e, tabId: TabId, cwd: string) => status.followShell(tabId, cwd))
  ipcMain.on('ui:focusLog', (_e, tabId: TabId, target: string) =>
    logUiBridge(tabId, 'focus', { target })
  )
  ipcMain.on('ui:keyLog', (_e, tabId: TabId, key: string, from: string) =>
    logUiBridge(tabId, 'key', { key, from, activity: status.snapshot(tabId)?.activity ?? null })
  )

  const desktop = new DesktopNotifier(
    () => windows.anyFocused(),
    (tabId) => windows.activate(tabId),
    (url) => {
      if (/^https?:\/\//i.test(url)) void shell.openExternal(url)
    }
  )
  const work = new WorkWatch(
    (e) => {
      if (!e.merged) return desktop.notify(e)
      const tabId = sessionOfBranch(
        e.key,
        status.allSnapshots(),
        (root) => guard.holderFor([root])?.tabId ?? null
      )
      if (tabId && ownMerges.has(tabId, e.merged.number)) return
      desktop.notify({ ...e, tabId: tabId ?? e.tabId })
      if (tabId) queue.submit(tabId, mergeNote(e.merged))
    },
    () => appSettings().behindThreshold,
    recentlyMovedByUs,
    new OpenPrs(() => join(app.getPath('userData'), 'open-prs.json'))
  )
  const mission = new PanelWindow(
    { title: WINDOW_KIND.mission, query: '?mission=1' },
    () => join(app.getPath('userData'), 'mission-window.json'),
    () => windows.quitting
  )
  const board = new PanelWindow(
    { title: WINDOW_KIND.board, query: '?board=1' },
    () => join(app.getPath('userData'), 'board-window.json'),
    () => windows.quitting
  )
  const connections = new PanelWindow(
    { title: WINDOW_KIND.connections, query: '?connections=1' },
    () => join(app.getPath('userData'), 'connections-window.json'),
    () => windows.quitting
  )
  const sendPanels = (channel: string, ...args: unknown[]): void => {
    mission.send(channel, ...args)
    board.send(channel, ...args)
  }

  const sessionClock = new SessionClock()
  status.onUpdate = (tabStatus) => {
    naming.observe(tabStatus)
    guard.observe(tabStatus)
    sessionClock.observe(tabStatus)
    // A statusline arrived → the tab has a real session rendering, so a
    // background-agent refusal can no longer be ahead of us (see
    // PtyManager.stopRefusalWatch).
    if (tabStatus.payload) {
      ptys.stopRefusalWatch(tabStatus.tabId)
      ptys.sessionReady(tabStatus.tabId)
      rate.record(tabStatus.payload)
    }
    windows.sendForTab(tabStatus.tabId, 'status:update', tabStatus)
    sendPanels('status:update', tabStatus)
    hub.publishStatus(tabStatus)
    work.observe(tabStatus)
  }
  status.onAttention = (tabId, hookEvent) => {
    send('tab:attention', tabId, hookEvent)
    if (hookEvent !== 'CiFailed' && !windows.anyFocused()) {
      const snap = status.snapshot(tabId)
      desktop.notify({
        kind: 'needsInput',
        key: tabId,
        title: 'A session needs you',
        body: [snap?.cwd.split('/').pop(), snap?.git?.branch].filter(Boolean).join(' · '),
        tabId
      })
    }
  }
  // The tab re-homed onto its session's launch folder — a shell respawned after
  // an exit/restart has to start there, not back in the folder the tab opened in.
  status.onHomeChanged = (tabId, cwd) => ptys.setCwd(tabId, cwd)
  // First sighting of a repo this run: pull its reflog into the history, so
  // branches from before the app (or this feature) existed are recallable too.
  const backfilled = new Set<string>()
  status.onBranchSeen = (root, branch) => {
    branches.record(root, branch)
    if (backfilled.has(root)) return
    backfilled.add(root)
    void reflogBranches(root).then((found) => branches.backfill(root, found))
  }
  // Before the turn's first edit lands: snapshot the working tree, so the whole
  // turn can be undone as a unit. Fire and forget — a turn must never wait on it.
  let turnSeq = 0
  status.onTurnStart = (tabId, cwd) => {
    const id = `${tabId}-${++turnSeq}`
    void takeCheckpoint(cwd, id).then((cp) => {
      if (cp) checkpoints.add(tabId, cp)
    })
  }

  const stopMoved = (tabId: TabId): void => {
    const job = status.jobOf(tabId)
    const id = status.snapshot(tabId)?.sessionId
    if (job && id && sessionIndex.get(id)?.moved) void stopBackgroundAgent(job)
  }

  const moveSession = async (tab: WorkingTab): Promise<MoveResult> => {
    const { tabId } = tab
    // a prompt held for a phone goes back to the terminal, and moves along from there
    parked.releaseTab(tabId)
    const jobs = join(await claudeConfigDirIn(status.getCwd(tabId) ?? homedir()), 'jobs')
    status.beginMove(tabId)
    let res: MoveResult = { ok: false, reason: 'Claude Code did not move it' }
    try {
      res = await moveToBackground(tabId, {
        state: () => status.moveState(tabId),
        write: (_t, data) => ptys.write(tabId, data),
        watch: (_t, onData) => ptys.watch(tabId, onData),
        jobSession: async (_t, jobId, since) => {
          for (let i = 0; i < 10; i++) {
            const id = jobSessionSince(jobId, since, jobs)
            if (id) return id
            await sleep(200)
          }
          return null
        },
        now: Date.now,
        sleep
      })
      if (res.ok) {
        naming.sessionMoved(tabId, tab.sessionId, res.sessionId)
        guard.sessionMoved(tabId, tab.sessionId, res.sessionId)
      }
      return res
    } finally {
      status.endMove(tabId, res.ok ? res : null)
    }
  }

  const handOver = async (confirm: HandoverDeps['confirm']): Promise<boolean> => {
    if (handingOver) return false
    handingOver = true
    const progress = (text: string | null): void => windows.broadcast('update:progress', text)
    let go = false
    try {
      go = await handOverSessions({
        working: () => status.workingTabs(),
        move: moveSession,
        reattach: (tabId, jobId) => {
          const id = status.snapshot(tabId)?.sessionId
          if (id) {
            status.markClaudeActive(tabId, id)
            status.markAttached(tabId, id, jobId)
          }
          void ptys.attachInPlace(tabId, jobId)
        },
        notes,
        confirm,
        progress,
        now: Date.now,
        sleep
      })
      return go
    } finally {
      handingOver = go
      if (!go) {
        progress(null)
        for (const s of status.allSnapshots()) queue.flush(s.tabId)
      }
    }
  }

  return {
    handOver,
    restoreWork,
    stopMoved,
    notes,
    desktop,
    sessionClock,
    mission,
    board,
    connections,
    sendPanels,
    ptys,
    status,
    rate,
    branches,
    checkpoints,
    parked,
    queue,
    notifier,
    companion,
    devices,
    pairing,
    hub,
    naming,
    guard,
    inUse,
    sessionIndex,
    findSessions,
    screens,
    releaseSleepBlocker
  }
}

export interface IpcHandles {
  /** session.json for startup, with daemon warm-up started for its revives */
  loadSession: () => PersistedSessionFile | null
  writeSession: (file: PersistedSessionFile) => void
  disposeTabs: (tabIds: TabId[]) => Promise<void>
  resendStatus: (tabId: TabId) => void
}

/** a /ct-npm line is typed this long after its command, once the prompt is empty again */
const TYPE_AFTER_COMMAND_MS = 400
const PICKUP_TICKETS_TTL_MS = 60_000

export function registerIpc(
  services: AppServices,
  windows: TerminalWindows,
  /** tears the app down for an update's restart */
  prepareUpdateQuit: () => Promise<boolean>
): IpcHandles {
  const { ptys, status, checkpoints, parked, queue, notifier } = services

  // Started when the renderer loads the persisted session (which is where we
  // first see every id about to be revived) and awaited by each revive.
  let agentWarmup: Promise<void> | null = null
  const awaitAgentWarmup = async (): Promise<void> => {
    if (agentWarmup) await agentWarmup
  }

  const looks = new TabLooks({
    cwdOf: (tabId) => status.getCwd(tabId),
    repoOf,
    overrides: () => appSettings().projectColors,
    setOverrides: (projectColors) => void setAppSettings({ projectColors })
  })

  ipcMain.handle(
    'tab:create',
    async (
      e,
      cwd?: string,
      resume?: string,
      addedDirs?: string[],
      removedDirs?: string[],
      launch?: TabLaunch,
      opts?: { restore?: boolean; work?: { n: number; color?: string } }
    ): Promise<TabInfo | null> => {
      // a persisted cwd may no longer exist — fall back to home rather than fail
      let dir = cwd && existsSync(cwd) ? cwd : homedir()
      // The folder is only where the tab's shell starts: whichever folder the
      // first claude session is launched from becomes the tab's home (see
      // StatusServer.adoptSessionHome). A revived conversation is the exception
      // — see below.
      let homeUnclaimed = true
      const tabId: TabId = randomUUID()
      windows.assign(tabId, e.sender)
      // Resolve how to restore a persisted session (only when `resume` is set):
      //  - live daemon-managed background agent → `claude attach` (--resume
      //    refuses a live bg session);
      //  - resumable transcript on disk → `claude --resume`;
      //  - neither (id outlived its transcript / was never written) → plain
      //    shell, so we don't dump "No conversation found" into the tab.
      // Waits for the daemon to be answerable first (see warmLiveAgents): asking
      // too early reports no agents and we'd pick a --resume the daemon refuses.
      let target: Awaited<ReturnType<typeof resolveRevive>> | null = null
      if (resume) {
        await awaitAgentWarmup()
        const projects = join(await claudeConfigDirIn(dir), 'projects')
        target = await resolveRevive(resume, projects)
        // Revive from the conversation's own home: `--resume` from any other
        // directory re-homes the conversation (the CLI moves its transcript to
        // the launch dir), silently dragging it into whatever folder the tab
        // spawned in. The tab follows its conversation, spawn dir included.
        if (target.mode !== 'shell') {
          const home = sessionHomeDir(resume, projects)
          if (home && existsSync(home)) {
            dir = home
            // the conversation's own home — no payload may move the tab off it
            homeUnclaimed = false
          }
        }
      }
      // a session about to start where another one writes: ask first, so no first prompt is lost
      const starts = !!launch?.prompt || !!launch?.claude || (!!target && target.mode !== 'shell')
      let readOnly = false
      let note: string | undefined
      const holder = !opts?.restore && starts ? services.guard.holderFor([dir]) : null
      if (holder) {
        const choice = await askClash(
          BrowserWindow.fromWebContents(e.sender),
          holder,
          'start',
          false
        )
        if (choice === 'worktree') {
          const wt = await addSessionWorktree(dir, services.inUse)
          if ('error' in wt) {
            void dialog.showMessageBox({
              type: 'error',
              message: 'No worktree made',
              detail: wt.error
            })
            windows.release(tabId)
            return null
          }
          dir = wt.path
          note = wt.note
          if (wt.setup && !launch?.setup) launch = { ...launch, setup: wt.setup }
        } else if (choice === 'readOnly') {
          readOnly = true
        } else {
          if (choice === 'goto') windows.activate(holder.tabId)
          windows.release(tabId)
          return null
        }
      }
      services.guard.opened(tabId, {
        restored: !!opts?.restore && !!target && target.mode !== 'shell',
        readOnly,
        note
      })
      // added dirs: the persisted tab record plus the project's own settings
      // (additionalDirectories) — the latter never show up in /add-dir prompts
      // or statusline added_dirs, so this is their only way into the UI
      const seeded = [...new Set([...(addedDirs ?? []), ...extraFolders(dir)])]
      status.registerTab(tabId, dir, seeded.filter(existsSync), homeUnclaimed, removedDirs ?? [])
      if (opts?.work) looks.restore(tabId, opts.work)
      arrived(dir)
      if (target) {
        const revive = target
        const spawn = async (): Promise<void> => {
          if (revive.mode === 'attach') {
            await ptys.create(tabId, dir, undefined, revive.jobId)
          } else if (revive.mode === 'resume') {
            const note = services.notes.take(resume)
            const start = note ? { ...launch, prompt: note } : launch
            await ptys.create(tabId, dir, resume, undefined, start)
          } else {
            await ptys.create(tabId, dir, undefined, undefined, launch)
          }
          if (ptys.closedDuringRevive(tabId)) return
          // Both revive paths self-report via statusline within ~1s, but seed the UI
          // now so the prompt box doesn't flicker in — and an attached bg agent
          // never reports at all (its --settings point at a dead endpoint), so this
          // is the only thing that shows its Claude UI and keeps its session id
          // in the persisted state for the next launch.
          if (revive.mode !== 'shell') status.markClaudeActive(tabId, resume)
          // an attached agent's own feed POSTs to the endpoint of the app run
          // that launched it — synthesize activity until a real feed shows up
          if (revive.mode === 'attach') {
            status.markAttached(tabId, resume as string, revive.jobId)
            services.restoreWork(tabId, resume as string)
            // a working session hears it through its hooks
            setTimeout(() => {
              if (status.snapshot(tabId)?.activity !== 'idle' || !status.isAttached(tabId)) return
              const note = services.notes.takePrompt(resume as string)
              if (note) services.queue.submit(tabId, note)
            }, NOTE_WAIT_MS)
          }
        }
        if (opts?.restore && revive.mode !== 'shell') {
          // seeded now so a quit before its turn still saves the session id
          status.markClaudeActive(tabId, resume)
          ptys.queueRevive(tabId, spawn)
        } else {
          await spawn()
        }
      } else {
        await ptys.create(tabId, dir, undefined, undefined, launch)
      }
      return { tabId, cwd: dir, title: folderTitle(dir) }
    }
  )

  // Pairing lives in a panel rather than a dialog. Two modal message boxes
  // deadlocked it: the code box blocked the window, so the confirmation behind
  // it could never appear and pairing simply never resolved.
  ipcMain.handle('companion:offer', (): PairingInfo => {
    const offer = services.pairing.offer()
    return {
      ...offer,
      host: reachableAddress(),
      port: services.companion.port,
      hostName: hostname()
    }
  })

  ipcMain.handle('companion:cancelOffer', () => services.pairing.cancel())

  ipcMain.handle('companion:devices', (): CompanionInfo => ({
    port: services.companion.port,
    host: reachableAddress(),
    connected: services.companion.authenticatedCount(),
    devices: services.devices.list().map((d) => ({
      deviceId: d.deviceId,
      name: d.name,
      pairedAt: d.pairedAt,
      lastSeen: d.lastSeen
    }))
  }))

  ipcMain.handle('companion:revoke', (_e, deviceId: string) => {
    const gone = services.devices.revoke(deviceId)
    // a revoked device must not keep the socket it already has
    if (gone) services.companion.dropDevice(deviceId)
    return gone
  })

  // files a tab opened with /ct-edit: its file window may read and save them,
  // wherever they are and whatever their size
  const editGrants = new Map<TabId, Set<string>>()
  const tabResources: TabResources = {
    closeDocs: (tabId) => {
      editGrants.delete(tabId)
      return closeDocsWindowForTab(tabId)
    },
    killPty: (tabId) => ptys.kill(tabId),
    releaseParked: (tabId) => parked.releaseTab(tabId),
    forgetQueued: (tabId) => queue.forget(tabId),
    forgetNotices: (tabId) => notifier.forget(tabId),
    unregister: (tabId) => {
      status.removeTab(tabId)
      services.naming.removeTab(tabId)
      services.guard.closed(tabId)
      looks.forget(tabId)
    },
    forgetCheckpoints: (tabId) => checkpoints.forget(tabId)
  }

  ipcMain.handle('session:rename', (_e, tabId: TabId, name: string) =>
    services.naming.rename(tabId, String(name))
  )
  ipcMain.on('clash:offer', (_e, tabId: TabId) => void services.guard.offer(tabId))
  ipcMain.handle('sessions:find', (_e, query: string) => services.findSessions(String(query ?? '')))
  // a tab in a worktree: close it, and remove the worktree too once its work is done
  ipcMain.handle(
    'tab:askClose',
    async (e, tabId: TabId, confirm: string | null): Promise<CloseAnswer> => {
      const win = BrowserWindow.fromWebContents(e.sender)
      if (!win) return 'cancel'
      const look = async (): Promise<CloseOffer | null> => {
        const tab = status.snapshot(tabId)
        if (!tab) return null
        return closeOffer(
          tab,
          () => status.allSnapshots(),
          queue.pending(tabId),
          (dir) => services.guard.holderFor([dir], tabId)?.name ?? null
        )
      }
      return askClose(win, look, confirm)
    }
  )
  ipcMain.handle('tab:close', async (_e, tabId: TabId, remove?: boolean) => {
    services.stopMoved(tabId)
    const cwd = status.snapshot(tabId)?.cwd
    const root = remove && cwd ? worktreeOf(cwd) : null
    // claimed before the tab is gone: new work must not start in it meanwhile
    const removal = root ? removeWorktree(root, ptys.exited(tabId)) : null
    await disposeTab(tabId, tabResources)
    windows.release(tabId)
    const res = await removal
    if (!root || !res || res.ok) return
    void dialog.showMessageBox({
      type: 'error',
      message: `${nameOf(root)} was not removed`,
      detail: res.error
    })
  })

  // A renderer that has just loaded owns no tabs, so anything its window still
  // holds is from a previous load and has to go — PTY included (see disposeAll).
  ipcMain.handle('tab:reset', async (e) => {
    const tabIds = windows.tabsOf(e.sender)
    await disposeAll(tabIds, tabResources)
    for (const t of tabIds) windows.release(t)
  })

  ipcMain.on(
    'docs:openWindow',
    (_e, tabId: TabId, group: DocGroup, title: string, target?: DocTarget) => {
      openOrFocusDocsWindow(tabId, group, title, target)
    }
  )

  ipcMain.handle('tab:restart', async (_e, tabId: TabId) => {
    status.markRestarted(tabId)
    await ptys.restart(tabId)
  })

  ipcMain.handle('dialog:pickFolder', async (e): Promise<string | null> => {
    const win = BrowserWindow.fromWebContents(e.sender)
    if (!win) return null
    const result = await dialog.showOpenDialog(win, {
      properties: ['openDirectory', 'createDirectory'],
      message: 'Choose the project folder for the new Claude Code session'
    })
    return result.canceled || result.filePaths.length === 0 ? null : result.filePaths[0]
  })

  // Open terminal links in the user's real browser, not the app window.
  // Only http(s) — never file:// or other schemes from arbitrary terminal output.
  ipcMain.handle('shell:openExternal', (_e, url: string) => {
    if (/^https?:\/\//i.test(url)) void shell.openExternal(url)
  })

  ipcMain.handle('shell:openFolder', (_e, dir: string) => {
    if (existsSync(dir)) void shell.openPath(dir)
  })

  // Extra folders of a tab (`/add-dir`'d or settings-sourced) and dropping one:
  // `/ct-remove-dir` and the folder chip's context menu share this. Claude Code has
  // no removal of its own, so this only drops it app-side (see added-dirs.ts).
  const extraDirsOf = (tabId: TabId): FolderChip[] => addedFolders(status.snapshot(tabId))

  ipcMain.handle('dirs:extra', (_e, tabId: TabId) => extraDirsOf(tabId))

  const removeExtraDir = (
    tabId: TabId,
    arg: string
  ): { ok: true; dir: string } | { ok: false; error: string } => {
    const dir = matchExtraDir(arg, extraDirsOf(tabId))
    if (!dir) return { ok: false, error: 'Not an extra folder of this tab' }
    status.removeDirectory(tabId, dir)
    return { ok: true, dir }
  }
  ipcMain.handle('dirs:remove', (_e, tabId: TabId, arg: string) => removeExtraDir(tabId, arg))

  // The tab is passed so an extra folder can offer "Remove from this tab" —
  // the home folder (and a /cd move) never can.
  ipcMain.on('folder:contextMenu', (e, dir: string, tabId?: TabId) => {
    if (!existsSync(dir)) return
    const win = BrowserWindow.fromWebContents(e.sender)
    if (!win) return
    const removable =
      !!tabId &&
      extraDirsOf(tabId).some((f) => f.path.replace(/\/+$/, '') === dir.replace(/\/+$/, ''))
    showFolderContextMenu(
      win,
      dir,
      removable ? () => status.removeDirectory(tabId, dir) : undefined
    )
  })

  // Status-bar PR dropdown: open PRs of every workspace repo (the tab's own
  // plus added dirs living in other repos), and the per-PR context menu.
  const repoTargets = (
    tabId: TabId
  ): Array<{ root: string; repo: RepoRef; current: BranchPr | null }> => {
    const snap = status.snapshot(tabId)
    if (!snap) return []
    const out: Array<{ root: string; repo: RepoRef; current: BranchPr | null }> = []
    const add = (root: string, git: GitInfo | null | undefined): void => {
      const repo = git?.remoteUrl ? parseRemote(git.remoteUrl) : null
      if (repo) out.push({ root, repo, current: git?.pr ?? null })
    }
    add(snap.cwd, snap.git)
    for (const r of snap.extraRepos) add(r.root, r.git)
    return out
  }

  ipcMain.handle('prs:list', async (_e, tabId: TabId): Promise<PrGroup[]> => {
    return Promise.all(
      repoTargets(tabId).map(async ({ root, repo, current }) => ({
        root,
        prs: rankPrs(await listOpenPrs(root, repo), current)
      }))
    )
  })

  ipcMain.handle('downloads:get', async (_e, tabId: TabId): Promise<RepoDownloads | null> => {
    const own = repoTargets(tabId).find((t) => t.root === status.snapshot(tabId)?.cwd)
    return own ? repoDownloads(own.repo) : null
  })

  // Status-bar Jira dropdown: to-do tickets per workspace repo — by the folder's
  // own labels, else the built-in ones; a Bitbucket repo without either is
  // listed empty so its labels can be set.
  const workspaceRepos = (tabId: TabId): { root: string; remoteUrl?: string }[] => {
    const snap = status.snapshot(tabId)
    if (!snap) return []
    return [
      { root: snap.cwd, remoteUrl: snap.git?.remoteUrl },
      ...snap.extraRepos.map((r) => ({ root: r.root, remoteUrl: r.git.remoteUrl }))
    ]
  }
  ipcMain.handle('jira:todos', async (_e, tabId: TabId): Promise<JiraTodoGroup[]> => {
    const groups: JiraTodoGroup[] = []
    for (const { root, remoteUrl } of workspaceRepos(tabId)) {
      const remote = remoteUrl ? parseRemote(remoteUrl) : null
      const own = readProjectSettings(root).jiraLabels
      const labels = own ?? jiraLabelsFor(remote?.repo || basename(root))
      if (!labels) {
        if (remote?.host === 'bitbucket')
          groups.push({ root, labels: [], custom: false, todos: [], searchUrl: '' })
        continue
      }
      const { todos, error } = await fetchTodos(labels)
      groups.push({ root, labels, custom: !!own, todos, searchUrl: todoSearchUrl(labels), error })
    }
    return groups
  })
  ipcMain.handle(
    'jira:setLabels',
    (_e, tabId: TabId, root: string, labels: string[] | null): boolean => {
      if (!workspaceRepos(tabId).some((r) => r.root === root)) return false
      const clean = (labels ?? []).map((l) => l.trim()).filter(Boolean)
      return writeProjectSettings(root, { jiraLabels: clean.length ? clean : null })
    }
  )

  // Right-click on a ticket: Open / Copy are handled here, "Start branch" goes
  // back to the dropdown, which shows its progress.
  ipcMain.handle(
    'jira:ticketMenu',
    (e, key: string): Promise<'start' | null> =>
      new Promise((resolve) => {
        const win = BrowserWindow.fromWebContents(e.sender)
        if (!win || !/^[A-Z]+-\d+$/.test(key)) return resolve(null)
        Menu.buildFromTemplate([
          { label: 'Start Branch', click: () => resolve('start') },
          { type: 'separator' },
          { label: 'Open in Browser', click: () => void shell.openExternal(ticketUrl(key)) },
          { label: `Copy ${key}`, click: () => clipboard.writeText(key) }
          // on macOS the close callback can fire before the item's click
        ]).popup({ window: win, callback: () => setTimeout(() => resolve(null), 200) })
      })
  )

  ipcMain.handle(
    'jira:start',
    async (_e, tabId: TabId, root: string, key: string): Promise<StartTicketResult> => {
      const snap = status.snapshot(tabId)
      if (!snap || !isWorkspaceRoot(snap, root)) {
        return { ok: false, error: 'not a workspace folder of this tab' }
      }
      return startTicket(root, key, root === snap.cwd ? null : root)
    }
  )

  ipcMain.on('prs:contextMenu', (e, tabId: TabId, pr: PrInfo, root?: string) => {
    const targets = repoTargets(tabId)
    // root comes from the renderer — only ever act on a root we resolved here
    const target = targets.find((t) => t.root === root) ?? targets[0]
    const win = BrowserWindow.fromWebContents(e.sender)
    if (target && win) showPrContextMenu(win, target.root, target.repo, pr)
  })

  ipcMain.handle('status:snapshot', (_e, tabId: TabId) => status.snapshot(tabId))

  // Mission control: one-line "doing" snippet from the tab session's transcript
  // tail. `wanted` drops a queued Bonsai job once the tab is gone.
  ipcMain.handle('mission:ask', (_e, tabId: TabId): string | null => {
    const sessionId = status.snapshot(tabId)?.sessionId
    return sessionId ? sessionLastAsk(sessionId) : null
  })
  ipcMain.handle('mission:doing', (_e, tabId: TabId): Promise<string | null> => {
    const sessionId = status.snapshot(tabId)?.sessionId
    if (!sessionId) return Promise.resolve(null)
    return sessionDoing(sessionId, () => status.snapshot(tabId) !== null)
  })

  // ⌘F over the conversation itself: the tab's session transcript, since the
  // TUI's own history never reaches the terminal's scrollback.
  ipcMain.handle(
    'convo:search',
    (_e, tabId: TabId, query: string, includeTools?: boolean): ConvoSearchResult => {
      const sessionId = status.snapshot(tabId)?.sessionId
      if (!sessionId) return { hits: [], total: 0, searched: 0, found: false }
      return searchConversation(sessionId, query, includeTools)
    }
  )

  // Rate-limit burn forecast, from the shared sample store (see createServices).
  ipcMain.handle('rate:forecast', () => services.rate.forecast())

  ipcMain.handle('branches:recent', () => services.branches.recent())

  // Activity-hours overview: aggregate the global heartbeat log (written by
  // ~/.claude/hooks/log-activity.sh) into engaged hours per ticket per day.
  ipcMain.handle('activity:report', (_e, rangeDays: number) => buildActivityReport(rangeDays))

  // Worklog prep: the panel saves a confirmed dispatch for the assistant to post
  // via the Atlassian MCP; the log of what's already been posted drives ✓ badges.
  ipcMain.handle('worklog:savePlan', (_e, plan: WorklogPlan) => saveWorklogPlan(plan))
  ipcMain.handle('worklog:logged', () => readLoggedWorklogs())

  // Jira: read what's already booked, post new worklogs — no assistant round-trip.
  ipcMain.handle('jira:status', () => jiraStatus())
  ipcMain.handle('jira:connect', (_e, email: string, token: string) => jiraConnect(email, token))
  ipcMain.handle('jira:disconnect', () => jiraDisconnect())
  ipcMain.handle('jira:booked', (_e, rangeDays: number) => fetchBooked(rangeDays))
  // Booking a day also settles it: the window it covered is recorded so the rest
  // of that day's tracked time stops asking to be booked (only later work does).
  ipcMain.handle('jira:book', async (_e, entries: WorklogPlanEntry[]) => {
    const results = await bookWorklogs(entries)
    const done = results.filter((r) => r.ok)
    if (done.length > 0) recordCoverage(done, workSpansForDates(done.map((r) => r.date)))
    return results
  })

  // Notification volume: reflects/controls the audio-notifications plugin's live
  // scale knob (shared across all Claude sessions).
  ipcMain.handle('volume:get', () => getVolume())
  ipcMain.handle('volume:set', (_e, op: VolumeOp) => setVolume(op))

  // Harper's grammar engine, as raw wasm bytes. The renderer can't fetch it
  // itself — the packaged app runs from file://, where fetch is blocked — so it
  // travels over IPC and becomes a blob: URL there. Copied into resources/ by
  // postinstall (see scripts/copy-harper-wasm.mjs); missing file = no grammar.
  ipcMain.handle('grammar:wasm', () => {
    const wasm = join(__dirname, '../../resources/harper-grammar.wasm')
    try {
      return readFileSync(wasm)
    } catch {
      return null
    }
  })

  // tab/session persistence across launches
  const sessionFile = join(app.getPath('userData'), 'session.json')
  const readSession = (): PersistedSessionFile | null => {
    try {
      return JSON.parse(readFileSync(sessionFile, 'utf8')) as PersistedSessionFile
    } catch {
      return null
    }
  }
  // Every distinct previous state is snapshotted before being overwritten, so
  // a clobbered tab list (crashed instance, stray writer, future bug) is always
  // recoverable from session-backups/ — restore = copy one over session.json.
  const backupDir = join(app.getPath('userData'), 'session-backups')
  const KEEP_BACKUPS = 20
  const backupSession = (next: string): void => {
    const prev = readFileSync(sessionFile, 'utf8')
    if (prev === next) return
    mkdirSync(backupDir, { recursive: true })
    const stamp = new Date().toISOString().replace(/[:.]/g, '-')
    writeFileSync(join(backupDir, `session-${stamp}.json`), prev)
    const old = readdirSync(backupDir)
      .filter((f) => f.startsWith('session-') && f.endsWith('.json'))
      .sort()
    for (const f of old.slice(0, Math.max(0, old.length - KEEP_BACKUPS))) {
      unlinkSync(join(backupDir, f))
    }
  }
  const writeSession = (state: PersistedSessionFile): void => {
    try {
      const next = JSON.stringify(state, null, 2)
      try {
        backupSession(next)
      } catch {
        /* no previous file, or backup failed — still write the new state */
      }
      writeFileSync(sessionFile, next)
    } catch {
      /* best effort — a failed save just means no restore next launch */
    }
  }
  const loadSession = (): PersistedSessionFile | null => {
    const state = readSession()
    const tabs = windowsOf(state).flatMap((w) => w.tabs)
    // Kick off daemon warm-up for the sessions this launch is about to revive,
    // so the first tab:create doesn't have to decide against a cold daemon.
    const ids = tabs.filter((t) => t.claudeActive && t.sessionId).map((t) => t.sessionId as string)
    if (ids.length > 0) agentWarmup = warmLiveAgents(ids)
    prefetchConfigDirs(tabs.flatMap((t) => (t.cwd ? [t.cwd] : [])))
    return state
  }
  ipcMain.handle('window:boot', (e): WindowBoot => windows.boot(e.sender))
  // each window saves its own tabs; the file holds every window
  ipcMain.handle('session:save', (e, state: PersistedSession) => {
    const file = windows.saveSlice(e.sender, state)
    if (file) writeSession(file)
  })
  // synchronous variant for beforeunload, where async IPC may not finish
  ipcMain.on('session:saveSync', (e, state: PersistedSession) => {
    const file = windows.saveSlice(e.sender, state)
    if (file) writeSession(file)
    e.returnValue = true
  })

  // ---- several terminal windows ----
  ipcMain.handle('tabs:beginHandoff', (_e, tabIds: TabId[]) => windows.beginHandoff(tabIds))
  ipcMain.on('tabs:handOff', (e, handoffs: TabHandoff[], target: HandoffTarget) =>
    windows.handOff(e.sender, handoffs, target)
  )
  // a tab dragged out of its window: the ghost that follows the cursor
  ipcMain.on(
    'tabs:dragGhost',
    (_e, ghost: { title: string; color: string | null; width: number } | null) => {
      if (ghost) showDragGhost(ghost.title, ghost.color, ghost.width)
      else {
        hideDragGhost()
        windows.dragHover(null)
      }
    }
  )
  ipcMain.on('tabs:dragMove', (e, x: number, y: number) => {
    moveDragGhost(x, y)
    windows.dragHover(e.sender, x, y)
  })
  ipcMain.on('tabs:adopted', (e, tabIds: TabId[]) => windows.adopted(e.sender, tabIds))
  ipcMain.on('window:emptied', (e) => windows.emptied(e.sender))
  ipcMain.on('tabs:report', (e, tabs: MissionTab[], activeTab: TabId | null, title: string) => {
    windows.reportTabs(e.sender, tabs, activeTab, title)
    if (!activeTab) return
    ptys.promote(activeTab)
    status.stir(activeTab)
  })
  ipcMain.on('mission:open', () => services.mission.open())
  ipcMain.on('board:open', () => services.board.open())
  ipcMain.on('connections:open', () => services.connections.open())
  ipcMain.handle('mission:tabs', (): MissionTabs => windows.missionTabs())
  ipcMain.on('tabs:activateGlobal', (_e, tabId: TabId) => windows.activate(tabId))
  ipcMain.on('tabs:selectGlobal', (_e, index: number) => windows.selectGlobal(index))
  ipcMain.on('tabs:stepGlobal', (e, delta: number) => windows.stepGlobal(e.sender, delta))
  ipcMain.handle('app:settings', () => appSettings())
  ipcMain.handle('app:setSettings', (_e, patch: AppSettingsPatch) => setAppSettings(patch))
  ipcMain.handle('app:integrations', () => integrationStatus())
  ipcMain.on('notify:test', () => services.desktop.test())
  ipcMain.handle('claude:complete', (_e, req: CompletionRequest) => completeWithClaude(req))
  ipcMain.handle('claude:edit', (_e, req: EditRequest) => editWithClaude(req))
  ipcMain.on('claude:warm', (_e, task: ClaudeTask, path: string) => warmUpClaude(task, path))

  // Mission control's drift / ready-to-merge fix: move the ticket on the board,
  // after a confirmation — others watch that board too.
  ipcMain.handle('jira:move', async (e, key: string, stage: 'review' | 'deploy') => {
    const res = await confirmAndMove(BrowserWindow.fromWebContents(e.sender), key, stage)
    if (res.ok) status.refreshGitSoon()
    return res
  })
  ipcMain.on('window:new', () => windows.createFresh())
  ipcMain.on('tabs:moveToMain', (e) => {
    const main = windows.mainWindowFor(BrowserWindow.fromWebContents(e.sender))
    if (main) e.sender.send('tabs:moveActive', { kind: 'window', windowId: main.id })
  })
  ipcMain.on('window:next', () => windows.cycle())

  // Right-click on a tab. Rename and Close stay with the renderer; a move
  // comes back as its target.
  ipcMain.handle(
    'tab:contextMenu',
    (e): Promise<TabMenuChoice | null> =>
      new Promise((resolve) => {
        const win = BrowserWindow.fromWebContents(e.sender)
        if (!win) return resolve(null)
        const others = windows.choicesFor(e.sender)
        Menu.buildFromTemplate([
          { label: 'Rename…', click: () => resolve({ kind: 'rename' }) },
          { type: 'separator' },
          {
            label: 'Move to New Window',
            click: () => resolve({ kind: 'move', target: { kind: 'new' } })
          },
          ...(others.length > 0
            ? [
                {
                  label: 'Move to',
                  submenu: others.map((o) => ({
                    label: o.label,
                    click: () =>
                      resolve({ kind: 'move', target: { kind: 'window', windowId: o.windowId } })
                  }))
                }
              ]
            : []),
          { type: 'separator' },
          { label: 'Close Tab', click: () => resolve({ kind: 'close' }) }
        ]).popup({ window: win, callback: () => setTimeout(() => resolve(null), 200) })
      })
  )

  // Both file windows reach the tab's cwd plus its added directories — always
  // resolved here from the tab's own state, never passed in by a renderer.
  const rootsFor = (tabId: TabId): { cwd: string | null; addedDirs: string[] } => {
    const cwd = status.getCwd(tabId)
    return {
      cwd,
      addedDirs: cwd
        ? mergeAddedDirs(cwd, status.getAddedDirs(tabId), status.getRemovedDirs(tabId))
        : []
    }
  }
  // What the file window may reach: the tab's roots, plus the pattern list it
  // edits (which lives in userData, outside every project).
  const patternsFile = join(app.getPath('userData'), 'config-file-patterns.json')
  const docRoots = (tabId: TabId): string[] => {
    const { cwd, addedDirs } = rootsFor(tabId)
    const granted = [...(editGrants.get(tabId) ?? [])]
    return cwd ? [cwd, ...addedDirs, patternsFile, ...granted] : granted
  }

  /** /ct-edit: any file in the file window's editor; a .log in Loggy. */
  const editFile = async (tabId: TabId, arg: string): Promise<EditFileResult> => {
    const { cwd, addedDirs } = rootsFor(tabId)
    const loggy = LOGGY_PATHS.find((p) => existsSync(p))
    const plan = planEdit({ arg, roots: cwd ? [cwd, ...addedDirs] : [], loggy: !!loggy })
    const home = homedir()
    const short = (p: string): string =>
      cwd && insideAny([cwd], p)
        ? relative(cwd, p)
        : p.startsWith(home + '/')
          ? `~${p.slice(home.length)}`
          : p
    const mb = (bytes: number): string => `${Math.round(bytes / 1024 / 1024)} MB`
    switch (plan.kind) {
      case 'usage':
        return { ok: false, text: 'Usage: /ct-edit [--editor] <file[:line]>' }
      case 'missing':
        return { ok: false, text: `No such file: ${plan.path}` }
      case 'dir':
        return { ok: false, text: `${short(plan.path)} is a folder` }
      case 'tooBig':
        return {
          ok: false,
          text:
            `${short(plan.path)} is ${mb(plan.size)}, more than the editor takes (${mb(MAX_OPEN_BYTES)})` +
            (loggy
              ? `. Loggy opens it: !open -a ${shellQuote(loggy)} ${shellQuote(plan.path)}`
              : '')
        }
      case 'loggy': {
        const failed = await new Promise<string | null>((done) =>
          execFile('open', ['-a', loggy!, plan.path], (err) => done(err ? err.message : null))
        )
        return failed
          ? { ok: false, text: `Loggy didn't open ${short(plan.path)}: ${failed}` }
          : {
              ok: true,
              text: `Opened ${short(plan.path)} in Loggy (/ct-edit --editor for the editor)`
            }
      }
      case 'edit': {
        const grants = editGrants.get(tabId) ?? new Set<string>()
        grants.add(plan.path)
        editGrants.set(tabId, grants)
        openOrFocusDocsWindow(tabId, 'docs', cwd ? basename(cwd) : 'Docs', {
          path: plan.path,
          edit: true,
          line: plan.line,
          ...(plan.column ? { column: plan.column } : {})
        })
        return plan.text
          ? { ok: true, text: `Opened ${short(plan.path)}` }
          : {
              ok: true,
              warning: true,
              text: `Opened ${short(plan.path)}, but it doesn't look like text: saving it from the editor may damage it`
            }
      }
    }
  }
  ipcMain.handle('docs:editFile', (_e, tabId: TabId, arg: string) => editFile(tabId, arg))

  ipcMain.handle('docs:list', (_e, tabId: TabId) => {
    const { cwd, addedDirs } = rootsFor(tabId)
    if (!cwd) {
      return { plans: [], roadmap: null, sections: [], roots: [], config: [], patternsFile }
    }
    const config = listConfigFiles(cwd, addedDirs, patternsFile)
    return { ...listProjectDocs(cwd, addedDirs), config: config.sections, patternsFile }
  })
  ipcMain.handle('docs:tree', (_e, tabId: TabId, dir: string) => {
    return listTree(docRoots(tabId), dir)
  })
  // the file rail's colours, and what its keys and context menu do to files
  ipcMain.handle('docs:gitMarks', (_e, tabId: TabId): Promise<GitMarks> => {
    const { cwd, addedDirs } = rootsFor(tabId)
    return cwd ? gitMarks([cwd, ...addedDirs]) : Promise.resolve({ exact: {}, dirty: [] })
  })
  ipcMain.handle('docs:copyFile', (_e, tabId: TabId, path: string) => {
    return allowed(docRoots(tabId), path) ? copyFile(path) : false
  })
  ipcMain.handle('docs:paste', (_e, tabId: TabId, dir: string): Promise<PasteResult> => {
    const { cwd, addedDirs } = rootsFor(tabId)
    if (!cwd) return Promise.resolve({ ok: false, error: 'No working directory for this tab' })
    return pasteFromClipboard([cwd, ...addedDirs], dir)
  })
  ipcMain.handle('docs:quickLook', (e, tabId: TabId, path: string | null) => {
    const win = BrowserWindow.fromWebContents(e.sender)
    if (!win) return
    if (path && allowed(docRoots(tabId), path)) win.previewFile(path)
    else win.closeFilePreview()
  })
  ipcMain.handle('docs:railMenu', (e, req: RailMenuRequest) => {
    const win = BrowserWindow.fromWebContents(e.sender)
    return win ? showRailMenu(win, req) : null
  })
  // the filter box searches the whole project, not just what the rail lists —
  // a file with no extension is in neither markdown nor settings group
  ipcMain.handle('docs:find', (_e, tabId: TabId, query: string) => {
    const { cwd, addedDirs } = rootsFor(tabId)
    return cwd ? findFiles([cwd, ...addedDirs], query) : []
  })
  // typing makes each search stale before it ends; only the latest one runs on
  const latestGrep = new Map<TabId, number>()
  ipcMain.handle('docs:grep', (_e, tabId: TabId, query: string): Promise<ContentSearch> => {
    const { cwd, addedDirs } = rootsFor(tabId)
    const n = (latestGrep.get(tabId) ?? 0) + 1
    latestGrep.set(tabId, n)
    if (!cwd) return Promise.resolve({ matches: [], truncated: false, skippedLarge: 0 })
    return searchContents([cwd, ...addedDirs], query, () => latestGrep.get(tabId) !== n)
  })
  ipcMain.handle('tab:look', (_e, tabId: TabId) => looks.look(tabId))
  ipcMain.handle('tab:setColor', (_e, tabId: TabId, color: string) => looks.setColor(tabId, color))

  /** The checkpoint a turn can be undone to, matched on when the turn started. */
  const checkpointFor = (tabId: TabId, step: TurnStep): Checkpoint | null => {
    if (!step.startedAt) return step.depth === 1 ? checkpoints.latest(tabId) : null
    return checkpoints.near(tabId, Date.parse(step.startedAt))
  }

  const changesFor = async (tabId: TabId): Promise<ProjectChanges> => {
    const { cwd } = rootsFor(tabId)
    if (!cwd) return { files: [], turns: [], inRepo: false }
    const changes = await projectChanges(cwd, status.snapshot(tabId)?.sessionId ?? null)
    // only main knows which turns still have a restore point
    return {
      ...changes,
      turns: changes.turns.map((t) => ({ ...t, revertable: !!checkpointFor(tabId, t) }))
    }
  }

  // The diff window's two reads: what changed, and a file's committed side.
  ipcMain.handle('git:changes', (_e, tabId: TabId): Promise<ProjectChanges> => changesFor(tabId))
  ipcMain.handle('git:fileAtHead', async (_e, tabId: TabId, path: string) => {
    const { cwd, addedDirs } = rootsFor(tabId)
    if (!cwd || !insideAny([cwd, ...addedDirs], path)) return null
    return fileAtHead(cwd, path)
  })

  /**
   * Undo the last `depth` turns: put the checkpoint's version of the files those
   * turns wrote back. Only those files — anything else that changed since is the
   * user's own work. The renderer confirms first; this is the point of no return.
   */
  ipcMain.handle(
    'git:revertTurn',
    async (_e, tabId: TabId, depth = 1): Promise<RevertResult | null> => {
      const changes = await changesFor(tabId)
      const step = changes.turns.find((t) => t.depth === depth)
      const cp = step ? checkpointFor(tabId, step) : null
      if (!step || !cp) return null
      if (!step.files.length) return { at: cp.at, steps: [] }
      return revertFiles(cp, step.files)
    }
  )

  // A `src/main/ipc.ts:403` the terminal printed. The raw text is resolved here
  // rather than in the renderer: only main knows the tab's roots, and terminal
  // output is not a trusted source of paths.
  ipcMain.handle('file:openLink', (_e, tabId: TabId, raw: string): boolean => {
    const link = parseFileLink(raw)
    const { cwd, addedDirs } = rootsFor(tabId)
    if (!link || !cwd) return false
    const hit = resolveFileLink([cwd, ...addedDirs], link)
    if (!hit) return false
    // the window titles itself "File editor — <file> — <owner>", so the owner
    // half is the project, exactly as it is when a tab opens the window
    openOrFocusDocsWindow(tabId, 'docs', basename(cwd), { ...hit, edit: true })
    return true
  })

  ipcMain.handle('docs:read', (_e, tabId: TabId, path: string, allowOversize?: boolean) => {
    const granted = editGrants.get(tabId)?.has(path) ?? false
    return readDoc(docRoots(tabId), path, allowOversize || granted)
  })
  ipcMain.handle('docs:readImage', (_e, tabId: TabId, path: string) => {
    return readImage(docRoots(tabId), path)
  })
  ipcMain.handle('docs:open', (_e, tabId: TabId, path: string) => {
    return openDoc(docRoots(tabId), path)
  })
  ipcMain.handle('docs:reveal', (_e, tabId: TabId, path: string) => {
    return revealDoc(docRoots(tabId), path)
  })
  ipcMain.handle('docs:write', (_e, tabId: TabId, path: string, content: string) => {
    return writeDoc(docRoots(tabId), path, content)
  })
  /**
   * Create one file, asking first when it needs folders that don't exist yet —
   * `/ct-add-file research/2026/notes.md` is allowed to make the whole path, but
   * never silently. Null means the user said no; the caller leaves it at that.
   */
  const createWithFolders = async (
    win: BrowserWindow | null,
    tabId: TabId,
    wanted: string
  ): Promise<CreateDocResult | null> => {
    const { cwd, addedDirs } = rootsFor(tabId)
    if (!cwd) return { ok: false, error: 'No working directory for this tab' }
    const planned = planNewFile(cwd, wanted, addedDirs)
    if (!planned.ok) return planned
    const { path, missingDirs } = planned.plan
    if (missingDirs.length) {
      const many = missingDirs.length > 1
      const question = {
        type: 'question' as const,
        buttons: [many ? 'Create folders' : 'Create folder', 'Cancel'],
        defaultId: 0,
        cancelId: 1,
        message: `Create ${many ? 'folders' : 'the folder'} ${missingDirs.map((d) => `“${d}”`).join(', ')}?`,
        detail: `${basename(path)} goes in a folder that doesn't exist yet.`
      }
      const answer = win
        ? await dialog.showMessageBox(win, question)
        : await dialog.showMessageBox(question)
      if (answer.response !== 0) return null
    }
    return createDoc(cwd, path, addedDirs)
  }

  ipcMain.handle('docs:create', (e, tabId: TabId, path: string) =>
    createWithFolders(BrowserWindow.fromWebContents(e.sender), tabId, path)
  )
  // "New file" in the file window: the OS save dialog picks the folder and the
  // name, we create it. Null means the user cancelled — not an error to report.
  ipcMain.handle(
    'docs:newFile',
    async (e, tabId: TabId, near?: string): Promise<CreateDocResult | null> => {
      const { cwd, addedDirs } = rootsFor(tabId)
      if (!cwd) return { ok: false, error: 'No working directory for this tab' }
      const options = {
        title: 'New file',
        buttonLabel: 'Create',
        defaultPath: newFileStartPath(cwd, addedDirs, near),
        properties: ['createDirectory' as const, 'showOverwriteConfirmation' as const]
      }
      const win = BrowserWindow.fromWebContents(e.sender)
      const picked = win
        ? await dialog.showSaveDialog(win, options)
        : await dialog.showSaveDialog(options)
      if (picked.canceled || !picked.filePath) return null
      return createWithFolders(win, tabId, picked.filePath)
    }
  )

  ipcMain.handle('completions:commands', (_e, tabId: TabId) => {
    const cwd = status.getCwd(tabId)
    return cwd ? listCommands(cwd) : []
  })

  ipcMain.handle('completions:files', (_e, tabId: TabId, query: string) => {
    const cwd = status.getCwd(tabId)
    return cwd ? searchFiles(cwd, query) : []
  })

  ipcMain.handle('completions:branches', (_e, tabId: TabId, query: string) => {
    const cwd = status.getCwd(tabId)
    return cwd ? workspaceBranchChoices(status.snapshot(tabId), cwd, listBranchRefs, query) : []
  })

  ipcMain.handle('completions:dirs', (_e, tabId: TabId, query: string) => {
    const cwd = status.getCwd(tabId)
    return cwd ? listDirs(cwd, query) : []
  })

  ipcMain.handle('completions:npmScripts', (_e, tabId: TabId, query: string) => {
    const cwd = status.getCwd(tabId)
    return cwd ? listNpmScripts(cwd, query, 30, extraDirsOf(tabId)) : []
  })

  /** The /ct-switch command, whose arg may be `repo:branch`. */
  const switchForCommand = async (
    tabId: TabId,
    arg: string
  ): Promise<{ ok: boolean; error?: string; branch?: string; repo?: string }> => {
    const cwd = status.getCwd(tabId)
    if (!cwd) return { ok: false, error: 'no working directory' }
    const target = resolveSwitchTarget(status.snapshot(tabId), cwd, arg)
    const res = await switchBranch(target.root, target.branch)
    return { ...res, branch: target.branch, repo: target.repo }
  }

  ipcMain.handle('git:switch', async (_e, tabId: TabId, branch: string, root?: string) => {
    // `root` targets one of the tab's OTHER workspace repos (branch menu);
    // only folders the status bar actually points at are allowed
    if (root && !isWorkspaceRoot(status.snapshot(tabId), root)) {
      return { ok: false, error: 'not a workspace folder of this tab' }
    }
    if (root) return switchBranch(root, branch)
    return switchForCommand(tabId, branch)
  })

  ipcMain.handle('branches:workspace', (_e, tabId: TabId) =>
    workspaceBranchGroups(status.snapshot(tabId), listBranchRefs)
  )

  ipcMain.on('screen:reply', (_e, requestId: string, rows: string[]) =>
    services.screens.resolve(requestId, rows)
  )

  ipcMain.on('pty:input', (_e, tabId: TabId, data: string) => ptys.write(tabId, data))
  ipcMain.on('pty:resize', (_e, tabId: TabId, cols: number, rows: number) =>
    ptys.resize(tabId, cols, rows)
  )
  ipcMain.on('prompt:submit', (_e, tabId: TabId, text: string, imageCount?: number) => {
    // `/add-dir` is claude's own command — we don't intercept it, but this is the
    // only place the app can observe one, so note the folder for the Settings
    // window (see added-dirs.ts for why there is no other source).
    const cwd = status.getCwd(tabId)
    if (cwd) {
      const dir = addedDirFromPrompt(text, cwd)
      if (dir && existsSync(dir)) status.addDirectory(tabId, dir)
    }
    ptys.injectPrompt(tabId, text, imageCount ?? 0)
  })

  // /ct-pickup's typeahead: my open tickets (asked once a minute), not started
  // first, then the folder's to-do list by its Jira labels
  let mine: { at: number; tickets: { key: string; summary: string; status: string }[] } = {
    at: 0,
    tickets: []
  }
  const pickupTickets = async (
    tabId: TabId
  ): Promise<{ key: string; summary: string; status: string }[]> => {
    if (Date.now() - mine.at > PICKUP_TICKETS_TTL_MS) {
      try {
        // not started, then in progress, then the ones already in review or beyond
        const rank = { todo: 0, progress: 1 } as Record<string, number>
        const tickets = mapMyJiraIssues(await fetchMyIssues('/ct-pickup'))
          .sort((a, b) => (rank[a.category] ?? 2) - (rank[b.category] ?? 2))
          .map((t) => ({ key: t.key, summary: t.summary, status: t.status }))
        mine = { at: Date.now(), tickets }
      } catch {
        // Jira not connected or out of reach: the to-do list may still answer
      }
    }
    const snap = status.snapshot(tabId)
    const cwd = snap?.cwd
    const remote = snap?.git?.remoteUrl ? parseRemote(snap.git.remoteUrl) : null
    const labels = cwd
      ? (readProjectSettings(cwd).jiraLabels ?? jiraLabelsFor(remote?.repo || basename(cwd)))
      : null
    const todos = labels ? (await fetchTodos(labels)).todos : []
    const seen = new Set(mine.tickets.map((t) => t.key))
    return [
      ...mine.tickets,
      ...todos
        .filter((t) => !seen.has(t.key))
        .map((t) => ({ key: t.key, summary: t.summary, status: 'To Do' }))
    ]
  }

  // A new tab in a worktree of `tabId`'s repo: /ct-worktree and the ⌘K palette
  const openWorktreeTab = async (
    tabId: TabId,
    target: string,
    prompt = ''
  ): Promise<{ ok: boolean; text: string }> => {
    const cwd = status.getCwd(tabId)
    if (!cwd) return { ok: false, text: 'no working directory' }
    const res = await prepareWorktreeTab(cwd, target, prompt, services.inUse)
    if (!res.ok) return { ok: false, text: res.error }
    const what = `${res.created ? 'new branch ' : ''}${res.branch}`
    const open = status.allSnapshots().find((s) => s.cwd === res.dir)
    if (open) {
      windows.activate(open.tabId)
      return { ok: true, text: `${what} is already open in a tab` }
    }
    const win = windows.windowOfTab(tabId)
    if (!win) return { ok: false, text: 'no terminal window' }
    win.webContents.send('folder:openTab', res.dir, res.launch)
    const jira = res.warnings.length ? ` — but Jira: ${res.warnings.join('; ')}` : ''
    return { ok: true, text: `Opened ${what} in a new worktree tab${jira}` }
  }

  ipcMain.handle('worktree:open', async (e, tabId: TabId, target: string) => {
    const res = await openWorktreeTab(tabId, target)
    const win = BrowserWindow.fromWebContents(e.sender)
    if (!res.ok && win) {
      void dialog.showMessageBox(win, {
        type: 'warning',
        message: `No worktree for ${target}`,
        detail: res.text
      })
    }
    return res
  })

  // the box's app commands, run or completed for the mod's slash commands
  const modCommands: ModCommandDeps = {
    cwd: (tabId) => status.getCwd(tabId),
    askClaudia: (tabId, ask) => services.hub.ask(ask, tabId),
    quietClaudia: (quiet) => services.hub.quiet(quiet),
    summonClaudia: (away) => summonClaudia(away),
    update: () => updateNow(prepareUpdateQuit),
    awakeUntil: () => {
      const until = appSettings().awakeUntil
      return until && until > Date.now() ? until : null
    },
    setAwakeUntil: (until) => void setAppSettings({ awakeUntil: until }),
    editFile: (tabId, arg) => editFile(tabId, arg),
    files: async (tabId, query) => {
      const cwd = status.getCwd(tabId)
      return cwd ? searchFiles(cwd, query) : []
    },
    // after the command's own output is drawn, so the `!` lands on an empty prompt
    type: (tabId, text) => setTimeout(() => ptys.write(tabId, text), TYPE_AFTER_COMMAND_MS),
    submit: (tabId, text) =>
      setTimeout(() => ptys.injectPrompt(tabId, text), TYPE_AFTER_COMMAND_MS),
    tickets: (tabId) => pickupTickets(tabId),
    pickup: async (tabId, key) => {
      const cwd = status.getCwd(tabId)
      return cwd ? startTicket(cwd, key, null) : { ok: false, error: 'no working directory' }
    },
    worktree: (tabId, target, prompt) => openWorktreeTab(tabId, target, prompt),
    branchNames: async (tabId, query) => {
      const cwd = status.getCwd(tabId)
      return cwd ? listBranches(cwd, query) : []
    },
    setColor: (tabId, color) => windows.sendForTab(tabId, 'tab:color', tabId, color),
    createFile: (tabId, path) => createWithFolders(windows.windowOfTab(tabId), tabId, path),
    openInEditor: (tabId, path) => {
      const cwd = status.getCwd(tabId)
      openOrFocusDocsWindow(tabId, 'docs', cwd ? basename(cwd) : 'Docs', { path, edit: true })
    },
    switchBranch: (tabId, arg) => switchForCommand(tabId, arg),
    removeDir: (tabId, arg) => removeExtraDir(tabId, arg),
    npmScripts: async (tabId, query) => {
      const cwd = status.getCwd(tabId)
      return cwd ? listNpmScripts(cwd, query, 30, extraDirsOf(tabId)) : []
    },
    branches: async (tabId, query) => {
      const cwd = status.getCwd(tabId)
      return cwd ? workspaceBranchChoices(status.snapshot(tabId), cwd, listBranchRefs, query) : []
    },
    dirs: async (tabId, query) => {
      const cwd = status.getCwd(tabId)
      return cwd ? listDirs(cwd, query) : []
    },
    extraDirs: (tabId) => extraDirsOf(tabId)
  }
  const text = (v: unknown): string => (typeof v === 'string' ? v : '')
  const modRequest = status.onModRequest
  status.onModRequest = async (tabId, action, body) => {
    if (action === 'commands') return { commands: MOD_COMMANDS }
    if (action === 'name') {
      return {
        text: services.naming.fromSession(tabId, text(body.session_id) || null, text(body.name))
      }
    }
    if (action === 'command')
      return runModCommand(modCommands, tabId, text(body.name), text(body.args))
    if (action === 'complete') {
      const suggestions = await completeModCommand(
        modCommands,
        tabId,
        text(body.name),
        text(body.query)
      )
      return { suggestions }
    }
    return modRequest(tabId, action, body)
  }

  return {
    loadSession,
    writeSession,
    disposeTabs: async (tabIds) => {
      tabIds.forEach(services.stopMoved)
      await disposeAll(tabIds, tabResources)
    },
    resendStatus: (tabId) => {
      const snap = status.snapshot(tabId)
      if (snap) windows.sendForTab(tabId, 'status:update', snap)
    }
  }
}
