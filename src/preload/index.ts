import { contextBridge, ipcRenderer, webUtils } from 'electron'
import type { RelayStatus, RelayView } from '../shared/relay'
import type {
  CloseAnswer,
  TabLaunch,
  CompanionInfo,
  PairingInfo,
  ActivityReport,
  BookedWorklog,
  BookResult,
  BranchChoice,
  BranchGroup,
  BranchHistoryEntry,
  BranchSwitchResult,
  ConvoSearchResult,
  CreateDocResult,
  EditFileResult,
  DocGroup,
  DocTarget,
  GitMarks,
  HelpSection,
  JiraStatus,
  JiraTodoGroup,
  LoggedWorklog,
  NpmScript,
  PasteResult,
  PersistedSession,
  PrGroup,
  PrInfo,
  ProjectChanges,
  ProjectDocs,
  RailAction,
  RailMenuRequest,
  RateForecast,
  RepoDownloads,
  RevertResult,
  StartTicketResult,
  SlashCommand,
  TabId,
  TreeNode,
  ContentSearch,
  MissionTab,
  MissionTabs,
  TabInfo,
  WorkBoardState,
  TabStatus,
  VolumeOp,
  VolumeState,
  WorklogPlan,
  WorklogPlanEntry,
  AppSettings,
  AppSettingsPatch,
  ClaudeTask,
  CompletionRequest,
  EditRequest,
  CompletionResult,
  IntegrationStatus,
  ReviewItem,
  HandoffTarget,
  TabHandoff,
  TabMenuChoice,
  WindowBoot
} from '../shared/types'
import type { FolderChip } from '../shared/status-folders'
import type { TabLook } from '../shared/project-colors'
import type { SessionMatch } from 'claude-term-protocol'

export interface ClaudeTermApi {
  /** the OS this is running on ('darwin', 'win32', 'linux') — for wording that
   *  has to name the file manager */
  platform: string
  /** what this terminal window shows as it starts (restore / fresh / adopt) */
  boot(): Promise<WindowBoot>
  createTab(
    cwd?: string,
    resume?: string,
    addedDirs?: string[],
    removedDirs?: string[],
    /** a setup command, then claude with this first prompt (with `resume`: sent to the resumed one) */
    launch?: TabLaunch,
    /** `restore`: a saved tab comes back as it was, never asked about; `work`: as this "Work N" */
    opts?: { restore?: boolean; work?: { n: number; color?: string } }
  ): Promise<TabInfo | null>
  /** `remove`: its worktree goes too */
  closeTab(tabId: TabId, remove?: boolean): Promise<void>
  /** for a tab in a worktree, instead of asking `confirm` */
  askClose(tabId: TabId, confirm: string | null): Promise<CloseAnswer>
  /** ask again what a session blocked by another one's folder should do */
  offerFolderClash(tabId: TabId): void
  /** Drop every tab main still holds for this window. A renderer calls it as it
   *  loads: anything registered belongs to a previous load, its PTY still running. */
  resetTabs(): Promise<void>
  restartTab(tabId: TabId): Promise<void>
  /** Rename the tab's live Claude session; false when it has none. */
  renameSession(tabId: TabId, name: string): Promise<boolean>
  /** Sessions, open or ended, by name, earlier name, ticket or folder; best match first. */
  findSessions(query: string): Promise<SessionMatch[]>
  pickFolder(): Promise<string | null>
  /** a new tab in a fresh worktree of this tab's repo, on a branch or ticket */
  openWorktree(tabId: TabId, target: string): Promise<{ ok: boolean; text: string }>
  openExternal(url: string): Promise<void>
  /** reveal a folder in Finder */
  openFolder(dir: string): Promise<void>
  /** native right-click menu for a folder chip (WebStorm / VS Code / Finder / iTerm2 / new tab) */
  folderContextMenu(dir: string, tabId?: TabId): void
  /** extra folders of a tab — `/add-dir`'d or settings-sourced, removable */
  extraDirs(tabId: TabId): Promise<FolderChip[]>
  /** drop one extra folder (a path, or the name as shown) from a tab */
  removeDir(
    tabId: TabId,
    dir: string
  ): Promise<{ ok: true; dir: string } | { ok: false; error: string }>
  /** "Open in New Tab…" was picked in the folder context menu */
  onOpenFolderTab(cb: (dir: string, launch?: TabLaunch, resume?: string | null) => void): () => void
  /** /ct-color typed straight into Claude Code */
  onTabColor(cb: (tabId: TabId, color: string) => void): () => void
  /** open PRs of every workspace repo, grouped by folder (max 10 per repo) */
  listPrs(tabId: TabId): Promise<PrGroup[]>
  /** to-do tickets of every workspace repo that has Jira labels */
  jiraTodos(tabId: TabId): Promise<JiraTodoGroup[]>
  /** a workspace folder's own Jira labels; null or [] goes back to the built-in ones */
  setJiraLabels(tabId: TabId, root: string, labels: string[] | null): Promise<boolean>
  /** native right-click menu for a ticket; resolves 'start' when Start Branch was picked */
  jiraTicketMenu(key: string): Promise<'start' | null>
  /** switch/create the ticket's branch in `root`, claim it in Jira */
  jiraStart(tabId: TabId, root: string, key: string): Promise<StartTicketResult>
  /** the tab repo's Bitbucket Downloads page, null when it has no files */
  repoDownloads(tabId: TabId): Promise<RepoDownloads | null>
  /** Help menu picked Quick How-To / User Guide — open the help overlay */
  onShowHelp(cb: (section: HelpSection) => void): () => void
  /** native right-click menu for a PR entry (Open / Merge where allowed);
   *  `root` is the workspace folder of the PR's repo group */
  prContextMenu(tabId: TabId, pr: PrInfo, root?: string): void
  statusSnapshot(tabId: TabId): Promise<TabStatus | null>
  /** one-line "doing" snippet for a tab's session (mission control) */
  missionDoing(tabId: TabId): Promise<string | null>
  /** the session's last prompt, one line */
  missionAsk(tabId: TabId): Promise<string | null>
  /** ⌘F over the tab session's own conversation; `includeTools` widens the
   *  search to tool calls, their output and thinking */
  searchConversation(
    tabId: TabId,
    query: string,
    includeTools?: boolean
  ): Promise<ConvoSearchResult>
  /** projected time-to-100% of the 5h/7d rate-limit windows */
  rateForecast(): Promise<RateForecast>
  /** branches recently seen checked out in any tab, most recent first (⌘K) */
  recentBranches(): Promise<BranchHistoryEntry[]>
  activityReport(rangeDays: number): Promise<ActivityReport>
  saveWorklogPlan(plan: WorklogPlan): Promise<void>
  worklogLogged(): Promise<LoggedWorklog[]>
  jiraStatus(): Promise<JiraStatus>
  jiraConnect(email: string, token: string): Promise<{ ok: boolean; error?: string }>
  jiraDisconnect(): Promise<void>
  /** my Jira worklogs within the trailing window (needs a connected token) */
  jiraBooked(
    rangeDays: number
  ): Promise<{ ok: true; booked: BookedWorklog[] } | { ok: false; error: string }>
  /** post worklogs straight to Jira; per-entry results, failures don't abort */
  jiraBook(entries: WorklogPlanEntry[]): Promise<BookResult[]>
  onScreenRequest(cb: (requestId: string, tabId: TabId) => void): () => void
  screenReply(requestId: string, rows: string[]): void
  /** record where keyboard focus landed, next to the term-bridge mod's events */
  logFocus(tabId: TabId, target: string): void
  /** the tab's shell started a command, or (null) is back at its prompt */
  reportShellCommand(tabId: TabId, command: string | null): void
  /** the folder the tab's shell is in (OSC 7) */
  reportShellCwd(tabId: TabId, cwd: string): void
  /** an Esc on its way to the session, for ui-bridge.log */
  logKey(tabId: TabId, key: string, from: 'box' | 'terminal'): void
  companionOffer(): Promise<PairingInfo>
  companionCancelOffer(): Promise<void>
  companionDevices(): Promise<CompanionInfo>
  companionRevoke(deviceId: string): Promise<boolean>
  volumeGet(): Promise<VolumeState>
  volumeSet(op: VolumeOp): Promise<VolumeState>
  /** Harper's wasm bytes for the grammar checker; null when not installed */
  grammarWasm(): Promise<Uint8Array | null>
  listCommands(tabId: TabId): Promise<SlashCommand[]>
  searchFiles(tabId: TabId, query: string): Promise<string[]>
  /** local branches of the tab's repo and its added repos matching `query`, for /ct-switch */
  listBranches(tabId: TabId, query: string): Promise<BranchChoice[]>
  /** directories under cwd matching `query` (single level), for /add-dir */
  listDirs(tabId: TabId, query: string): Promise<string[]>
  /** package.json scripts (root + one level deep) matching `query`, for /ct-npm */
  listNpmScripts(tabId: TabId, query: string): Promise<NpmScript[]>
  /** run `git switch <branch>` in the tab's cwd (`repo:branch` targets an added
   *  repo), or in one of the tab's other workspace repos when `root` is given */
  switchBranch(tabId: TabId, branch: string, root?: string): Promise<BranchSwitchResult>
  /** local branches of every workspace repo, grouped by folder (branch menu) */
  listWorkspaceBranches(tabId: TabId): Promise<BranchGroup[]>
  listDocs(tabId: TabId): Promise<ProjectDocs>
  /** one level of a folder in the docs window's file tree */
  listDocTree(tabId: TabId, dir: string): Promise<TreeNode[]>
  /** git status of the window's roots, for the tree's colours */
  docsGitMarks(tabId: TabId): Promise<GitMarks>
  /** put a file on the clipboard the way Finder does */
  docsCopyFile(tabId: TabId, path: string): Promise<boolean>
  /** paste the clipboard's files into `dir` (Finder-style, never overwriting) */
  docsPaste(tabId: TabId, dir: string): Promise<PasteResult>
  /** Quick Look `path`, or close the preview when null */
  docsQuickLook(tabId: TabId, path: string | null): Promise<void>
  /** the file rail's context menu; resolves to the picked action, null if dismissed */
  docsRailMenu(req: RailMenuRequest): Promise<RailAction | null>
  /** files anywhere under the window's roots matching the filter box (plain
   *  text matches anywhere; `*` and `?` make it a pattern) */
  findDocFiles(tabId: TabId, query: string): Promise<TreeNode[]>
  /** text files under the window's roots containing `query`, line by line;
   *  a newer call for the same tab cuts this one short */
  searchDocContents(tabId: TabId, query: string): Promise<ContentSearch>
  /** a file's text; `allowOversize` answers the size warning ("Open anyway") */
  readDoc(tabId: TabId, path: string, allowOversize?: boolean): Promise<string | null>
  /** an image file as a data URL for the View, or null */
  readDocImage(tabId: TabId, path: string): Promise<string | null>
  openDoc(tabId: TabId, path: string): Promise<boolean>
  /** show the file in Finder / Explorer, selected in its folder */
  revealDoc(tabId: TabId, path: string): Promise<boolean>
  writeDoc(tabId: TabId, path: string, content: string): Promise<boolean>
  /** create a file under the tab's cwd (for /ct-add-file), asking first when the
   *  path needs folders that don't exist. Null when that question was declined */
  createDoc(tabId: TabId, path: string): Promise<CreateDocResult | null>
  /** /ct-edit: open any file in the file window, a .log in Loggy */
  editFile(tabId: TabId, arg: string): Promise<EditFileResult>
  /** (file window) pick a folder + name in the OS save dialog and create that
   *  file; `near` is where to open the picker. Null when the user cancelled */
  newDocFile(tabId: TabId, near?: string): Promise<CreateDocResult | null>
  /** open (or focus, if already open) the docs window for a tab, on `group` —
   *  `target` selects one specific file instead of the group's first */
  openDocsWindow(tabId: TabId, group: DocGroup, title: string, target?: DocTarget): void
  /** open a `path:line` the terminal printed, in the file window at that line.
   *  False when it resolves to nothing inside the tab's roots */
  openFileLink(tabId: TabId, raw: string): Promise<boolean>
  /** the tab's colour, and its number while it is "Work N" */
  tabLook(tabId: TabId): Promise<TabLook>
  /** `/ct-color`: a colour, `off` or `reset`; the look the tab has now */
  setTabColor(tabId: TabId, color: string): Promise<TabLook>
  /** everything that differs from HEAD, with the current turn's files marked */
  gitChanges(tabId: TabId): Promise<ProjectChanges>
  /** a file's committed text — the left side of the diff. Null when HEAD has
   *  no such file (just added) or it is too big to show */
  gitFileAtHead(tabId: TabId, path: string): Promise<string | null>
  /** undo the current turn: put back the checkpoint taken when it started, for
   *  the files it wrote and nothing else. Null when there is no checkpoint
   *  (no repository, or no turn has started since the app did) */
  /** undo the last `depth` turns (1 = the turn that just ran) */
  revertTurn(tabId: TabId, depth?: number): Promise<RevertResult | null>
  /** (docs window only) the owner tab asked to switch section / retitle */
  onDocsSetGroup(
    cb: (payload: { group: DocGroup; title: string; target?: DocTarget }) => void
  ): () => void
  /** (docs window only) report unsaved-edit state so close can prompt to save */
  docsDirty(dirty: boolean): void
  /** (docs window only) main asks the window to save before closing */
  onDocsRequestSave(cb: () => void): () => void
  /** (docs window only) acknowledge a save request has completed */
  docsSaveDone(): void
  /** hold these tabs' traffic in main while they move to another window */
  beginHandoff(tabIds: TabId[]): Promise<void>
  handOff(handoffs: TabHandoff[], target: HandoffTarget): void
  /** this window rebuilt the tabs it was handed */
  tabsAdopted(tabIds: TabId[]): void
  /** this window's last tab moved away */
  windowEmptied(): void
  /** `atX`: where along the tab bar they were dropped, when they were */
  onAdoptTabs(cb: (handoffs: TabHandoff[], atX?: number) => void): () => void
  /** a tab dragged out of the window: show (or with null, drop) its floating ghost */
  tabDragGhost(ghost: { title: string; color: string | null; width: number } | null): void
  tabDragMove(screenX: number, screenY: number): void
  /** a tab dragged from another window is over this window's tab bar */
  /** x in this window where a dragged tab would drop, or null once it isn't over the bar */
  onDropHover(cb: (x: number | null) => void): () => void
  /** main (window close → Move to Main Window) asks for every tab to go there */
  onHandoffAll(cb: (windowId: number) => void): () => void
  /** Window menu: move the active tab to a new window */
  onMoveActiveTab(cb: (target: HandoffTarget) => void): () => void
  /** this window's tabs + active tab, for numbering and cycling across windows
   *  and for Mission control */
  reportTabs(tabs: MissionTab[], activeId: TabId | null, title: string): void
  /** a key was typed in this window's active tab (never which), for Claudia */
  reportTyping(): void
  /** switch to a tab in whichever window holds it, and bring that forward */
  activateGlobalTab(tabId: TabId): void
  /** ⌘E: open the Mission control window, or bring it forward */
  openMission(): void
  /** ⇧⌘E: open the Work board window, or bring it forward */
  openBoard(): void
  /** open the Connections window, or bring it forward */
  openConnections(): void
  relayStatus(): Promise<RelayStatus>
  onRelayStatus(cb: (status: RelayStatus) => void): () => void
  /** the hidden Claude session's state and its latest calls */
  relayView(): Promise<RelayView>
  onRelayView(cb: (view: RelayView) => void): () => void
  /** the start of a call's answer */
  relayAnswer(id: number): Promise<string | null>
  restartRelay(): void
  boardState(): Promise<WorkBoardState>
  /** sweep Jira / Bitbucket / GitHub now */
  refreshBoard(): void
  onBoardUpdate(cb: (state: WorkBoardState) => void): () => void
  /** a new tab on the card's branch with claude asked about it; `pick` asks which clone */
  startFromCard(itemId: string, pick: boolean): Promise<{ ok: boolean; error?: string }>
  /** merge a card's approved, green PR (asks first) */
  mergeFromCard(itemId: string, prUrl: string): Promise<{ ok: boolean; error?: string }>
  /** move a card's ticket to where its PRs say it belongs (asks first) */
  moveFromCard(itemId: string): Promise<{ ok: boolean; error?: string }>
  /** tabs changed: recompute what ▶ session would do per card */
  replanBoard(): void
  /** the worktree menu: remove the ones ▶ session made */
  boardWorktrees(): Promise<{ ok: boolean; error?: string }>
  /** every terminal window's tabs, for the Mission control window */
  missionTabs(): Promise<MissionTabs>
  onMissionTabs(cb: (tabs: MissionTabs) => void): () => void
  selectGlobalTab(index: number): void
  stepGlobalTab(delta: number): void
  /** another window's ⌘1–9 / ⌘[ ⌘] landed on one of this window's tabs */
  onActivateTab(cb: (tabId: TabId) => void): () => void
  /** a phone or iPad closed one of this window's tabs, confirmed there */
  onCloseTab(cb: (tabId: TabId) => void): () => void
  tabContextMenu(): Promise<TabMenuChoice | null>
  appSettings(): Promise<AppSettings>
  setAppSettings(patch: AppSettingsPatch): Promise<AppSettings>
  onAppSettings(cb: (settings: AppSettings) => void): () => void
  /** which services have credentials, for the settings panel */
  integrations(): Promise<IntegrationStatus>
  /** the menu's Settings… (⌘,) */
  onShowSettings(cb: () => void): () => void
  onShowPalette(cb: () => void): () => void
  testNotification(): void
  /** one completion at a cursor from `claude -p` on the user's own login */
  claudeComplete(req: CompletionRequest): Promise<CompletionResult>
  /** "Edit selection with Claude": the replacement text for the selection */
  claudeEdit(req: EditRequest): Promise<CompletionResult>
  /** start Claude for `task` ahead of the first request on this file's account */
  claudeWarm(task: ClaudeTask, path: string): void
  /** open PRs waiting on my review (Settings → review queue) */
  reviewQueue(): Promise<ReviewItem[]>
  onReviewQueue(cb: (items: ReviewItem[]) => void): () => void
  /** move a ticket on the board after a native confirmation; ok=false + no error = cancelled */
  jiraMove(key: string, stage: 'review' | 'deploy'): Promise<{ ok: boolean; error?: string }>
  newWindow(): void
  /** move this window's active tab to the main window (no-op in the main window) */
  moveTabToMainWindow(): void
  /** ⌃`: focus the next terminal window */
  nextWindow(): void
  /** an update downloaded before this window opened */
  pendingUpdate(): Promise<string | null>
  saveSession(state: PersistedSession): Promise<void>
  saveSessionSync(state: PersistedSession): void
  ptyInput(tabId: TabId, data: string): void
  pathForFile(file: File): string
  ptyResize(tabId: TabId, cols: number, rows: number): void
  submitPrompt(tabId: TabId, text: string, imageCount?: number): void
  onPtyData(cb: (tabId: TabId, data: string) => void): () => void
  onPtyExit(cb: (tabId: TabId, exitCode: number) => void): () => void
  onStatusUpdate(cb: (status: TabStatus) => void): () => void
  onAttention(cb: (tabId: TabId, hookEvent: string) => void): () => void
  /** who holds Claude Code's keyboard, per the term-bridge mod (see ui-keys.ts) */
  onUiKeys(cb: (tabId: TabId, state: string | null, draft: string | null) => void): () => void
  /** the update that is downloaded and ready to install, or null when a newer
   *  release superseded it (re-fires with the newer one once that downloads) */
  onUpdateDownloaded(cb: (version: string | null) => void): () => void
  /** what claude-term is doing before an update's restart; null when it is over */
  onUpdateProgress(cb: (text: string | null) => void): () => void
  /** re-check the feed, then ask to restart & install; true if starting */
  installUpdate(): Promise<boolean>
}

function subscribe<Args extends unknown[]>(
  channel: string,
  cb: (...args: Args) => void
): () => void {
  const listener = (_e: Electron.IpcRendererEvent, ...args: unknown[]): void =>
    cb(...(args as Args))
  ipcRenderer.on(channel, listener)
  return () => ipcRenderer.removeListener(channel, listener)
}

const api: ClaudeTermApi = {
  platform: process.platform,
  boot: () => ipcRenderer.invoke('window:boot'),
  createTab: (cwd, resume, addedDirs, removedDirs, launch, opts) =>
    ipcRenderer.invoke('tab:create', cwd, resume, addedDirs, removedDirs, launch, opts),
  closeTab: (tabId, remove) => ipcRenderer.invoke('tab:close', tabId, remove),
  askClose: (tabId, confirm) => ipcRenderer.invoke('tab:askClose', tabId, confirm),
  offerFolderClash: (tabId) => ipcRenderer.send('clash:offer', tabId),
  resetTabs: () => ipcRenderer.invoke('tab:reset'),
  restartTab: (tabId) => ipcRenderer.invoke('tab:restart', tabId),
  renameSession: (tabId, name) => ipcRenderer.invoke('session:rename', tabId, name),
  findSessions: (query) => ipcRenderer.invoke('sessions:find', query),
  pickFolder: () => ipcRenderer.invoke('dialog:pickFolder'),
  openWorktree: (tabId, target) => ipcRenderer.invoke('worktree:open', tabId, target),
  openExternal: (url) => ipcRenderer.invoke('shell:openExternal', url),
  openFolder: (dir) => ipcRenderer.invoke('shell:openFolder', dir),
  folderContextMenu: (dir, tabId) => ipcRenderer.send('folder:contextMenu', dir, tabId),
  extraDirs: (tabId) => ipcRenderer.invoke('dirs:extra', tabId),
  removeDir: (tabId, dir) => ipcRenderer.invoke('dirs:remove', tabId, dir),
  onOpenFolderTab: (cb) => subscribe('folder:openTab', cb),
  onTabColor: (cb) => subscribe('tab:color', cb),
  listPrs: (tabId) => ipcRenderer.invoke('prs:list', tabId),
  jiraTodos: (tabId) => ipcRenderer.invoke('jira:todos', tabId),
  setJiraLabels: (tabId, root, labels) => ipcRenderer.invoke('jira:setLabels', tabId, root, labels),
  jiraTicketMenu: (key) => ipcRenderer.invoke('jira:ticketMenu', key),
  jiraStart: (tabId, root, key) => ipcRenderer.invoke('jira:start', tabId, root, key),
  repoDownloads: (tabId) => ipcRenderer.invoke('downloads:get', tabId),
  onShowHelp: (cb) => subscribe('help:show', cb),
  prContextMenu: (tabId, pr, root) => ipcRenderer.send('prs:contextMenu', tabId, pr, root),
  statusSnapshot: (tabId) => ipcRenderer.invoke('status:snapshot', tabId),
  missionDoing: (tabId) => ipcRenderer.invoke('mission:doing', tabId),
  missionAsk: (tabId) => ipcRenderer.invoke('mission:ask', tabId),
  searchConversation: (tabId, query, includeTools) =>
    ipcRenderer.invoke('convo:search', tabId, query, includeTools),
  rateForecast: () => ipcRenderer.invoke('rate:forecast'),
  recentBranches: () => ipcRenderer.invoke('branches:recent'),
  activityReport: (rangeDays) => ipcRenderer.invoke('activity:report', rangeDays),
  saveWorklogPlan: (plan) => ipcRenderer.invoke('worklog:savePlan', plan),
  worklogLogged: () => ipcRenderer.invoke('worklog:logged'),
  jiraStatus: () => ipcRenderer.invoke('jira:status'),
  jiraConnect: (email, token) => ipcRenderer.invoke('jira:connect', email, token),
  jiraDisconnect: () => ipcRenderer.invoke('jira:disconnect'),
  jiraBooked: (rangeDays) => ipcRenderer.invoke('jira:booked', rangeDays),
  jiraBook: (entries) => ipcRenderer.invoke('jira:book', entries),
  onScreenRequest: (cb) => subscribe('screen:request', cb),
  screenReply: (requestId: string, rows: string[]) =>
    ipcRenderer.send('screen:reply', requestId, rows),
  logFocus: (tabId, target) => ipcRenderer.send('ui:focusLog', tabId, target),
  reportShellCommand: (tabId, command) => ipcRenderer.send('tab:shellCommand', tabId, command),
  reportShellCwd: (tabId, cwd) => ipcRenderer.send('tab:shellCwd', tabId, cwd),
  logKey: (tabId, key, from) => ipcRenderer.send('ui:keyLog', tabId, key, from),
  companionOffer: () => ipcRenderer.invoke('companion:offer'),
  companionCancelOffer: () => ipcRenderer.invoke('companion:cancelOffer'),
  companionDevices: () => ipcRenderer.invoke('companion:devices'),
  companionRevoke: (deviceId: string) => ipcRenderer.invoke('companion:revoke', deviceId),
  volumeGet: () => ipcRenderer.invoke('volume:get'),
  volumeSet: (op) => ipcRenderer.invoke('volume:set', op),
  grammarWasm: () => ipcRenderer.invoke('grammar:wasm'),
  listCommands: (tabId) => ipcRenderer.invoke('completions:commands', tabId),
  searchFiles: (tabId, query) => ipcRenderer.invoke('completions:files', tabId, query),
  listBranches: (tabId, query) => ipcRenderer.invoke('completions:branches', tabId, query),
  listDirs: (tabId, query) => ipcRenderer.invoke('completions:dirs', tabId, query),
  listNpmScripts: (tabId, query) => ipcRenderer.invoke('completions:npmScripts', tabId, query),
  switchBranch: (tabId, branch, root) => ipcRenderer.invoke('git:switch', tabId, branch, root),
  listWorkspaceBranches: (tabId) => ipcRenderer.invoke('branches:workspace', tabId),
  listDocs: (tabId) => ipcRenderer.invoke('docs:list', tabId),
  listDocTree: (tabId, dir) => ipcRenderer.invoke('docs:tree', tabId, dir),
  docsGitMarks: (tabId) => ipcRenderer.invoke('docs:gitMarks', tabId),
  docsCopyFile: (tabId, path) => ipcRenderer.invoke('docs:copyFile', tabId, path),
  docsPaste: (tabId, dir) => ipcRenderer.invoke('docs:paste', tabId, dir),
  docsQuickLook: (tabId, path) => ipcRenderer.invoke('docs:quickLook', tabId, path),
  docsRailMenu: (req) => ipcRenderer.invoke('docs:railMenu', req),
  findDocFiles: (tabId, query) => ipcRenderer.invoke('docs:find', tabId, query),
  searchDocContents: (tabId, query) => ipcRenderer.invoke('docs:grep', tabId, query),
  readDoc: (tabId, path, allowOversize) =>
    ipcRenderer.invoke('docs:read', tabId, path, allowOversize),
  readDocImage: (tabId, path) => ipcRenderer.invoke('docs:readImage', tabId, path),
  openDoc: (tabId, path) => ipcRenderer.invoke('docs:open', tabId, path),
  revealDoc: (tabId, path) => ipcRenderer.invoke('docs:reveal', tabId, path),
  writeDoc: (tabId, path, content) => ipcRenderer.invoke('docs:write', tabId, path, content),
  createDoc: (tabId, path) => ipcRenderer.invoke('docs:create', tabId, path),
  editFile: (tabId, arg) => ipcRenderer.invoke('docs:editFile', tabId, arg),
  newDocFile: (tabId, near) => ipcRenderer.invoke('docs:newFile', tabId, near),
  openDocsWindow: (tabId, group, title, target) =>
    ipcRenderer.send('docs:openWindow', tabId, group, title, target),
  openFileLink: (tabId, raw) => ipcRenderer.invoke('file:openLink', tabId, raw),
  tabLook: (tabId) => ipcRenderer.invoke('tab:look', tabId),
  setTabColor: (tabId, color) => ipcRenderer.invoke('tab:setColor', tabId, color),
  gitChanges: (tabId) => ipcRenderer.invoke('git:changes', tabId),
  gitFileAtHead: (tabId, path) => ipcRenderer.invoke('git:fileAtHead', tabId, path),
  revertTurn: (tabId, depth) => ipcRenderer.invoke('git:revertTurn', tabId, depth),
  onDocsSetGroup: (cb) => subscribe('docs:setGroup', cb),
  docsDirty: (dirty) => ipcRenderer.send('docs:dirty', dirty),
  onDocsRequestSave: (cb) => subscribe('docs:requestSave', cb),
  docsSaveDone: () => ipcRenderer.send('docs:saveDone'),
  beginHandoff: (tabIds) => ipcRenderer.invoke('tabs:beginHandoff', tabIds),
  handOff: (handoffs, target) => ipcRenderer.send('tabs:handOff', handoffs, target),
  tabsAdopted: (tabIds) => ipcRenderer.send('tabs:adopted', tabIds),
  windowEmptied: () => ipcRenderer.send('window:emptied'),
  onAdoptTabs: (cb) => subscribe('tabs:adopt', cb),
  tabDragGhost: (ghost) => ipcRenderer.send('tabs:dragGhost', ghost),
  tabDragMove: (x, y) => ipcRenderer.send('tabs:dragMove', x, y),
  onDropHover: (cb) => subscribe('tabs:dropHover', cb),
  onHandoffAll: (cb) => subscribe('tabs:handoffAll', cb),
  onMoveActiveTab: (cb) => subscribe('tabs:moveActive', cb),
  reportTabs: (tabs, activeId, title) => ipcRenderer.send('tabs:report', tabs, activeId, title),
  reportTyping: () => ipcRenderer.send('presence:typed'),
  activateGlobalTab: (tabId) => ipcRenderer.send('tabs:activateGlobal', tabId),
  openMission: () => ipcRenderer.send('mission:open'),
  openBoard: () => ipcRenderer.send('board:open'),
  openConnections: () => ipcRenderer.send('connections:open'),
  relayStatus: () => ipcRenderer.invoke('relay:status'),
  onRelayStatus: (cb) => subscribe('relay:status', cb),
  relayView: () => ipcRenderer.invoke('relay:view'),
  onRelayView: (cb) => subscribe('relay:view', cb),
  relayAnswer: (id) => ipcRenderer.invoke('relay:answer', id),
  restartRelay: () => ipcRenderer.send('relay:restart'),
  boardState: () => ipcRenderer.invoke('board:state'),
  refreshBoard: () => ipcRenderer.send('board:refresh'),
  onBoardUpdate: (cb) => subscribe('board:update', cb),
  startFromCard: (itemId, pick) => ipcRenderer.invoke('board:start', itemId, pick),
  mergeFromCard: (itemId, prUrl) => ipcRenderer.invoke('board:merge', itemId, prUrl),
  moveFromCard: (itemId) => ipcRenderer.invoke('board:move', itemId),
  replanBoard: () => ipcRenderer.send('board:replan'),
  boardWorktrees: () => ipcRenderer.invoke('board:worktrees'),
  missionTabs: () => ipcRenderer.invoke('mission:tabs'),
  onMissionTabs: (cb) => subscribe('mission:tabs', cb),
  selectGlobalTab: (index) => ipcRenderer.send('tabs:selectGlobal', index),
  stepGlobalTab: (delta) => ipcRenderer.send('tabs:stepGlobal', delta),
  onActivateTab: (cb) => subscribe('tabs:activate', cb),
  onCloseTab: (cb) => subscribe('tabs:close', cb),
  tabContextMenu: () => ipcRenderer.invoke('tab:contextMenu'),
  appSettings: () => ipcRenderer.invoke('app:settings'),
  setAppSettings: (patch) => ipcRenderer.invoke('app:setSettings', patch),
  integrations: () => ipcRenderer.invoke('app:integrations'),
  onShowSettings: (cb) => subscribe('settings:show', cb),
  onShowPalette: (cb) => subscribe('palette:show', cb),
  testNotification: () => ipcRenderer.send('notify:test'),
  claudeComplete: (req) => ipcRenderer.invoke('claude:complete', req),
  claudeEdit: (req) => ipcRenderer.invoke('claude:edit', req),
  claudeWarm: (task, path) => ipcRenderer.send('claude:warm', task, path),
  reviewQueue: () => ipcRenderer.invoke('reviews:list'),
  onReviewQueue: (cb) => subscribe('reviews:update', cb),
  jiraMove: (key, stage) => ipcRenderer.invoke('jira:move', key, stage),
  onAppSettings: (cb) => subscribe('app:settingsChanged', cb),
  pendingUpdate: () => ipcRenderer.invoke('update:pending'),
  newWindow: () => ipcRenderer.send('window:new'),
  moveTabToMainWindow: () => ipcRenderer.send('tabs:moveToMain'),
  nextWindow: () => ipcRenderer.send('window:next'),
  saveSession: (state) => ipcRenderer.invoke('session:save', state),
  saveSessionSync: (state) => ipcRenderer.sendSync('session:saveSync', state),
  ptyInput: (tabId, data) => ipcRenderer.send('pty:input', tabId, data),
  // sandboxed renderers can't see real filesystem paths on dropped File objects;
  // webUtils bridges that gap (File.path was removed in Electron 32)
  pathForFile: (file) => webUtils.getPathForFile(file),
  ptyResize: (tabId, cols, rows) => ipcRenderer.send('pty:resize', tabId, cols, rows),
  submitPrompt: (tabId, text, imageCount) =>
    ipcRenderer.send('prompt:submit', tabId, text, imageCount),
  onPtyData: (cb) => subscribe('pty:data', cb),
  onPtyExit: (cb) => subscribe('pty:exit', cb),
  onStatusUpdate: (cb) => subscribe('status:update', cb),
  onAttention: (cb) => subscribe('tab:attention', cb),
  onUiKeys: (cb) => subscribe('tab:uiKeys', cb),
  onUpdateDownloaded: (cb) => subscribe('update:downloaded', cb),
  onUpdateProgress: (cb) => subscribe('update:progress', cb),
  installUpdate: () => ipcRenderer.invoke('update:install')
}

contextBridge.exposeInMainWorld('claudeTerm', api)
