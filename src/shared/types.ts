import type { AwakeSchedule } from 'claude-term-protocol'

export type TabId = string

export type ActivityState = 'starting' | 'busy' | 'idle' | 'needs-attention' | 'ended' | 'exited'

/** Live notification-volume state (the audio-notifications plugin's scale knob,
 *  0-100%). `available` is false when the plugin's volume system isn't installed
 *  (no ~/.claude/audio_volume_scale and no vol.sh), so the UI hides the control. */
export interface VolumeState {
  pct: number
  muted: boolean
  available: boolean
}

/** A single volume mutation the renderer can request. */
export type VolumeOp = 'up' | 'down' | 'toggle' | number

/** Subset of the JSON Claude Code pipes to its statusLine command. */
export interface StatuslinePayload {
  session_id?: string
  /** the custom name (`--name`, `/rename`, a hook's `sessionTitle`), else the AI title */
  session_name?: string
  cwd?: string
  model?: { id?: string; display_name?: string }
  workspace?: {
    current_dir?: string
    project_dir?: string
    added_dirs?: string[]
    git_worktree?: string
    repo?: { host?: string; owner?: string; name?: string }
  }
  version?: string
  output_style?: { name?: string }
  cost?: {
    total_cost_usd?: number
    total_duration_ms?: number
    total_api_duration_ms?: number
    total_lines_added?: number
    total_lines_removed?: number
  }
  context_window?: {
    total_input_tokens?: number
    total_output_tokens?: number
    context_window_size?: number
    used_percentage?: number
    remaining_percentage?: number
  }
  exceeds_200k_tokens?: boolean
  effort?: { level?: string }
  thinking?: { enabled?: boolean }
  rate_limits?: {
    five_hour?: { used_percentage?: number; resets_at?: number }
    seven_day?: { used_percentage?: number; resets_at?: number }
  }
  vim?: { mode?: string }
  agent?: { name?: string }
}

export interface HookEvent {
  hook_event_name?: string
  session_id?: string
  cwd?: string
  [key: string]: unknown
}

export interface GitInfo {
  branch: string
  changed: number
  unpushed: number
  behind: number
  remoteUrl: string
  /** open PR for this branch, resolved in the background (null until known) */
  prUrl: string | null
  /** review state of that PR (same lookup as prUrl) */
  pr: BranchPr | null
  /** without an open PR: the branch's last merged one */
  mergedPr: MergedPr | null
  /** commits on HEAD that mergedPr's head commit lacks; null when they can't be compared */
  afterMerge?: number | null
  /** the PR lookup has answered at least once, so a null pr/mergedPr means none */
  prKnown?: boolean
  /** commits not in origin's main branch; null when it can't be compared */
  ahead?: number | null
  /** Jira status of the branch's ticket, when Jira is connected */
  ticket: TicketStatus | null
  /** repo has .github/workflows — drives the Actions link */
  hasWorkflows: boolean
}

export interface MergedPr {
  number: number
  url: string
  /** the commit it merged, to tell whether the branch moved on after it */
  head?: string | null
  /** who merged it, when (ISO) and into which branch */
  by?: string | null
  at?: string | null
  into?: string | null
}

/** blue = no verdict yet, green = approved, orange = changes requested */
export type PrReview = 'pending' | 'approved' | 'changes'

export interface BranchPr {
  url: string
  number: number
  title: string
  review: PrReview
  approvals: number
  draft: boolean
  /** comments on the PR; null when the host doesn't tell */
  comments: number | null
}

/** Jira's own three buckets: new / in progress / done. */
export type TicketCategory = 'todo' | 'progress' | 'done'

export interface TicketStatus {
  key: string
  /** the board's status name, e.g. "Peer review" */
  status: string
  category: TicketCategory
  summary: string
  assignee: string | null
}

/** `held`: waiting on a manual approval (CircleCI on_hold); `stopped`: aborted before it finished */
export type CiState = 'success' | 'failed' | 'running' | 'held' | 'stopped' | 'unknown'
export type CiProvider = 'jenkins' | 'circleci' | 'actions'

/** Latest CI build state for a tab's repo+branch, from the background poller. */
export interface CiInfo {
  provider: CiProvider
  state: CiState
  /** the build/run this state came from (falls back to the branch overview) */
  url: string
  /** 0–99 while running, when the provider gives enough to estimate it */
  progress?: number
  /** short extra, e.g. "#412" or "3/7 jobs" */
  detail?: string
}

/** `queued`: scheduled, waiting for a device; `stopped`: cancelled before it finished */
export type E2eState = 'queued' | 'running' | 'passed' | 'failed' | 'stopped'

/** One e2e test group's latest AWS Device Farm run on a branch. */
export interface E2eRun {
  /** the group's title, e.g. "workingHours" or "Group 1" */
  group: string
  state: E2eState
  /** device jobs */
  jobsDone: number
  jobsTotal: number
  /** tests so far */
  passed: number
  failed: number
  /** the CI build that started it, e.g. "#9409" */
  build?: string
  /** the run in the AWS console */
  url: string
  /** epoch ms */
  created: number
}

/** Projected time one rate-limit window hits 100% at the current pace. */
export interface WindowForecast {
  /** epoch seconds of the projected hit, null when pace ≈ 0 or data too thin */
  hitsAt: number | null
  /** the projected hit lands before the window resets — worth flagging */
  beforeReset: boolean
}

export interface RateForecast {
  fiveHour: WindowForecast
  sevenDay: WindowForecast
}

/** Git + CI state of one additional workspace repo (an added dir whose repo
 *  differs from the tab's own). Grouped under its folder name in the UI. */
export interface RepoStatus {
  /** absolute path of the workspace folder that surfaced this repo */
  root: string
  git: GitInfo
  ci: CiInfo | null
  /** Device Farm e2e runs for this repo's branch, one per test group */
  e2e?: E2eRun[]
}

/** What a running turn is doing, as the term-bridge mod sees the terminal. */
export interface TurnActivity {
  /** the spinner's word ("Tinkering"), or the text drawn in its place */
  word: string
  mode: string
  tool: string | null
  detail: string | null
  /** tool calls finished so far this turn */
  steps: number
}

/** Everything the renderer needs to draw one tab's status bar. */
export interface TabStatus {
  tabId: TabId
  /** true while a claude session runs in the tab's shell (SessionStart..End).
   *  When false the tab is a plain terminal and the Claude UI is hidden. */
  claudeActive: boolean
  activity: ActivityState
  /** while a turn runs, for sessions that load the term-bridge mod */
  doing?: TurnActivity | null
  /** epoch ms of the moment activity last flipped to busy (for elapsed timer) */
  busySince: number | null
  sessionId: string | null
  /** the session's name as every app shows it; null while it has none */
  sessionName?: string | null
  /** started read-only: it may share a folder with a writing session */
  readOnly?: boolean
  /** another session already writes where this one started: its prompts wait */
  folderClash?: { name: string; folder: string } | null
  exitCode: number | null
  /** most recent known cwd (updated from the statusline payload while a claude
   *  session runs); used to restore/resume the tab in the right folder. */
  cwd: string
  /** extra working directories added to the session with `/add-dir`, absolute.
   *  Only those submitted through the app's prompt box are seen — see
   *  added-dirs.ts. Persisted with the tab so they survive a restart. */
  addedDirs: string[]
  /** extra folders the user dropped again (`/ct-remove-dir`, or the folder chip's
   *  context menu). Kept as a suppression list because the folder would
   *  otherwise come straight back: from the statusline payload while the
   *  session runs, or from the settings chain on the next restore. */
  removedDirs: string[]
  payload: StatuslinePayload | null
  git: GitInfo | null
  /** live CI state for this tab's repo+branch (null until the poller knows) */
  ci: CiInfo | null
  /** Device Farm e2e runs for this tab's repo+branch, one per test group */
  e2e?: E2eRun[]
  /** other workspace repos (added dirs in a different repo), with their own
   *  git + CI state — drives the grouped PR dropdown and extra CI links */
  extraRepos: RepoStatus[]
  /** a command running in the tab's shell, or background tasks a session left
   *  running — keeps an idle-looking tab from reading as done */
  running?: RunningWork[]
}

/** Work that keeps a tab busy outside a turn (same shape as the companion protocol's). */
export interface RunningWork {
  /** `shell` for the tab's own command; otherwise Claude Code's task type */
  kind: string
  label: string
  since: number | null
  /** a background task's id, as Claude Code names it */
  id?: string
}

/** Which tab of the Help overlay to open (Help menu / ⌘/). */
export type HelpSection = 'howto' | 'guide'

/** Who said one turn of a conversation. `tool` covers both a tool call and its
 *  result; `thinking` is the assistant's extended thinking. */
export type ConvoRole = 'user' | 'claude' | 'tool' | 'thinking'

/** Where a query matched, as offsets into a hit's `text`. */
export interface ConvoMatch {
  start: number
  end: number
}

/** One conversation turn that matched a ⌘F query. */
export interface ConvoHit {
  /** position in the transcript, oldest = 0 — stable across searches */
  index: number
  role: ConvoRole
  /** tool name, for `tool` turns */
  tool?: string
  /** ISO timestamp of the turn, when the transcript recorded one */
  time: string | null
  /** the turn's text, cut off at MAX_CONVO_HIT_CHARS */
  text: string
  /** the turn was longer than `text` (so later matches aren't listed) */
  clipped: boolean
  matches: ConvoMatch[]
}

/** Result of searching a session's transcript (⌘F with a live session). */
export interface ConvoSearchResult {
  /** newest first, capped at MAX_CONVO_HITS */
  hits: ConvoHit[]
  /** matching turns before the cap, so the bar can say "showing 200 of 412" */
  total: number
  /** turns searched — 0 with `found` means the transcript is still empty */
  searched: number
  /** a transcript for this session was found and read */
  found: boolean
}

/** Search the conversation itself, or the terminal's own screen/scrollback. */
export type FindScope = 'conversation' | 'screen'

/** A long turn is cut off here: enough to read a full answer in the results
 *  panel, little enough that 200 of them still cross IPC cheaply. */
export const MAX_CONVO_HIT_CHARS = 4000

/** Hits handed to the renderer per search; `total` reports what was dropped. */
export const MAX_CONVO_HITS = 200

/** One open pull request in the status bar's PR dropdown. */
export interface PrInfo {
  number: number
  title: string
  url: string
  /** the PR context menu may offer "Merge" (GitHub repo with push access) */
  canMerge: boolean
  /** opened by the signed-in user — false when the host can't tell us who that is */
  mine: boolean
}

/** A Bitbucket repo's Downloads page, when it has any files on it. */
export interface RepoDownloads {
  url: string
  count: number
  /** newest file's name */
  latest: string | null
}

/** One to-do ticket in the status bar's Jira dropdown. */
export interface JiraTodo {
  key: string
  summary: string
  /** Bug / Story / Task … — decides the branch prefix on "Start branch" */
  type: string
  priority: string | null
  /** assigned to me (the rest of the list is unassigned) */
  mine: boolean
}

/** One workspace repo's to-do tickets, a group in the Jira dropdown. */
export interface JiraTodoGroup {
  /** absolute path of the workspace folder */
  root: string
  /** empty: no labels yet, so no list — the dropdown offers to set them */
  labels: string[]
  /** the labels come from this folder's settings, not the built-in ones */
  custom: boolean
  todos: JiraTodo[]
  /** the same search in Jira, for the "open in Jira" footer */
  searchUrl: string
  error?: string
}

/** Outcome of "Start branch" on a ticket. */
export type StartTicketResult =
  | {
      ok: true
      branch: string
      created: boolean
      /** prompt for the tab's session: the ticket, and what to look at first */
      prompt: string
      /** Jira steps that failed — the branch itself is in place */
      warnings: string[]
    }
  | { ok: false; error: string }

/** One workspace repo's open PRs, a group in the status-bar PR dropdown. */
export interface PrGroup {
  /** absolute path of the workspace folder this repo belongs to */
  root: string
  prs: PrInfo[]
}

/** A markdown document surfaced in the status-bar Docs overlay. */
export interface DocEntry {
  /** absolute path on disk */
  path: string
  /** display title: the file's first `# ` heading, else its file name */
  title: string
  /** modification time, epoch ms (used to sort plans newest-first) */
  mtime: number
  /** bytes — the editor refuses anything over MAX_EDIT_BYTES until told to */
  size: number
}

/** A folder the file tree is rooted at: the tab's cwd, plus its added dirs. */
export interface TreeRoot {
  path: string
  /** the folder's own name, for the row label */
  name: string
  /** absolute path, shown when the root is not the tab's own cwd */
  subtitle?: string
}

/** One entry inside an expanded tree folder. */
export interface TreeNode {
  path: string
  name: string
  isDir: boolean
  /** bytes; 0 for folders */
  size: number
  /** a dependency or build folder (node_modules, dist…): listed, never searched */
  excluded?: boolean
}

/** One line of a file that contains the searched text. */
export interface LineHit {
  /** 1-based, like the editor's */
  line: number
  /** 1-based, in UTF-16 units — what Monaco takes */
  column: number
  length: number
  /** the line around the match, trimmed to fit a rail row */
  preview: string
  /** where the match sits in `preview` */
  previewAt: number
}

export interface ContentMatch {
  path: string
  /** relative to its root, as the rail shows it */
  name: string
  size: number
  hits: LineHit[]
}

/** What a search inside files found, and what it left out. */
export interface ContentSearch {
  matches: ContentMatch[]
  /** stopped at the hit limit — there may be more */
  truncated: boolean
  /** text files too large to search */
  skippedLarge: number
}

/** How git sees a file in the tree, for its colour. */
export type GitMark = 'modified' | 'added' | 'untracked' | 'ignored' | 'conflict'

/** Git status of a window's roots, keyed by absolute path. */
export interface GitMarks {
  /** files (and whole folders git reports as one entry) */
  exact: Record<string, GitMark>
  /** folders holding a change somewhere below them */
  dirty: string[]
}

/** What a right-click on a file-rail row may offer. */
export interface RailMenuRequest {
  path: string
  isDir: boolean
  /** a row of a project tree (not Quick Access): paste goes there */
  inTree: boolean
  x: number
  y: number
}

/** An action picked from the file rail's context menu. */
export type RailAction =
  'open' | 'openDefault' | 'quickLook' | 'reveal' | 'copy' | 'copyPath' | 'paste'

/** Result of pasting files from the clipboard into a folder. */
export type PasteResult = { ok: true; paths: string[] } | { ok: false; error: string }

/** Which status-bar label opened the file window / which group to land on. */
export type DocGroup = 'plan' | 'roadmap' | 'docs' | 'settings' | 'diff'

export type FileChangeKind = 'modified' | 'added' | 'deleted' | 'renamed' | 'untracked'

/** One file that differs from HEAD. */
export interface ChangedFile {
  /** absolute */
  path: string
  /** relative to the repository root — what the rail shows */
  rel: string
  kind: FileChangeKind
  added: number
  removed: number
}

/**
 * The app's own settings for one project, stored with it in
 * `.claude/claude-term-settings.local.json`. Everything here is optional: the
 * file is only as full as the user has bothered to make it.
 */
export interface ProjectSettings {
  /** accent colour of a tab opened here, when it is no project with its own (see project-colors.ts) */
  tabColor?: string
  /** Jira labels of this folder's to-do list, instead of the built-in ones */
  jiraLabels?: string[]
  /** more folders for its sessions; one in a worktree gets its own copies of the checkouts */
  extraFolders?: string[]
}

/** A change to a project's settings; null removes the key from the file. */
export type ProjectSettingsPatch = {
  [K in keyof ProjectSettings]?: ProjectSettings[K] | null
}

/** What reverting one file came to. `keep` means it was left alone on purpose —
 *  it predates the turn and its old text was never saved anywhere. */
export type RevertAction = 'restore' | 'remove' | 'keep' | 'failed'

export interface RevertStep {
  /** relative to the repository root */
  rel: string
  action: RevertAction
}

export interface RevertResult {
  /** when the checkpoint that was restored had been taken, epoch ms */
  at: number
  steps: RevertStep[]
}

/** What the diff window shows: the working tree against HEAD, and which of
 *  those files the turn that just ran is responsible for. */
/** One step back through a session's turns — the unit the diff window shows and
 *  the revert button undoes. */
export interface TurnStep {
  /** 1 = the turn that just ran */
  depth: number
  /** when that turn started, if the transcript said (ISO) */
  startedAt: string | null
  /** absolute paths this turn AND every later one wrote to, first touched first */
  files: string[]
  /** a checkpoint from that moment is still around, so this depth can be undone */
  revertable: boolean
}

export interface ProjectChanges {
  files: ChangedFile[]
  /** the last turns, newest (depth 1) first; empty outside a session */
  turns: TurnStep[]
  /** false when the tab's folder is not in a git repository */
  inRepo: boolean
}

/** A folder's markdown files, shown as one section in the docs overlay. */
export interface DocSection {
  /** section heading: the sub-folder's name, or the project name for root files */
  name: string
  entries: DocEntry[]
}

/** Everything the file window's rail lists for one tab: the curated markdown
 *  groups, the project's configuration files, and the roots of its file tree. */
export interface ProjectDocs {
  /** plan-mode plans (~/.claude/plans) this project's sessions created, newest first */
  plans: DocEntry[]
  /** ROADMAP.md (or the first roadmap*.md) in the repo root, if any */
  roadmap: DocEntry | null
  /** every *.md in the repo root or one sub-directory deep, grouped by folder:
   *  root files first, then each sub-folder that holds *.md, folder-name sorted */
  sections: DocSection[]
  /** folders the file tree is rooted at — the tab's cwd plus its added dirs */
  roots: TreeRoot[]
  /** the project's configuration files, grouped by scan root */
  config: ConfigSection[]
  /** the pattern list that decides what `config` holds — editable in the window */
  patternsFile: string
}

/** What /ct-edit did: `text` is for showing either way. */
export interface EditFileResult {
  ok: boolean
  text: string
  /** opened, but something to know: it isn't text */
  warning?: boolean
}

/** A specific doc for the docs window to open, instead of its group's first. */
export interface DocTarget {
  /** absolute path on disk */
  path: string
  /** open the markdown editor straight away rather than the rendered preview */
  edit?: boolean
  /** 1-based line to reveal the cursor on — a terminal file link carries one */
  line?: number
  column?: number
}

/** Outcome of creating a new doc from `/ct-add-file`. */
export type CreateDocResult = { ok: true; path: string } | { ok: false; error: string }

/** Above this size a file is listed but not opened by default — a generated
 *  file shouldn't be able to hang the editor. Shared policy: the main process
 *  enforces it, the window explains it and offers to open it anyway. */
export const MAX_EDIT_BYTES = 2 * 1024 * 1024

/** One configuration/settings file surfaced in the status-bar Settings window. */
export interface ConfigEntry {
  /** absolute path on disk */
  path: string
  /** display label: the path relative to its scan root (posix separators) */
  rel: string
  /** modification time, epoch ms */
  mtime: number
  /** byte size — the window refuses to open very large files rather than
   *  hanging Monaco on a generated file that happens to match a pattern */
  size: number
}

/** One scan root's config files, shown as a section in the Settings window. */
export interface ConfigSection {
  /** section heading: the root folder's name */
  name: string
  /** absolute path of the root this section was scanned from */
  root: string
  /** shown under the heading when the root isn't the tab's own cwd */
  subtitle?: string
  entries: ConfigEntry[]
}

/** Config files available for one tab: its cwd, plus every added directory. */
export interface ProjectConfigFiles {
  sections: ConfigSection[]
  /** absolute path of the user-editable include/exclude pattern file; it is
   *  listed as its own section so it can be edited in the same editor */
  patternsFile: string
}

export interface SlashCommand {
  /** without the leading slash, e.g. "commit-commands:commit" */
  name: string
  description: string
  hint: string
  source: 'built-in' | 'user' | 'project' | 'plugin' | 'app'
}

/** One runnable package.json script, for the `/ct-npm` picker. */
export interface NpmScript {
  /** '' for the root package.json, else the one-level-deep subfolder name */
  dir: string
  name: string
  command: string
  /** an added folder's display name and path; absent for the tab's own folder */
  repo?: string
  root?: string
}

/** Result of an in-app `git switch` triggered by the `/ct-switch` command. */
/** One branch the user worked on, for the ⌘K palette's recent-branch recall. */
export interface BranchHistoryEntry {
  /** workspace folder the branch was seen checked out in */
  root: string
  branch: string
  /** epoch ms the branch was last seen checked out */
  lastUsed: number
}

export interface BranchSwitchResult {
  ok: boolean
  error?: string
  /** display name of the added folder switched, when not the tab's own repo */
  repo?: string
  /** the branch alone, without a `repo:` prefix */
  branch?: string
}

/** A `/ct-switch` pick: `key` is the branch, `repo:branch` in an added folder. */
export interface BranchChoice {
  key: string
  branch: string
  root: string
  /** display name of the added folder; absent for the tab's own repo */
  repo?: string
}

/** Local branches of one workspace repo, for the status bar's branch menu. */
/** One local branch, with whether its newest commit is the user's own. */
export interface BranchRef {
  name: string
  /** the tip commit's author is this repo's configured user */
  mine: boolean
}

export interface BranchGroup {
  root: string
  /** currently checked-out branch (null when detached) */
  current: string | null
  /** other local branches, most-recently-committed first */
  branches: BranchRef[]
}

export interface TabInfo {
  tabId: TabId
  cwd: string
  title: string
}

/** A tab as the Mission control window lists it — from whichever window holds it. */
export interface MissionTab extends TabInfo {
  color?: string
}

/** Every tab across the terminal windows, left to right, for Mission control. */
export interface MissionTabs {
  tabs: MissionTab[]
  /** the active tab of the terminal window used last */
  activeId: TabId | null
}

/** An unsubmitted prompt, with the image chips it still refers to. */
export interface PromptDraft {
  text: string
  /** `[imageN]` chip → the real @path/quoted path submit expands it back to */
  images: Record<string, string>
}

/** One tab as saved to disk between launches. */
export interface PersistedTab {
  cwd: string
  title: string
  /** the user renamed this tab, so don't name it after its folder */
  manualTitle: boolean
  color?: string
  /** its number, for a tab with the temporary name "Work N" */
  workNumber?: number
  /** the claude session id to --resume, if one was running when we last saved */
  sessionId: string | null
  claudeActive: boolean
  /** `/add-dir` directories seen in this tab (absent for tabs saved before this
   *  was tracked, hence optional) */
  addedDirs?: string[]
  /** extra folders removed again, so a restore doesn't re-seed them */
  removedDirs?: string[]
  /** the tab's most recent submitted prompts, oldest first, so ↑ still recalls
   *  them after a restart. Trimmed on write — see prompt-history.ts. */
  promptHistory?: string[]
  /** half-written prompt left in the box — see prompt-drafts.ts */
  promptDraft?: PromptDraft
}

/** One terminal window's tabs, as its renderer saves them. */
export interface PersistedSession {
  tabs: PersistedTab[]
  activeIndex: number
}

export interface WindowBounds {
  x: number
  y: number
  width: number
  height: number
}

export interface PersistedWindow extends PersistedSession {
  bounds?: WindowBounds
}

/** session.json. `tabs`/`activeIndex` mirror the first window, so a version
 *  from before multiple windows still restores that one. */
export interface PersistedSessionFile extends PersistedSession {
  windows?: PersistedWindow[]
}

/** What a terminal window does when its renderer starts. */
export type WindowBoot =
  | { mode: 'restore'; session: PersistedSession }
  | { mode: 'fresh'; cwd: string | null }
  /** tabs are on their way (`tabs:adopt`) */
  | { mode: 'adopt' }

/** A live tab travelling to another window: its PTY keeps running in main. */
export interface TabHandoff {
  tab: TabInfo
  saved: PersistedTab
  status: TabStatus | null
  /** xterm-serialized screen + scrollback, at the size it was taken */
  screen: string
  cols: number
  rows: number
}

/** Where a moved tab goes. */
export type HandoffTarget =
  | { kind: 'new'; at?: { x: number; y: number } }
  | { kind: 'window'; windowId: number }
  /** a tab dragged out of the tab bar: onto another window's tab bar, else a new window there */
  | { kind: 'drop'; x: number; y: number }

/** What was picked in a tab's right-click menu. */
export type TabMenuChoice =
  { kind: 'rename' } | { kind: 'close' } | { kind: 'move'; target: HandoffTarget }

/** Another terminal window, for "Move Tab to …". */
export interface WindowChoice {
  windowId: number
  label: string
}

/** App-wide preferences (app-settings.json). */
/** One switch per kind of change notification. */
export interface NotifyEvents {
  prApproved: boolean
  prChanges: boolean
  prComments: boolean
  prMerged: boolean
  ciFailed: boolean
  ciFixed: boolean
  /** an e2e test group on Device Farm failed */
  e2eFailed: boolean
  ticketMoved: boolean
  readyToMerge: boolean
  reviewRequested: boolean
  /** a session asks a question or permission while the app is in the background */
  needsInput: boolean
}

export type NotifyEvent = keyof NotifyEvents

export interface NotifySettings extends NotifyEvents {
  enabled: boolean
  /** hold notifications while one of the app's windows has focus */
  onlyWhenUnfocused: boolean
  sound: boolean
}

export interface AppSettings {
  /** ⌘1–9 and ⌘[ ⌘] only reach tabs of their own window */
  tabKeysPerWindow: boolean
  /** reopen windows where they were; off when a window manager places them */
  restoreWindowBounds: boolean
  /** hold off system sleep until then (epoch ms), set by /ct-awake, the awake clock or the schedule */
  awakeUntil: number | null
  /** a hold keeps the screen on too, so the Mac doesn't lock by itself */
  awakeScreen: boolean
  /** daily keep-awake times: starting or running inside one holds the Mac awake until its end */
  awakeSchedule: AwakeSchedule
  /** the end of the scheduled time last applied, so a hold you cancelled isn't taken up again */
  awakeScheduleApplied: number | null
  /** poll Jenkins / CircleCI / Actions for build state, and Device Farm for e2e runs */
  ciPolling: boolean
  /** a PR'd branch this many commits behind main gets flagged */
  behindThreshold: number
  /** list PRs waiting on my review in Mission Control */
  reviewQueue: boolean
  /** model for "Edit selection with Claude" — Sonnet edits better, Haiku answers faster */
  claudeEditModel: 'sonnet' | 'haiku'
  /** look up the branch ticket's Jira status in the background — without the Claude
   *  connection it reads the token from the keychain, which can prompt endlessly */
  jiraTicketStatus: boolean
  /** look Jira up through a hidden Claude Code session, on its own sign-in */
  claudeRelay: boolean
  notify: NotifySettings
  workContexts: WorkContext[]
  board: BoardView
  /** keep sweeping the Work board while it is closed, to notify about work without a tab */
  boardWatch: boolean
  /** type into the prompt box; off: straight into Claude Code, with macOS editing keys */
  promptBox: boolean
  /** repo name → command run in a new worktree's tab before claude, e.g. `npm ci` */
  worktreeSetup: Record<string, string>
  /** repo name → tab colour (or `off`), on top of the built-in ones; `/ct-color` writes it */
  projectColors: Record<string, string>
}

/** Which services the app can reach — tokens come from the login shell, Jira's
 *  from the app's own connect form. */
export interface IntegrationStatus {
  jira: JiraStatus
  bitbucket: boolean
  /** the gh CLI's signed-in login, null when not signed in */
  github: string | null
  circleci: boolean
  jenkins: boolean
  devicefarm: boolean
}

/** Someone else's open PR that asks for my review. */
export interface ReviewItem {
  /** owner/repo */
  repo: string
  number: number
  title: string
  url: string
  author: string
  /** what I already said on it, if anything */
  myVerdict: 'approved' | 'changes' | null
}

/** A Work board column, from what the item waits on. */
export type BoardLane = 'needs-you' | 'in-progress' | 'waiting' | 'todo'
export type BoardKind = 'ticket' | 'pr' | 'issue' | 'review'

/** A PR's combined pipeline state, for a Work board card. */
export interface BoardCi {
  state: CiState
  url: string
  /** what ran, e.g. "BugfixBuild #9" */
  name: string
}

/** One of my open PRs, on any host. */
export interface BoardPr extends BranchPr {
  /** owner/repo */
  repo: string
  branch: string
  ci: BoardCi | null
  /** epoch ms of its last change, 0 when unknown */
  updated?: number
}

/** One card on the Work board: a ticket with its PRs, or a PR, issue or review on its own. */
export interface WorkItem {
  id: string
  /** WorkContext id */
  context: string
  kind: BoardKind
  title: string
  url: string
  ticket: (TicketStatus & { type: string; labels: string[]; statusSince?: number | null }) | null
  prs: BoardPr[]
  review: ReviewItem | null
  /** epoch ms of the newest change */
  updated: number
  /** local clones to start a session in, best first */
  starts: BoardStart[]
  /** my PR's ticket is on someone else's name ("unassigned" when no one's): who has it */
  handedOff: string | null
  /** something is off, e.g. an unmerged PR of a ticket already in Deploy */
  warning: string | null
  /** what ▶ session would do on a click */
  plan: StartPlan | null
}

/** What a new tab runs first: a setup command, then claude with a first prompt. */
export interface TabLaunch {
  prompt?: string
  /** shell command run before claude, e.g. installing a fresh worktree's dependencies */
  setup?: string
  /** start claude even without a prompt */
  claude?: boolean
}

/** ▶ session's next move for a card. */
export type StartPlan =
  | { kind: 'resume' | 'new'; root: string; takeover: boolean }
  | { kind: 'goto' }
  /** the menu opens: no sure clone, or it is busy */
  | { kind: 'choose'; why?: string }

/** What closing a tab in a worktree does. */
export type CloseAnswer = 'cancel' | 'close' | 'remove'

/** A worktree under `.worktrees/`, with its set. */
export interface BoardWorktree {
  root: string
  repo: string
  branch: string
  /** everything in it is merged, or it holds no work */
  done: boolean
  why: string
  dirty: boolean
  inUse: boolean
  /** the one finished set of its repo that is kept for new work */
  spare: boolean
  /** last commit or checkout in it */
  lastUsed: number | null
}

/** A local clone a Work board card can start a session in. */
export interface BoardStart {
  root: string
  /** branch to switch to; null = the ticket's branch (found or created), or stay put */
  branch: string | null
  /** start here on a click, without asking which clone */
  sure: boolean
}

export interface WorkBoardState {
  items: WorkItem[]
  worktrees: BoardWorktree[]
  /** sources that failed on the last sweep */
  errors: string[]
  /** where the tickets came from: AI Commander's local board, else Jira */
  ticketsFrom?: 'ai-commander' | 'jira' | null
  sweptAt: number | null
  sweeping: boolean
}

/** A group of work sources, one Work board tab — e.g. the job vs personal projects. */
export interface WorkContext {
  id: string
  name: string
  /** Jira issues assigned to me, minus statuses starting with one of these */
  jira: { excludeStatuses: string[] } | null
  bitbucketWorkspaces: string[]
  /** GitHub PRs and issues of the gh CLI's login */
  github: boolean
}

/** What the Work board shows; remembered across launches. */
export interface BoardView {
  /** WorkContext id, or 'all' */
  context: string
  hiddenLanes: BoardLane[]
  hiddenKinds: BoardKind[]
  /** show PRs whose ticket I handed to someone else */
  showHandedOff: boolean
  /** order within a lane */
  sort: BoardSort
}

export type BoardSort = 'newest' | 'urgent'

/** "Complete with Claude" in a file window: the text around the cursor. */
export interface CompletionRequest {
  /** absolute path of the open file — picks the Claude account and names the language */
  path: string
  prefix: string
  suffix: string
}

export type CompletionResult = { ok: true; text: string } | { ok: false; error: string }

/** What a Claude request is for — each runs on its own warm process. */
export type ClaudeTask = 'complete' | 'edit'

/** "Edit selection with Claude": the selection, its surroundings and what to do. */
export interface EditRequest {
  path: string
  before: string
  selection: string
  after: string
  instruction: string
}

export type AppSettingsPatch = Partial<Omit<AppSettings, 'notify'>> & {
  notify?: Partial<NotifySettings>
}

/** Engaged time on one ticket/project within a day or a whole range. */
export interface ActivityBucket {
  /** stable grouping key: the ticket id, else "project:branch" */
  key: string
  /** the MTX-style ticket id if the branch had one, else null */
  ticket: string | null
  /** what to show as the row label (ticket id, or the branch/folder name) */
  label: string
  /** distinct branch names the work happened on (a ticket can span repos) */
  branches: string[]
  /** repo folder name the work happened in */
  project: string
  /** part of the workday (a ticket or a work checkout), not a personal project */
  work: boolean
  /** wall-clock engaged hours (idle gaps capped out), 2-decimal float */
  hours: number
  /** the part of `hours` that happened after the day's settled window — what is
   *  still to be booked. Equals `hours` on a day that was never booked. */
  unsettledHours: number
}

export interface ActivityDay {
  /** local calendar date, YYYY-MM-DD */
  date: string
  totalHours: number
  buckets: ActivityBucket[]
  /** epoch seconds of the first / last work activity this day (personal
   *  projects excluded) — the workday span. 0 if there was none. */
  firstTs: number
  lastTs: number
  /** workday length: work activity merged across short breaks, so a coffee or a
   *  call still counts but an evening off doesn't. Excludes personal projects
   *  and never double-counts parallel sessions. */
  workHours: number
  /** epoch seconds of the window already settled in Jira (0 when none). Booking
   *  a day settles it up to its last activity, however many hours were booked. */
  settledFromTs: number
  settledToTs: number
  /** hours booked for that settled window */
  settledHours: number
  /** work hours after the settled window, rounded UP to the next 30 min — the
   *  default (editable) total to dispatch across the day's tickets. */
  suggestedHours: number
}

/** Single-word worklog category; the Jira worklog comment. */
export type WorklogActivity = 'coding' | 'investigate' | 'testing' | 'reviewing'

/** One prepared (not-yet-posted) Jira worklog line. */
export interface WorklogPlanEntry {
  /** local YYYY-MM-DD the work happened */
  date: string
  /** MTX-style Jira issue key */
  issueKey: string
  /** hours to log, a multiple of 0.5 */
  hours: number
  activity: WorklogActivity
}

/** The dispatch the user confirmed in the panel, handed to the assistant to
 *  post via the Atlassian MCP. Written to ~/.claude/activity-worklog-plan.json. */
export interface WorklogPlan {
  generatedAt: number
  entries: WorklogPlanEntry[]
}

/** A worklog the assistant already posted (idempotency + ✓ badges).
 *  Stored in ~/.claude/activity-worklog-log.json under { logged: [...] }. */
export interface LoggedWorklog {
  date: string
  issueKey: string
  hours: number
  activity: WorklogActivity
  worklogId: string
  at: number
}

/** A stretch of a day whose work has been settled in Jira — recorded when the
 *  panel books a day, so the rest of that day stops asking to be booked no
 *  matter how few hours were actually logged for it. Stored in
 *  ~/.claude/activity-worklog-coverage.json under { coverage: [...] }. */
export interface WorklogCoverage {
  /** local YYYY-MM-DD the settled work happened */
  date: string
  /** epoch seconds of the window this booking settled */
  fromTs: number
  toTs: number
  /** hours actually booked for the window */
  hours: number
  /** when it was recorded (epoch ms) */
  at: number
}

/** Whether the app has stored Jira credentials (and for whom). */
export interface JiraStatus {
  /** an API token is stored */
  connected: boolean
  /** Jira can be used through Claude Code's sign-in */
  claude: boolean
  email?: string
}

/** A worklog that already exists in Jira (mine, within the panel's range). */
export interface BookedWorklog {
  /** local YYYY-MM-DD derived from the worklog's `started` */
  date: string
  issueKey: string
  hours: number
  worklogId: string
  comment?: string
}

/** Outcome of posting one WorklogPlanEntry straight to Jira. */
export interface BookResult {
  date: string
  issueKey: string
  hours: number
  ok: boolean
  error?: string
}

/** Aggregated activity for the requested trailing window. */
export interface ActivityReport {
  /** number of days the window spans (1 = today, 7, 30) */
  rangeDays: number
  totalHours: number
  /** most recent day first */
  days: ActivityDay[]
  /** per-ticket totals across the whole window, biggest first */
  totals: ActivityBucket[]
}

/** A live pairing offer: what the phone needs, and how long it has. */
export interface PairingInfo {
  code: string
  expiresAt: number
  /** tailnet address to reach this host on, or null when there is no tailnet */
  host: string | null
  port: number
  hostName: string
}

export interface PairedDevice {
  deviceId: string
  name: string
  pairedAt: number
  lastSeen: number
}

export interface CompanionInfo {
  port: number
  host: string | null
  /** devices with a live, authenticated socket right now */
  connected: number
  devices: PairedDevice[]
}
