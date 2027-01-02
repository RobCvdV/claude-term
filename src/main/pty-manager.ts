import { existsSync } from 'fs'
import * as pty from 'node-pty'
import { basename } from 'path'
import type { TabId, TabLaunch } from '../shared/types'
import { loginShellEnv, resolveClaudePath, resolveShell } from './shell-env'
import { buildSettingsOverlay, setupClaudeLauncher } from './settings-overlay'
import { extraFolders, setOf } from './worktree-set'
import { ReviveQueue } from './revive-queue'
import { flatText } from './tty-text'

/** Delay between the bracketed-paste close and the submitting \r, so the TUI
 *  ingests the paste as prompt text before Enter arrives. */
const SUBMIT_DELAY_MS = 50

/** After a bash-mode "!" keystroke, give the TUI a beat to switch modes before
 *  the pasted command arrives. */
const BANG_MODE_DELAY_MS = 100

/** Claude Code reads each pasted image path from disk *asynchronously* to build
 *  its [Image #N] chip; an Enter that arrives mid-read is dropped and the prompt
 *  never sends. Give image prompts a base grace period plus per-image slack. */
const IMAGE_SUBMIT_BASE_MS = 350
const IMAGE_SUBMIT_PER_IMAGE_MS = 300

/** For non-zsh shells we can't hook rc startup, so inject the resume command
 *  into the PTY once the shell has had time to become interactive. */
const RESUME_INJECT_MS = 1200

/** How long after a `--resume` we keep watching for the CLI refusing it because
 *  the session is running as a background agent (see watchBgRefusal). Long
 *  enough to cover a slow launch, short enough that the phrase can't be
 *  mistaken for the session's own later output. */
const REFUSAL_WATCH_MS = 30_000

/** The refusal, whitespace-stripped: "Session <id> is currently running as a
 *  background agent (bg). Use `claude agents` to find and attach to it, …" */
const BG_REFUSAL = 'iscurrentlyrunningasabackgroundagent'

/** Gap between two restored sessions starting (see ReviveQueue). */
const REVIVE_GAP_MS = 3000

/** Input held for a revive goes in when its session first reports; an attached
 *  agent never reports, so it goes in after this. */
const REVIVE_READY_FALLBACK_MS = 15_000

/**
 * Claude Code marks its own environment so a `claude` launched from within a
 * running session behaves as a *child* session — ephemeral id, no persisted
 * conversation. If claude-term itself is launched from inside a claude session
 * (or an integrated terminal running one), those markers leak into the shells
 * we spawn and quietly break session persistence + --resume. Scrub them so
 * every `claude` started in a tab is a clean top-level session.
 */
const NESTED_CLAUDE_ENV = [
  'CLAUDECODE',
  'CLAUDE_CODE_ENTRYPOINT',
  'CLAUDE_CODE_SESSION_ID',
  'CLAUDE_CODE_CHILD_SESSION',
  'CLAUDE_CODE_BRIDGE_SESSION_ID',
  'CLAUDE_CODE_EXECPATH'
]

interface TabPty {
  proc: pty.IPty
  cwd: string
  cols: number
  rows: number
  exited: boolean
  /** Set while we watch a just-issued `--resume` for the background-agent
   *  refusal; cleared once it fires or the window closes. */
  refusal: { sessionId: string; buf: string; timer: NodeJS.Timeout } | null
}

export class PtyManager {
  private tabs = new Map<TabId, TabPty>()
  private revives = new ReviveQueue(REVIVE_GAP_MS)
  /** keystrokes and size for a queued revive, applied once its shell exists */
  private heldKeys = new Map<TabId, string>()
  /** prompts for a revive, sent once its claude reports in */
  private heldPrompts = new Map<TabId, Array<() => void>>()
  private pendingSize = new Map<TabId, { cols: number; rows: number }>()
  /** revives whose spawn is in flight; false once the tab was closed meanwhile */
  private spawning = new Map<TabId, boolean>()
  /** spawned revives whose claude has not reported yet */
  private awaitingReady = new Map<TabId, NodeJS.Timeout>()
  private watchers = new Map<TabId, (data: string) => void>()

  constructor(
    private getServerInfo: () => { port: number; token: string },
    private emit: {
      data: (tabId: TabId, data: string) => void
      exit: (tabId: TabId, exitCode: number) => void
      /** A `--resume` was refused because the session is running as a
       *  background agent; ipc.ts resolves its job id and attaches instead. */
      resumeRefused?: (tabId: TabId, sessionId: string) => void
    }
  ) {}

  /**
   * Spawn the user's shell as a plain terminal. Running `claude` inside it is
   * wrapped (see setupClaudeLauncher) to inject our --settings overlay, so a
   * session's hooks/statusline feed this app and toggle the Claude UI. The
   * overlay JSON travels in CLAUDE_TERM_SETTINGS so the wrapper can add it.
   */
  /**
   * @param resume  session id to `claude --resume` (ordinary conversations)
   * @param attach  background-agent *job id* to `claude attach` instead. A
   *   session promoted to a daemon-managed background agent can't be resumed
   *   while the daemon keeps it alive (`--resume` errors "running as a
   *   background agent"); it must be attached. ipc.ts decides which to pass by
   *   consulting the live agent list. `resume` and `attach` are exclusive.
   * @param launch  setup command, and the first prompt for a new or resumed `claude`
   */
  async create(
    tabId: TabId,
    cwd: string,
    resume?: string,
    attach?: string,
    launch?: TabLaunch
  ): Promise<void> {
    const prompt = launch?.prompt
    const setup = launch?.setup
    const [env, shell] = await Promise.all([loginShellEnv(), resolveShell()])
    const launcherEnv = await setupClaudeLauncher(shell)
    const { port, token } = this.getServerInfo()
    const overlay = buildSettingsOverlay(
      port,
      tabId,
      token,
      setOf(cwd),
      extraFolders(cwd).filter(existsSync)
    )
    const existing = this.tabs.get(tabId)
    const pending = this.pendingSize.get(tabId)
    this.pendingSize.delete(tabId)
    const cols = existing?.cols ?? pending?.cols ?? 80
    const rows = existing?.rows ?? pending?.rows ?? 24
    if (this.spawning.get(tabId) === false) return
    const isZsh = basename(shell).includes('zsh')

    const spawnEnv: { [key: string]: string } = {
      ...env,
      ...launcherEnv,
      COLORTERM: 'truecolor',
      CLAUDE_TERM_TAB_ID: tabId,
      CLAUDE_TERM_PORT: String(port),
      CLAUDE_TERM_TOKEN: token,
      CLAUDE_TERM_SETTINGS: overlay
    }
    for (const key of NESTED_CLAUDE_ENV) delete spawnEnv[key]
    // zsh resumes/attaches via our .zshrc (no race); other shells get PTY
    // injection below. attach takes precedence over resume (mutually exclusive).
    if (attach && isZsh) spawnEnv.CLAUDE_TERM_ATTACH = attach
    else if (resume && isZsh) spawnEnv.CLAUDE_TERM_RESUME = resume
    // the prompt travels in the env, so no shell quoting is involved
    if (prompt) spawnEnv.CLAUDE_TERM_PROMPT = prompt
    if (setup) spawnEnv.CLAUDE_TERM_SETUP = setup
    if (launch?.claude && !prompt) spawnEnv.CLAUDE_TERM_START = '1'

    const rcfile = launcherEnv.CLAUDE_TERM_RCFILE
    const proc = pty.spawn(shell, rcfile ? ['--rcfile', rcfile, '-i'] : ['-il'], {
      name: 'xterm-256color',
      cols,
      rows,
      cwd,
      env: spawnEnv
    })

    const tab: TabPty = { proc, cwd, cols, rows, exited: false, refusal: null }
    this.tabs.set(tabId, tab)
    if (resume) this.watchBgRefusal(tab, resume)
    proc.onData((data) => {
      if (tab.refusal) this.checkBgRefusal(tabId, tab, data)
      this.watchers.get(tabId)?.(data)
      this.emit.data(tabId, data)
    })
    proc.onExit(({ exitCode }) => {
      tab.exited = true
      this.clearRefusalWatch(tab)
      this.emit.exit(tabId, exitCode)
    })

    if (!isZsh) {
      // attach bypasses our `claude` wrapper (which appends --settings): the
      // running agent already has its own settings, and `claude attach` rejects
      // extra flags. Resolve the real binary so the shim's PATH shadowing of
      // `claude` doesn't turn `claude attach` into `claude --settings … attach`.
      const realClaude = attach ? await resolveClaudePath() : null
      const arg = prompt ? ' "$CLAUDE_TERM_PROMPT"' : ''
      const run = attach
        ? `"${realClaude}" attach ${attach}`
        : resume
          ? `claude --resume ${resume}${arg}`
          : prompt || launch?.claude
            ? `claude${arg}`
            : ''
      const cmd = [setup && !attach ? 'eval "$CLAUDE_TERM_SETUP"' : '', run]
        .filter(Boolean)
        .join('; ')
      if (cmd) {
        setTimeout(() => {
          const current = this.tabs.get(tabId)
          if (current && !current.exited) current.proc.write(`${cmd}\r`)
        }, RESUME_INJECT_MS)
      }
    }
  }

  /**
   * A session that was promoted to a daemon-managed background agent can only be
   * attached, never `--resume`d — and whether it counts as "running" is the
   * daemon's call at that instant, so our pre-flight check (ipc.ts) can lose the
   * race and pick a resume the CLI then refuses. Watch the tab's output for that
   * refusal and hand it back to ipc.ts, which attaches instead: without this the
   * tab is left as a bare shell showing an error, and the conversation looks lost.
   */
  private watchBgRefusal(tab: TabPty, sessionId: string): void {
    tab.refusal = {
      sessionId,
      buf: '',
      timer: setTimeout(() => this.clearRefusalWatch(tab), REFUSAL_WATCH_MS)
    }
  }

  private clearRefusalWatch(tab: TabPty): void {
    if (!tab.refusal) return
    clearTimeout(tab.refusal.timer)
    tab.refusal = null
  }

  /** Stop watching a tab for the refusal. Called once a real session reports in
   *  (see ipc.ts): the refusal can only precede that, so anything the session
   *  itself writes about background agents must not be mistaken for it. */
  stopRefusalWatch(tabId: TabId): void {
    const tab = this.tabs.get(tabId)
    if (tab) this.clearRefusalWatch(tab)
  }

  /** Both the refusal phrase and the resumed session id must appear before we
   *  act, in the whole accumulated tail (see flatText). */
  private checkBgRefusal(tabId: TabId, tab: TabPty, data: string): void {
    const watch = tab.refusal
    if (!watch) return
    watch.buf = (watch.buf + data).slice(-8192)
    const clean = flatText(watch.buf)
    if (!clean.includes(BG_REFUSAL) || !clean.includes(watch.sessionId)) return
    const sessionId = watch.sessionId
    this.clearRefusalWatch(tab)
    this.emit.resumeRefused?.(tabId, sessionId)
  }

  /** Attach a background agent in a tab whose shell is already sitting at a
   *  prompt (recovery after a refused resume). Bypasses the `claude` wrapper:
   *  `claude attach` takes no --settings (see create). */
  async attachInPlace(tabId: TabId, jobId: string): Promise<void> {
    const tab = this.tabs.get(tabId)
    if (!tab || tab.exited) return
    const realClaude = await resolveClaudePath()
    const current = this.tabs.get(tabId)
    if (current && !current.exited) current.proc.write(`"${realClaude}" attach ${jobId}\r`)
  }

  /** See the tab's output from now on; returns the stop. One watcher per tab. */
  watch(tabId: TabId, onData: (data: string) => void): () => void {
    this.watchers.set(tabId, onData)
    return () => void this.watchers.delete(tabId)
  }

  /** Follow the tab's home folder when it moves (see StatusServer.moveHome),
   *  so a respawn lands there. */
  setCwd(tabId: TabId, cwd: string): void {
    const tab = this.tabs.get(tabId)
    if (tab) tab.cwd = cwd
  }

  /** Respawn a fresh shell in the same tab/cwd, optionally straight into claude. */
  async restart(tabId: TabId, start?: TabLaunch & { resume?: string }): Promise<void> {
    const tab = this.tabs.get(tabId)
    if (!tab) return
    if (!tab.exited) tab.proc.kill()
    await this.create(tabId, tab.cwd, start?.resume, undefined, start)
  }

  /** Spawn a restored session through the revive queue instead of right away. */
  queueRevive(tabId: TabId, spawn: () => Promise<void>): void {
    this.revives.add(tabId, async () => {
      this.spawning.set(tabId, true)
      try {
        await spawn()
      } finally {
        const alive = this.spawning.get(tabId)
        this.spawning.delete(tabId)
        const size = this.pendingSize.get(tabId)
        const keys = this.heldKeys.get(tabId)
        this.pendingSize.delete(tabId)
        this.heldKeys.delete(tabId)
        if (!alive) this.kill(tabId)
        else {
          if (size) this.resize(tabId, size.cols, size.rows)
          if (keys) this.write(tabId, keys)
          const timer = setTimeout(() => this.sessionReady(tabId), REVIVE_READY_FALLBACK_MS)
          this.awaitingReady.set(tabId, timer)
        }
      }
    })
  }

  /** A revived session reported in: prompts held for it can go in now. */
  sessionReady(tabId: TabId): void {
    const timer = this.awaitingReady.get(tabId)
    if (!timer) return
    clearTimeout(timer)
    this.awaitingReady.delete(tabId)
    const held = this.heldPrompts.get(tabId) ?? []
    this.heldPrompts.delete(tabId)
    for (const apply of held) apply()
  }

  /** The tab was closed while its queued revive was spawning. */
  closedDuringRevive(tabId: TabId): boolean {
    return this.spawning.get(tabId) === false
  }

  /** Start a queued revive now (its tab was opened or written to). */
  promote(tabId: TabId): void {
    this.revives.promote(tabId)
  }

  private beforeSpawn(tabId: TabId): boolean {
    return this.revives.has(tabId) || !!this.spawning.get(tabId)
  }

  write(tabId: TabId, data: string): void {
    const tab = this.tabs.get(tabId)
    if (tab && !tab.exited) tab.proc.write(data)
    else if (!tab && this.beforeSpawn(tabId)) {
      this.heldKeys.set(tabId, (this.heldKeys.get(tabId) ?? '') + data)
      this.revives.promote(tabId)
    }
  }

  /** Inject a (possibly multiline) prompt: bracketed paste, then submit. When
   *  the prompt carries images, wait longer before Enter so Claude Code finishes
   *  reading them into [Image #N] chips (see IMAGE_SUBMIT_* above).
   *  Returns false when the tab has no terminal to take it. */
  injectPrompt(tabId: TabId, text: string, imageCount = 0): boolean {
    const tab = this.tabs.get(tabId)
    if (text && (this.beforeSpawn(tabId) || this.awaitingReady.has(tabId))) {
      const list = this.heldPrompts.get(tabId) ?? []
      list.push(() => void this.injectPrompt(tabId, text, imageCount))
      this.heldPrompts.set(tabId, list)
      this.revives.promote(tabId)
      return true
    }
    if (!tab || tab.exited || !text) return false
    // A leading "!" only enters bash mode as a real keystroke — inside a
    // bracketed paste it stays literal text and the line goes to Claude as a
    // message instead of running.
    const bang = text.startsWith('!') && !text.includes('\n')
    const body = bang ? text.slice(1) : text
    const paste = (): void => {
      const current = this.tabs.get(tabId)
      if (!current || current.exited) return
      current.proc.write(`\x1b[200~${body}\x1b[201~`)
      const delay =
        imageCount > 0
          ? IMAGE_SUBMIT_BASE_MS + imageCount * IMAGE_SUBMIT_PER_IMAGE_MS
          : SUBMIT_DELAY_MS
      setTimeout(() => {
        const cur = this.tabs.get(tabId)
        if (cur && !cur.exited) cur.proc.write('\r')
      }, delay)
    }
    if (bang) {
      tab.proc.write('!')
      setTimeout(paste, BANG_MODE_DELAY_MS)
    } else {
      paste()
    }
    return true
  }

  resize(tabId: TabId, cols: number, rows: number): void {
    const tab = this.tabs.get(tabId)
    if (!tab) {
      if (this.revives.has(tabId) || this.spawning.get(tabId))
        this.pendingSize.set(tabId, { cols, rows })
      return
    }
    tab.cols = cols
    tab.rows = rows
    if (!tab.exited) tab.proc.resize(cols, rows)
  }

  isBusyCandidate(tabId: TabId): boolean {
    const tab = this.tabs.get(tabId)
    return !!tab && !tab.exited
  }

  /** The tab's shell process id, while it runs. */
  pid(tabId: TabId): number | null {
    const tab = this.tabs.get(tabId)
    return tab && !tab.exited ? tab.proc.pid : null
  }

  kill(tabId: TabId): void {
    if (this.spawning.has(tabId)) this.spawning.set(tabId, false)
    this.revives.cancel(tabId)
    this.heldKeys.delete(tabId)
    this.heldPrompts.delete(tabId)
    this.pendingSize.delete(tabId)
    clearTimeout(this.awaitingReady.get(tabId))
    this.awaitingReady.delete(tabId)
    const tab = this.tabs.get(tabId)
    if (tab && !tab.exited) tab.proc.kill()
    this.tabs.delete(tabId)
  }

  /** Resolves when the tab's shell is gone, or after a while; ask before killing it. */
  exited(tabId: TabId, timeoutMs = 5_000): Promise<void> {
    const tab = this.tabs.get(tabId)
    if (!tab || tab.exited) return Promise.resolve()
    return Promise.race([
      new Promise<void>((resolve) => tab.proc.onExit(() => resolve())),
      new Promise<void>((resolve) => setTimeout(resolve, timeoutMs))
    ])
  }

  /** Kill every pty and resolve once each exit callback has been delivered.
   *  Quitting while node-pty's exit events are still queued aborts the whole
   *  process: the ThreadSafeFunction fires into the dying Node environment and
   *  the resulting napi throw terminates (SIGABRT). */
  disposeAll(timeoutMs = 1500): Promise<void> {
    this.revives.clear()
    this.heldKeys.clear()
    this.heldPrompts.clear()
    this.pendingSize.clear()
    for (const id of this.spawning.keys()) this.spawning.set(id, false)
    for (const timer of this.awaitingReady.values()) clearTimeout(timer)
    this.awaitingReady.clear()
    const pending: Promise<void>[] = []
    for (const [tabId, tab] of this.tabs) {
      if (!tab.exited) {
        pending.push(new Promise((resolve) => tab.proc.onExit(() => resolve())))
        try {
          tab.proc.kill()
        } catch {
          /* already dead — its exit event resolves the waiter */
        }
      }
      this.tabs.delete(tabId)
    }
    if (pending.length === 0) return Promise.resolve()
    // Backstop: a wedged shell must not hold the quit hostage.
    return Promise.race([
      Promise.all(pending).then(() => undefined),
      new Promise<void>((resolve) => setTimeout(resolve, timeoutMs))
    ])
  }
}
