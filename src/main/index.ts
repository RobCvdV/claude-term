import { isSetCopy, setOf } from './worktree-set'
import { expectTabs } from './worktree-claim'
import { app, shell, BrowserWindow, dialog, ipcMain } from 'electron'
import { join } from 'path'
import { existsSync, readFileSync, writeFileSync } from 'fs'
import { electronApp, optimizer, is } from '@electron-toolkit/utils'
import icon from '../../resources/icon.png?asset'
import { createServices, registerIpc, type IpcHandles } from './ipc'
import { ensureActivityHook } from './activity-hook-install'
import { migrateLegacyLog } from './activity-log'
import { loginShellEnv } from './shell-env'
import { findOwnBackgroundAgents, stopBackgroundAgent, type LiveAgent } from './agents'
import { setupUpdater, installUpdate, checkForUpdatesInteractive, pendingUpdate } from './updater'
import { installAppMenu, installCycleKey, installPanelKeys, installZoomKeys } from './menu'
import { TerminalWindows } from './terminal-windows'
import { PresenceTracker } from './presence'
import { windowsOf } from './window-order'
import { appSettings, onAppSettings } from './app-settings'
import type { TabLaunch, TicketStatus, WindowBounds, WorkItem } from '../shared/types'
import { closeAllDocsWindows } from './docs-window'
import { CiPoller } from './ci-status'
import { recentlyMovedByUs, setTicketFetcher } from './ticket-status'
import { ReviewQueue } from './review-queue'
import { WorkBoard } from './work-board'
import { CommanderBoardClient } from './commander-board'
import { commanderTicketStatus } from './commander-board-data'
import { boardDigest, boardItems } from './companion/board-digest'
import { isWorktree } from './work-start'
import { BoardWatch } from './board-watch'
import { startFromCard } from './card-session'
import { worktreeMenu } from './worktree-remove'
import {
  folderBusy,
  freshWorktree,
  idleFolders,
  headOf,
  reuseTab,
  toMainBranch,
  type ReuseDeps
} from './new-work'
import { confirmAndMove, mergeFromCard, type ActionResult } from './board-actions'
import { boardDrift, inView, sessionFor } from '../shared/work-board'
import { stopCompletionWorkers } from './claude-complete'
import { fetchTicketStatus } from './jira-client'
import { setJiraRelay } from './jira-relay'
import { McpRelay } from './mcp-relay'
import { launchRelaySession } from './relay-session'
import { bringForward, inBackground, keepBackgroundRendering, showWindow } from './background-mode'
import { tellClaudia } from './claudia'
import { projectOf } from './project-of'
import { frametopRoom } from './frametop'
import { E2ePoller } from './e2e-status'

// userData isolation (session.json, zdotdir, forwarder). Must happen before
// anything reads app.getPath('userData').
//
// A dev (`npm run dev`) or CDP-instrumented run must NEVER share the packaged
// app's profile: package name and productName are both "claude-term", so the
// default userData is the same dir, and a test instance quitting would clobber
// the real session.json tab list (happened 2026-07-21). Precedence:
//   1. CLAUDE_TERM_USER_DATA_DIR — explicit override for E2E fixtures
//   2. unpackaged (dev) run      → claude-term-dev
//   3. packaged but CDP debug port requested → claude-term-debug
if (process.env['CLAUDE_TERM_USER_DATA_DIR']) {
  app.setPath('userData', process.env['CLAUDE_TERM_USER_DATA_DIR'] as string)
} else if (!app.isPackaged) {
  // its own name too, so it can't read the installed app's Keychain entries
  app.setName('claude-term DEV')
  app.setPath('userData', join(app.getPath('appData'), 'claude-term-dev'))
} else if (
  process.env['CLAUDE_TERM_DEBUG_PORT'] ||
  process.argv.some((a) => a.startsWith('--remote-debugging-port'))
) {
  app.setPath('userData', join(app.getPath('appData'), 'claude-term-debug'))
}

// One instance per profile: a second instance sharing this userData dir would
// race the first on session.json (and the two would cross-talk on ports).
// Dev/debug/E2E runs use their own dirs (above), so they coexist with the
// packaged app — this only stops true duplicates of the same profile.
if (!app.requestSingleInstanceLock()) {
  app.quit()
}
app.on('second-instance', () => {
  const win = windows.focusedOrPrimary()
  if (win) bringForward(win)
})

const windows = new TerminalWindows()
const services = createServices(windows)
/** the windows around you in VR; null anywhere but on a Steam Frame's Frametop desktop */
const room = frametopRoom()
/** the focused terminal window, else the main one — for dialogs and menu actions */
const frontWindow = (): BrowserWindow | null => windows.focusedOrPrimary()

// Live CI state per repo+branch (Jenkins / Actions / CircleCI) — polls only
// while the window is actually on screen; results ride status:update.
const ciPoller = new CiPoller(
  () => services.status.allSnapshots(),
  (tabId, root, ci) =>
    root === null ? services.status.setCi(tabId, ci) : services.status.setRepoCi(tabId, root, ci),
  () => windows.anyVisible(),
  () => appSettings().ciPolling
)

// E2E runs on AWS Device Farm, per test group; same switch and rhythm as CI
const e2ePoller = new E2ePoller(
  () => services.status.allSnapshots(),
  (tabId, root, runs) => services.status.setE2e(tabId, root, runs),
  () => windows.anyVisible(),
  () => appSettings().ciPolling
)

// AI Commander's local board (`mxam serve --board`), when it runs on this Mac
const commander = new CommanderBoardClient()

// lookups on Claude Code's own sign-in, through a hidden session
const relay = new McpRelay({
  launch: launchRelaySession,
  onChange: (view) => {
    services.connections.send('relay:view', view)
    windows.broadcast('relay:status', relay.status())
  }
})
relay.setEnabled(appSettings().claudeRelay)
setJiraRelay(relay)
onAppSettings((s) => relay.setEnabled(s.claudeRelay))

// a tab's ticket: AI Commander's board first, then Jira — opt-in, as falling back
// to the Jira token can raise a keychain prompt
let ticketsOn = appSettings().jiraTicketStatus
const lookUpTicket = async (key: string): Promise<TicketStatus | null> => {
  // a ticket we just moved: past both caches, so the pill shows where it went
  const moved = recentlyMovedByUs(key)
  if (moved && ticketsOn) return fetchTicketStatus(key)
  const known = await commander.get({ maxAgeMs: 120_000, fresh: moved })
  const status = known && commanderTicketStatus(known, key)
  if (status) return status
  return ticketsOn ? fetchTicketStatus(key) : null
}
setTicketFetcher(lookUpTicket)
onAppSettings((s) => {
  if (s.jiraTicketStatus === ticketsOn) return
  ticketsOn = s.jiraTicketStatus
  setTicketFetcher(lookUpTicket)
})

// PRs waiting on my review, for Mission control (and a notification when one turns up)
const reviews = new ReviewQueue(
  () => services.status.allSnapshots(),
  () => windows.anyVisible(),
  () => appSettings().reviewQueue,
  (items, added) => {
    windows.broadcast('reviews:update', items)
    services.sendPanels('reviews:update', items)
    board.rejoin()
    for (const pr of added) {
      services.desktop.notify({
        kind: 'reviewRequested',
        key: pr.url,
        title: `Review requested: ${pr.repo.split('/').pop()} #${pr.number}`,
        body: `${pr.title}${pr.author ? ` — ${pr.author}` : ''}`,
        url: pr.url
      })
    }
  }
)

// notifications for open work no tab watches
const boardWatch = new BoardWatch((n) => services.desktop.notify(n), recentlyMovedByUs)

// my open work across Jira, Bitbucket and GitHub, for the Work board
const board = new WorkBoard({
  contexts: () => appSettings().workContexts,
  reviews: () => reviews.list(),
  snapshots: () => services.status.allSnapshots(),
  heldBy: (dir) => !!services.guard.holderFor([dir]),
  history: () => services.branches.recent(200),
  isOpen: () => services.board.isOpen(),
  watching: () => appSettings().boardWatch,
  onChange: (state) => services.board.send('board:update', state),
  onSwept: (items) => boardWatch.observe(items, services.status.allSnapshots()),
  commander: (fresh) => commander.get({ maxAgeMs: 60_000, fresh })
})

// /ct-claudia-board: what needs you, at most a minute old
// Claudia hears only of what the board shows: not another context, a hidden kind or handed-off work
const viewed = async (): Promise<WorkItem[]> =>
  (await board.current(60_000)).items.filter((item) => inView(item, appSettings().board))

services.hub.boardDigest = async () => boardDigest(await viewed(), services.status.allSnapshots())

// opt-in Chrome DevTools Protocol endpoint for scripted E2E checks; inert
// unless the env var is set, so normal runs are unaffected. Must be set before
// the app is ready.
if (process.env['CLAUDE_TERM_DEBUG_PORT']) {
  app.commandLine.appendSwitch('remote-debugging-port', process.env['CLAUDE_TERM_DEBUG_PORT'])
}

// no dock icon and no activation on launch: a background run never comes forward
if (inBackground && process.platform === 'darwin') app.setActivationPolicy('accessory')
keepBackgroundRendering()

app.on('browser-window-created', (_event, win) => {
  installZoomKeys(win)
  installCycleKey(win, () => windows.cycle())
  installPanelKeys(win, {
    mission: () => services.mission.open(),
    board: () => services.board.open()
  })
})

function makeWindow(bounds: WindowBounds | undefined): BrowserWindow {
  const win = new BrowserWindow({
    width: 1200,
    height: 800,
    ...bounds,
    show: false,
    // without a ⌘ key or an app menu, the menu bar is how you reach things
    autoHideMenuBar: process.platform !== 'linux',
    titleBarStyle: process.platform === 'darwin' ? 'hiddenInset' : 'default',
    ...(process.platform === 'linux' ? { icon } : {}),
    webPreferences: {
      preload: join(__dirname, '../preload/index.js'),
      sandbox: true,
      contextIsolation: true
    }
  })

  win.on('ready-to-show', () => showWindow(win))

  win.webContents.setWindowOpenHandler((details) => {
    shell.openExternal(details.url)
    return { action: 'deny' }
  })

  if (is.dev && process.env['ELECTRON_RENDERER_URL']) {
    win.loadURL(process.env['ELECTRON_RENDERER_URL'])
  } else {
    win.loadFile(join(__dirname, '../renderer/index.html'))
  }
  return win
}

/** The windows of the saved session; a dev build or a dev cwd override opens just one fresh tab. */
function openStartupWindows(saved: ReturnType<IpcHandles['loadSession']>): void {
  const cwd = process.env.CLAUDE_TERM_DEFAULT_CWD ?? null
  const rehearsing = !!process.env.CLAUDE_TERM_REHEARSE_UPDATE
  const restore =
    !rehearsing && (cwd || !app.isPackaged) ? [] : windowsOf(saved).filter((w) => w.tabs.length > 0)
  if (restore.length === 0) {
    windows.create({ mode: 'fresh', cwd })
    return
  }
  expectTabs(restore.flatMap((w) => w.tabs.flatMap((t) => [t.cwd, ...(t.addedDirs ?? [])])))
  for (const w of restore) {
    windows.create(
      { mode: 'restore', session: { tabs: w.tabs, activeIndex: w.activeIndex } },
      w.bounds
    )
  }
}

app.whenReady().then(async () => {
  electronApp.setAppUserModelId('nl.mendrix.claude-term')

  app.on('browser-window-created', (_, window) => {
    optimizer.watchWindowShortcuts(window)
  })

  // Awaited: it carries CLAUDE_CONFIG_DIR, which session restore reads.
  await loginShellEnv()

  await services.status.start()
  // Reuse the port a paired phone already knows, so reconnecting doesn't need
  // the QR again. Same trick as status-endpoint.json.
  await startCompanion()
  const ipc = registerIpc(services, windows, () => prepareUpdateQuit())
  // whoever sends this can't answer a dialog, and may kill us when we wait for one
  process.on('SIGTERM', () => {
    void prepareUpdateQuit(async () => true).then((go) => go && app.quit())
  })
  windows.hooks = {
    make: makeWindow,
    disposeTabs: ipc.disposeTabs,
    resendStatus: ipc.resendStatus,
    persist: ipc.writeSession,
    // detached docs/settings windows would otherwise keep the app alive after
    // the last terminal window is gone (window-all-closed never fires)
    allClosed: () => {
      closeAllDocsWindows()
      services.mission.closeForQuit()
      services.board.closeForQuit()
      services.connections.closeForQuit()
    },
    ...(room
      ? { projectOf, folderOf: (tabId: string) => services.status.getCwd(tabId) ?? null }
      : {})
  }
  if (room) {
    // Claudia came, or went
    services.hub.onAssistants = () => void room.settle()
    // windows open a few at a time, at launch above all: placed together
    let settling: NodeJS.Timeout | undefined
    app.on('browser-window-created', () => {
      clearTimeout(settling)
      settling = setTimeout(() => void room.settle().then((s) => console.log('[room]', s)), 1_500)
    })
  }
  const presence = new PresenceTracker({
    where: () => windows.focusedTab(),
    send: (p) => services.hub.setPresence(p)
  })
  windows.onPresence = () => presence.changed()
  ipcMain.on('presence:typed', (e) => {
    const tabId = windows.activeTabOf(e.sender)
    if (tabId) presence.typed(tabId)
  })
  windows.onTabsChanged = () => {
    services.sendPanels('mission:tabs', windows.missionTabs())
    services.hub.publishSessions()
  }
  onAppSettings((s) => {
    windows.broadcast('app:settingsChanged', s)
    services.sendPanels('app:settingsChanged', s)
  })
  ipcMain.handle('update:pending', () => pendingUpdate())
  ipcMain.handle('reviews:list', () => reviews.list())
  ipcMain.handle('relay:status', () => relay.status())
  ipcMain.handle('relay:view', () => relay.view())
  ipcMain.handle('relay:answer', (_e, id: number) => relay.answer(id))
  ipcMain.on('relay:restart', () => relay.restart())
  ipcMain.handle('board:state', () => board.get())
  ipcMain.on('board:refresh', () => board.refresh())
  // the item and PR are looked up here: act only on what the board itself fetched
  const boardItem = (id: string): WorkItem | undefined => board.get().items.find((i) => i.id === id)
  const cardDeps = {
    item: boardItem,
    snapshots: () => services.status.allSnapshots(),
    windows,
    ptys: services.ptys,
    status: services.status,
    refresh: () => board.refresh(),
    heldBy: (folder: string) => heldBy(folder),
    inUse: services.inUse
  }
  // an assistant can't answer the clash dialog: it hears why instead
  const heldBy = (folder: string): string | null => {
    const holder = services.guard.holderFor([folder])
    return holder ? `"${holder.name}" already works in ${holder.folder}` : null
  }
  /** A session found by search: its tab when it is open, else resumed in a new one. */
  const openSession = async (
    sessionId: string,
    prompt?: string
  ): Promise<{ ok: true; folder: string | null } | { ok: false; error: string }> => {
    const live = services.status
      .allSnapshots()
      .find((s) => s.claudeActive && s.sessionId === sessionId)
    if (live) {
      windows.activate(live.tabId)
      if (prompt) services.queue.submit(live.tabId, prompt)
      return { ok: true, folder: live.cwd }
    }
    const folder = services.sessionIndex.get(sessionId)?.folders[0]
    if (!folder) return { ok: false, error: 'no such session' }
    if (!existsSync(folder)) return { ok: false, error: `its folder ${folder} is gone` }
    const busy = heldBy(folder)
    if (busy) return { ok: false, error: busy }
    const win = windows.focusedOrPrimary()
    if (!win) return { ok: false, error: 'no terminal window' }
    bringForward(win)
    windows.openTab(win, folder, prompt ? { prompt } : undefined, sessionId)
    return { ok: true, folder }
  }
  const reuseDeps: ReuseDeps = {
    snapshots: () => services.status.allSnapshots(),
    toMain: toMainBranch,
    restart: async (tabId, prompt) => {
      services.status.markRestarted(tabId)
      await services.ptys.restart(tabId, prompt ? { prompt } : { claude: true })
    },
    activate: (tabId) => windows.activate(tabId)
  }
  services.hub.assistant = {
    board: async () =>
      boardItems(await viewed(), services.status.allSnapshots(), (tabId) =>
        services.sessionClock.idleSince(tabId)
      ),
    projects: async () => {
      const clones = (await board.localClones()).filter(
        (r) => existsSync(r.root) && !isSetCopy(r.root)
      )
      const idle = await idleFolders(clones, services.status.allSnapshots(), heldBy)
      return clones.map((r) => ({
        folder: r.root,
        repo: `${r.ref.owner}/${r.ref.repo}`,
        worktree: isWorktree(r.root),
        idle: idle.has(r.root)
      }))
    },
    open: async ({ folder, itemId, sessionId, reuseTabId, prompt }) => {
      const win = windows.focusedOrPrimary()
      if (sessionId) return openSession(sessionId, prompt)
      if (reuseTabId) return reuseTab(reuseDeps, reuseTabId, prompt)
      if (itemId) {
        const item = boardItem(itemId)
        if (!item) return { ok: false, error: 'that card is no longer on the board' }
        // a session already works on it: the job goes there
        const session = sessionFor(item, services.status.allSnapshots())
        if (session?.claudeActive && prompt) {
          services.queue.submit(session.tabId, prompt)
          return { ok: true, folder: session.cwd }
        }
        const res = await startFromCard(cardDeps, win, itemId, 'auto', prompt)
        return res.ok
          ? { ok: true, folder: res.folder ?? null, worktree: res.worktree }
          : { ok: false, error: res.error ?? 'not started' }
      }
      // only where sessions already work: a known clone, or an open tab's folder
      const known = new Set([
        ...(await board.localClones()).map((r) => r.root),
        ...services.status.allSnapshots().map((s) => s.cwd)
      ])
      if (!folder || !known.has(folder)) return { ok: false, error: 'not a known project folder' }
      if (!win) return { ok: false, error: 'no terminal window' }
      // new work never mixes into a checkout another session's work sits in
      const busy =
        folderBusy(folder, services.status.allSnapshots(), await headOf(folder), heldBy(folder)) ??
        (setOf(folder) ? 'a worktree is made ready as a whole first' : null)
      let dir = folder
      let launch: TabLaunch = { prompt }
      let worktree = false
      if (busy) {
        const wt = await freshWorktree(folder, busy, services.inUse)
        if (!wt.ok) return { ok: false, error: `${busy}; no worktree: ${wt.error}` }
        dir = wt.dir
        worktree = !wt.reused
        launch = { prompt: [prompt, wt.note].filter(Boolean).join('\n\n'), setup: wt.setup }
      }
      bringForward(win)
      windows.openTab(win, dir, launch)
      return { ok: true, folder: dir, worktree }
    }
  }
  ipcMain.on('board:replan', () => board.replan())
  ipcMain.handle('board:worktrees', (e) =>
    worktreeMenu(BrowserWindow.fromWebContents(e.sender), {
      worktreesNow: () => board.worktreesNow(),
      worktreeNow: (root) => board.worktreeNow(root),
      replan: () => board.replan()
    })
  )
  ipcMain.handle('board:start', (e, itemId: string, pick: boolean) =>
    startFromCard(cardDeps, BrowserWindow.fromWebContents(e.sender), itemId, pick)
  )
  const thenRefresh = (res: ActionResult): ActionResult => {
    if (res.ok) board.refresh()
    return res
  }
  ipcMain.handle('board:merge', async (e, itemId: string, prUrl: string) => {
    const item = boardItem(itemId)
    const pr = item?.prs.find((p) => p.url === prUrl)
    if (!item || !pr) return { ok: false, error: 'that PR is no longer on the board' }
    return thenRefresh(await mergeFromCard(BrowserWindow.fromWebContents(e.sender), item, pr))
  })
  ipcMain.handle('board:move', async (e, itemId: string) => {
    const item = boardItem(itemId)
    const drift = item && boardDrift(item)
    if (!item?.ticket || !drift) return { ok: false, error: 'nothing to move' }
    const win = BrowserWindow.fromWebContents(e.sender)
    return thenRefresh(await confirmAndMove(win, item.ticket.key, drift.moveTo))
  })
  let contexts = JSON.stringify(appSettings().workContexts)
  onAppSettings((s) => {
    if (JSON.stringify(s.workContexts) === contexts) return
    contexts = JSON.stringify(s.workContexts)
    board.refresh()
  })
  let reviewsOn = appSettings().reviewQueue
  onAppSettings((s) => {
    if (s.reviewQueue !== reviewsOn) reviews.refresh()
    reviewsOn = s.reviewQueue
  })
  openStartupWindows(ipc.loadSession())
  services.mission.restore()
  services.board.restore()
  services.connections.restore()
  ciPoller.start()
  e2ePoller.start()
  reviews.start()
  board.start()

  // Background auto-update: check on launch + daily, download silently, and let
  // the user install on their say-so (renderer pill → 'update:install'). The
  // install quits + relaunches; the normal session restore reopens the tabs and
  // resumes/reattaches their Claude sessions.
  setupUpdater((version) => windows.broadcast('update:downloaded', version))
  ipcMain.handle('update:install', async () => {
    // a dev build has nothing to install: rehearse the restart up to the quit
    if (!app.isPackaged && process.env.CLAUDE_TERM_REHEARSE_UPDATE) {
      const go = await prepareUpdateQuit()
      if (go) app.quit()
      return go
    }
    return installUpdate(frontWindow, prepareUpdateQuit)
  })

  // Native menu with a manual "Check for Updates…" item (app menu on macOS,
  // Help menu elsewhere) alongside the standard Edit/View/Window roles.
  installAppMenu(
    () => void checkForUpdatesInteractive(frontWindow, prepareUpdateQuit),
    (section) => frontWindow()?.webContents.send('help:show', section),
    {
      newWindow: () => windows.createFresh(),
      nextWindow: () => windows.cycle(),
      moveTabToNewWindow: () => frontWindow()?.webContents.send('tabs:moveActive', { kind: 'new' }),
      moveTabToMainWindow: () => {
        const front = frontWindow()
        const main = windows.mainWindowFor(front)
        if (front && main) {
          front.webContents.send('tabs:moveActive', { kind: 'window', windowId: main.id })
        }
      }
    },
    () => frontWindow()?.webContents.send('settings:show'),
    process.platform === 'win32'
      ? null
      : {
          summon: () => void tellClaudia(false),
          dismiss: () => void tellClaudia(true)
        },
    {
      palette: () => frontWindow()?.webContents.send('palette:show'),
      mission: () => services.mission.open(),
      board: () => services.board.open(),
      ...(room ? { arrange: () => void room.arrange() } : {})
    }
  )

  // First-run: offer to install the global activity-logging hook (feeds the
  // 🕐 Activity hours view). Idempotent + merge-only; never blocks startup.
  void ensureActivityHook(frontWindow).then(() => {
    if (app.isPackaged) migrateLegacyLog().catch(() => {})
  })

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) windows.createFresh()
  })
})

// Set when quitting to install an update: the user already consented via the
// update prompt, so skip the normal "quit?" / background-agent dialogs and let
// the quit proceed straight into the installer. Shutdown is awaited *before*
// autoUpdater.quitAndInstall — its quit must not be preventDefault'ed, or the
// staged install can be dropped.
let updateQuit = false
/** Resolves whether the restart may go on: false when the developer chose to wait. */
async function prepareUpdateQuit(confirm = confirmCutOff): Promise<boolean> {
  if (!(await services.handOver(confirm))) return false
  updateQuit = true
  windows.quitting = true
  await shutdown()
  return true
}

/** Some sessions can't go on through the restart: cut them off, or wait? */
async function confirmCutOff(stuck: { name: string; reason: string }[]): Promise<boolean> {
  const rehearsal = process.env.CLAUDE_TERM_REHEARSE_UPDATE
  if (rehearsal) {
    console.warn('sessions that would be cut off:', JSON.stringify(stuck))
    return rehearsal === 'anyway'
  }
  const n = stuck.length
  const opts: Electron.MessageBoxOptions = {
    type: 'warning',
    buttons: ['Restart Anyway', 'Later'],
    defaultId: 1,
    cancelId: 1,
    message: `${n} session${n > 1 ? 's' : ''} can't keep working through the restart.`,
    detail:
      stuck.map((s) => `• ${s.name}: ${s.reason}`).join('\n') +
      `\n\n“Restart Anyway” stops ${n > 1 ? 'them' : 'it'}; after the restart ` +
      `${n > 1 ? 'they pick up' : 'it picks up'} where ${n > 1 ? 'they' : 'it'} left off.`
  }
  const win = frontWindow()
  const { response } = await (win ? dialog.showMessageBox(win, opts) : dialog.showMessageBox(opts))
  return response === 0
}

let quitConfirmed = false
// a quit can still be cancelled at before-quit; by will-quit it is final
app.on('will-quit', () => {
  relay.stop()
  stopCompletionWorkers()
  services.sessionIndex.flush()
})

app.on('before-quit', (e) => {
  if (quitConfirmed || updateQuit) return
  // No window (closed before quit) or no Claude session ever ran → nothing to
  // ask, but the ptys still need draining before the quit may proceed.
  if (
    windows.count() === 0 ||
    (services.status.activeClaudeCount() === 0 && services.status.seenSessionIds().length === 0)
  ) {
    e.preventDefault()
    finishQuit()
    return
  }
  // Otherwise defer: we may need to look up daemon background agents (async).
  e.preventDefault()
  void confirmQuit()
})

function finishQuit(stopAgents: LiveAgent[] = []): void {
  quitConfirmed = true
  windows.quitting = true
  // Stop our daemon background agents (best-effort) alongside shutdown.
  const stop = Promise.all(stopAgents.map((a) => stopBackgroundAgent(a.id ?? a.sessionId)))
  void Promise.allSettled([shutdown(), stop]).then(() => app.quit())
}

async function confirmQuit(): Promise<void> {
  const win = frontWindow()
  if (!win) return finishQuit()

  // Background agents dispatched from our tabs keep running after we quit (they
  // live under the Claude daemon, not our PTYs). Offer to stop them or leave
  // them (they re-attach on next launch).
  let ownAgents: LiveAgent[] = []
  try {
    ownAgents = await findOwnBackgroundAgents(services.status.seenSessionIds())
  } catch {
    /* best effort — treat as none */
  }
  if (windows.count() === 0) return

  if (ownAgents.length > 0) {
    const n = ownAgents.length
    const choice = dialog.showMessageBoxSync(win, {
      type: 'warning',
      buttons: ['Cancel', 'Kill everything', 'Quit, leave running'],
      defaultId: 2,
      cancelId: 0,
      message: `${n} background agent${n > 1 ? 's are' : ' is'} running independently of claude-term.`,
      detail:
        '“Kill everything” stops them now (their conversations are kept — resume later). ' +
        '“Quit, leave running” lets them keep working; they re-attach next launch.'
    })
    if (choice === 0) return // Cancel: stay open, keep everything running
    finishQuit(choice === 1 ? ownAgents : [])
    return
  }

  // No daemon agents — just the tabs' own sessions, which stop on quit but
  // resume from transcript next launch. Confirm (busy sessions guarded harder).
  const activeCount = services.status.activeClaudeCount()
  if (activeCount === 0) return finishQuit()
  const busyN = services.status.busyCount()
  const busy = busyN > 0
  const choice = dialog.showMessageBoxSync(win, {
    type: busy ? 'warning' : 'question',
    buttons: busy ? ['Quit anyway', 'Keep working'] : ['Quit', 'Cancel'],
    defaultId: busy ? 1 : 0,
    cancelId: 1,
    message: busy
      ? `${busyN} Claude session${busyN > 1 ? 's are' : ' is'} still working. Quit anyway?`
      : 'Quit claude-term?',
    detail: busy
      ? "Quitting stops the current turn — that unfinished work is lost, but the conversation resumes next launch. Choose “Keep working” to leave the app open until it's done."
      : `${activeCount} Claude session${activeCount > 1 ? 's' : ''} will close and resume next launch.`
  })
  if (choice === 0) finishQuit()
}

// Kill the ptys and wait for node-pty to deliver their exit callbacks before
// the quit proceeds: an exit callback landing during Node teardown aborts the
// process (SIGABRT in pty.node's ThreadSafeFunction). Idempotent — the quit
// path can be entered more than once (window close + ⌘Q, update install).
let shutdownDone: Promise<void> | null = null
const companionPortFile = (): string => join(app.getPath('userData'), 'companion-endpoint.json')

/** Reuse the port a paired phone already knows, so reconnecting needs no new QR. */
async function startCompanion(): Promise<void> {
  let preferred = 0
  try {
    const raw = JSON.parse(readFileSync(companionPortFile(), 'utf8')) as { port?: unknown }
    if (typeof raw.port === 'number') preferred = raw.port
  } catch {
    /* first run */
  }
  try {
    await services.companion.start(preferred)
  } catch (err) {
    // A companion transport that won't bind must not stop the app from opening.
    console.error('[companion] could not start:', err)
    return
  }
  if (services.companion.port !== preferred) {
    try {
      writeFileSync(companionPortFile(), JSON.stringify({ port: services.companion.port }))
    } catch {
      /* best effort */
    }
  }
}

function shutdown(): Promise<void> {
  shutdownDone ??= (async () => {
    ciPoller.stop()
    e2ePoller.stop()
    // Hand every held prompt back to its session before anything else: a parked
    // hook waits on us for minutes, and a session killed mid-wait would sit
    // there with a dialog nobody answered.
    services.parked.releaseAll('shutdown')
    services.hub.stop()
    // a screen only exists in a window that is about to be gone
    services.screens.abandonAll()
    services.companion.stop()
    services.releaseSleepBlocker()
    for (const { sessionId, saved } of services.status.attachedWork()) {
      services.sessionIndex.saveRunning(sessionId, saved, Date.now())
    }
    // Freeze *first*: killing the PTYs makes every tab report its Claude session
    // gone, and those updates would otherwise reach the renderer before its final
    // save — persisting live conversations as "no session" (see StatusServer.freeze).
    services.status.freeze()
    await services.ptys.disposeAll()
    services.status.stop()
    // release the refs pinning this run's turn checkpoints — they are a
    // session's undo history, not something to leave behind in the repo
    services.checkpoints.forgetAll()
  })()
  return shutdownDone
}

app.on('window-all-closed', () => {
  app.quit()
})
