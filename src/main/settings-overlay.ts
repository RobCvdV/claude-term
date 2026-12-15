import { app } from 'electron'
import { chmodSync, copyFileSync, mkdirSync, writeFileSync } from 'fs'
import { basename, dirname, join } from 'path'
import { buildHooks } from './hook-config'
import { bashPath, resolveClaudePath } from './shell-env'

let forwarderPath: string | null = null
let sessionNamerPath: string | null = null
let bridgeModPath: string | null = null

/**
 * Packaged apps can't exec scripts from inside app.asar, so install the
 * forwarder into userData at startup (idempotent) and reference it there.
 */
export function installForwarder(): string {
  if (forwarderPath) return forwarderPath
  const source = join(__dirname, '../../resources/statusline-forwarder.sh')
  const dir = app.getPath('userData')
  mkdirSync(dir, { recursive: true })
  const dest = join(dir, 'statusline-forwarder.sh')
  copyFileSync(source, dest)
  chmodSync(dest, 0o755)
  forwarderPath = dest
  return dest
}

/**
 * Install the session-namer helper (see resources/session-name.sh) the same way
 * as the forwarder. The `claude` launcher calls it to derive a `--name` from the
 * tab's git branch, so sessions started here show up in the Claude app under the
 * branch name (e.g. bug/MTX-12345-broken-stuff) instead of an auto summary.
 */
export function installSessionNamer(): string {
  if (sessionNamerPath) return sessionNamerPath
  const source = join(__dirname, '../../resources/session-name.sh')
  const dir = app.getPath('userData')
  mkdirSync(dir, { recursive: true })
  const dest = join(dir, 'session-name.sh')
  copyFileSync(source, dest)
  chmodSync(dest, 0o755)
  sessionNamerPath = dest
  return dest
}

/**
 * Install the term-bridge mod (resources/term-bridge) into userData, where
 * `claude --plugin-dir` can load it: a plugin dir inside app.asar can't be read
 * by the CLI.
 */
export function installBridgeMod(): string {
  if (bridgeModPath) return bridgeModPath
  const source = join(__dirname, '../../resources/term-bridge')
  const dest = join(app.getPath('userData'), 'term-bridge')
  for (const file of ['.claude-plugin/plugin.json', 'hooks/hooks.json', 'hooks/register.ts']) {
    mkdirSync(dirname(join(dest, file)), { recursive: true })
    copyFileSync(join(source, file), join(dest, file))
  }
  bridgeModPath = dest
  return dest
}

/** How a tab's shell is started, from setupClaudeLauncher. */
export interface ShellLaunch {
  /** vars to merge into the PTY's environment */
  env: Record<string, string>
  /** the shell's arguments */
  args: string[]
  /** true when our startup file wraps `claude` and itself starts the resume,
   *  attach, setup or first prompt carried in CLAUDE_TERM_*; else the PTY has
   *  them typed in (see pty-manager) and `claude` runs unwrapped */
  hooked: boolean
}

export type ShellKind = 'zsh' | 'bash' | 'powershell' | 'cmd' | 'other'

export function shellKind(shell: string): ShellKind {
  const name = basename(shell.replace(/\\/g, '/')).toLowerCase()
  if (name.includes('zsh')) return 'zsh'
  if (name === 'bash' || name === 'bash.exe') return 'bash'
  if (name.startsWith('pwsh') || name.startsWith('powershell')) return 'powershell'
  if (name === 'cmd.exe' || name === 'cmd') return 'cmd'
  return 'other'
}

/**
 * The `claude` wrapper and the auto-start of a resume / attach / setup / first
 * prompt, shared by our zsh and bash startup files. Paths are already in the
 * form the shell takes (see bashPath).
 */
export function launcherScript(realClaude: string, namer: string, mod: string): string {
  return (
    `# claude-term: wrap claude so sessions started here light up the UI and\n` +
    `# carry the tab's branch name (via the session-namer) into the Claude app.\n` +
    `claude() {\n` +
    `  local __ctn; __ctn="$('${namer}' "$@")"\n` +
    `  if [[ -n "$__ctn" ]]; then\n` +
    `    "${realClaude}" --settings "$CLAUDE_TERM_SETTINGS" --plugin-dir '${mod}' --name "$__ctn" "$@"\n` +
    `  else\n` +
    `    "${realClaude}" --settings "$CLAUDE_TERM_SETTINGS" --plugin-dir '${mod}' "$@"\n` +
    `  fi\n` +
    `}\n` +
    `# claude-term: auto-restore a persisted session on launch, or start one with\n` +
    `# a first prompt. Only one of these vars is set, so normal shells never fire.\n` +
    `# ATTACH: the session became a daemon-managed background agent; it can't\n` +
    `# be --resume'd while alive, so reconnect with 'claude attach'. This uses\n` +
    `# the real binary (not our wrapper) — attach takes no --settings.\n` +
    `if [[ -n "$CLAUDE_TERM_SETUP" ]]; then\n` +
    `  __cts="$CLAUDE_TERM_SETUP"; unset CLAUDE_TERM_SETUP\n` +
    `  printf '%s\\n' "claude-term setup: $__cts"; eval "$__cts"; unset __cts\n` +
    `fi\n` +
    `if [[ -n "$CLAUDE_TERM_ATTACH" ]]; then\n` +
    `  __cta="$CLAUDE_TERM_ATTACH"; unset CLAUDE_TERM_ATTACH CLAUDE_TERM_RESUME CLAUDE_TERM_PROMPT\n` +
    `  "${realClaude}" attach "$__cta"; unset __cta\n` +
    `elif [[ -n "$CLAUDE_TERM_RESUME" ]]; then\n` +
    `  __ctr="$CLAUDE_TERM_RESUME"; __ctp="$CLAUDE_TERM_PROMPT"\n` +
    `  unset CLAUDE_TERM_RESUME CLAUDE_TERM_PROMPT\n` +
    `  if [[ -n "$__ctp" ]]; then claude --resume "$__ctr" "$__ctp"; else claude --resume "$__ctr"; fi\n` +
    `  unset __ctr __ctp\n` +
    `elif [[ -n "$CLAUDE_TERM_PROMPT" ]]; then\n` +
    `  __ctp="$CLAUDE_TERM_PROMPT"; unset CLAUDE_TERM_PROMPT\n` +
    `  claude "$__ctp"; unset __ctp\n` +
    `fi\n`
  )
}

/**
 * Set up a private startup environment so that running `claude` in the tab's
 * shell transparently gets our `--settings` overlay (so its hooks + statusline
 * feed this app, which is how we detect a session starting/ending and show the
 * UI). Returns how to start the shell.
 *
 * zsh: a private ZDOTDIR whose .zshrc sources the user's real config then
 * defines a `claude` function (a shell function beats PATH lookup, so it works
 * regardless of how the user's rc orders PATH). bash (Git Bash on Windows too):
 * the same function in a private --rcfile that first runs the login startup
 * files. Other shells (PowerShell, cmd, fish): plain, `claude` unwrapped.
 * Nothing in ~/ is modified.
 */
export async function setupClaudeLauncher(shell: string): Promise<ShellLaunch> {
  const kind = shellKind(shell)
  if (kind === 'powershell') return { env: {}, args: ['-NoLogo'], hooked: false }
  if (kind === 'cmd') return { env: {}, args: [], hooked: false }
  if (kind === 'other') return { env: {}, args: ['-il'], hooked: false }

  const realClaude = bashPath(await resolveClaudePath())
  const namer = bashPath(installSessionNamer())
  const mod = bashPath(installBridgeMod())
  const dir = app.getPath('userData')
  const launcher = launcherScript(realClaude, namer, mod)

  if (kind === 'zsh') {
    const zdotdir = join(dir, 'zdotdir')
    mkdirSync(zdotdir, { recursive: true })
    // .zshenv resets ZDOTDIR back to ours in case the user's config changes it,
    // so our .zshrc (with the claude function) is guaranteed to run.
    writeFileSync(
      join(zdotdir, '.zshenv'),
      `[[ -f "$HOME/.zshenv" ]] && source "$HOME/.zshenv"\nexport ZDOTDIR="${zdotdir}"\n`
    )
    writeFileSync(
      join(zdotdir, '.zprofile'),
      `[[ -f "$HOME/.zprofile" ]] && source "$HOME/.zprofile"\n`
    )
    writeFileSync(join(zdotdir, '.zlogin'), `[[ -f "$HOME/.zlogin" ]] && source "$HOME/.zlogin"\n`)
    writeFileSync(
      join(zdotdir, '.zshrc'),
      `[[ -f "$HOME/.zshrc" ]] && source "$HOME/.zshrc"\n` +
        `# claude-term: report the shell's folder (OSC 7) so the tab can be named after it.\n` +
        `__claude_term_cwd() { printf '\\e]7;file://%s%s\\a' "$HOST" "$PWD" }\n` +
        `autoload -Uz add-zsh-hook && add-zsh-hook chpwd __claude_term_cwd\n` +
        `__claude_term_cwd\n` +
        `# claude-term: report the command running in the shell, so a tab busy with\n` +
        `# a long script doesn't read as idle (base64: the command may hold escapes).\n` +
        `__claude_term_preexec() { printf '\\e]1337;ClaudeTermCmd=%s\\a' "$(print -rn -- "$1" | base64 | tr -d '\\n')" }\n` +
        `__claude_term_precmd() { printf '\\e]1337;ClaudeTermCmd=\\a' }\n` +
        `add-zsh-hook preexec __claude_term_preexec\n` +
        `add-zsh-hook precmd __claude_term_precmd\n` +
        launcher
    )
    return { env: { ZDOTDIR: zdotdir }, args: ['-il'], hooked: true }
  }

  // bash: --rcfile replaces ~/.bashrc, so run what a login shell would first
  // (Git Bash's own /etc/profile sets up its PATH and MSYS environment)
  const rcfile = join(dir, 'bashrc')
  writeFileSync(
    rcfile,
    `# claude-term: a login shell's startup files, then the claude wrapper.\n` +
      `[ -f /etc/profile ] && . /etc/profile\n` +
      `if [ -f "$HOME/.bash_profile" ]; then . "$HOME/.bash_profile"\n` +
      `elif [ -f "$HOME/.bash_login" ]; then . "$HOME/.bash_login"\n` +
      `elif [ -f "$HOME/.profile" ]; then . "$HOME/.profile"\n` +
      `fi\n` +
      `# claude-term: report the shell's folder (OSC 7) so the tab can be named after it.\n` +
      `__claude_term_cwd() { printf '\\e]7;file://%s%s\\a' "$HOSTNAME" "$PWD"; }\n` +
      `PROMPT_COMMAND="__claude_term_cwd\${PROMPT_COMMAND:+;$PROMPT_COMMAND}"\n` +
      launcher
  )
  return {
    // CHERE_INVOKING: Git Bash's /etc/profile would otherwise cd to $HOME
    env: process.platform === 'win32' ? { CHERE_INVOKING: '1' } : {},
    args: ['--rcfile', bashPath(rcfile), '-i'],
    hooked: true
  }
}

/**
 * Per-session settings passed via `claude --settings '<json>'`.
 * Never touches ~/.claude/settings.json: the statusLine is displaced for
 * this session only (forwarder POSTs the JSON to us and prints nothing),
 * and http hooks merge with — not replace — the user's own hooks.
 */
export function buildSettingsOverlay(port: number, tabId: string, token: string): string {
  const hookUrl = `http://127.0.0.1:${port}/hook?tab=${tabId}&token=${token}`
  return JSON.stringify({
    // quoted: userData is under "Application Support" (path contains a space)
    // and the statusLine command string is executed through a shell
    statusLine: { type: 'command', command: `'${bashPath(installForwarder())}'` },
    hooks: buildHooks(hookUrl)
  })
}
