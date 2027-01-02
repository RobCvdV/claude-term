import { app } from 'electron'
import { chmodSync, copyFileSync, mkdirSync, writeFileSync } from 'fs'
import { basename, dirname, join } from 'path'
import { buildHooks } from './hook-config'
import { resolveClaudePath } from './shell-env'
import type { WorktreeSet } from './worktree-set'

let forwarderPath: string | null = null
const modPaths = new Map<string, string>()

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

const MOD_FILES = {
  'term-bridge': ['.claude-plugin/plugin.json', 'hooks/hooks.json', 'hooks/register.ts'],
  'mcp-relay': [
    '.claude-plugin/plugin.json',
    'hooks/hooks.json',
    'hooks/register.ts',
    'hooks/allowed.ts'
  ]
}

/**
 * Install one of our mods (resources/<name>) into userData, where
 * `claude --plugin-dir` can load it: a plugin dir inside app.asar can't be read
 * by the CLI.
 */
export function installMod(name: keyof typeof MOD_FILES): string {
  const known = modPaths.get(name)
  if (known) return known
  const source = join(__dirname, '../../resources', name)
  const dest = join(app.getPath('userData'), name)
  for (const file of MOD_FILES[name]) {
    mkdirSync(dirname(join(dest, file)), { recursive: true })
    copyFileSync(join(source, file), join(dest, file))
  }
  modPaths.set(name, dest)
  return dest
}

/**
 * Set up a private startup environment so that running `claude` in the tab's
 * shell transparently gets our `--settings` overlay (so its hooks + statusline
 * feed this app, which is how we detect a session starting/ending and show the
 * UI). Returns env vars to merge into the PTY.
 *
 * zsh: a private ZDOTDIR whose .zshrc sources the user's real config then
 * defines a `claude` function (a shell function beats PATH lookup, so it works
 * regardless of how the user's rc orders PATH). bash on Linux: the same through
 * a private --rcfile, whose path is returned. Other shells: a PATH shim
 * (best effort). Nothing in ~/ is modified.
 */
export async function setupClaudeLauncher(shell: string): Promise<Record<string, string>> {
  const realClaude = await resolveClaudePath()
  const mod = installMod('term-bridge')
  const dir = app.getPath('userData')

  if (basename(shell).includes('zsh')) {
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
        `# claude-term: wrap claude so sessions started here light up the UI.\n` +
        `claude() {\n` +
        `  "${realClaude}" --settings "$CLAUDE_TERM_SETTINGS" --plugin-dir '${mod}' "$@"\n` +
        `}\n` +
        `# claude-term: auto-restore a persisted session on launch, or start one with\n` +
        `# a first prompt. Only one of these vars is set, so normal shells never fire.\n` +
        `# ATTACH: the session became a daemon-managed background agent; it can't\n` +
        `# be --resume'd while alive, so reconnect with 'claude attach'. This uses\n` +
        `# the real binary (not our wrapper) — attach takes no --settings.\n` +
        `if [[ -n "$CLAUDE_TERM_SETUP" ]]; then\n` +
        `  __cts="$CLAUDE_TERM_SETUP"; unset CLAUDE_TERM_SETUP\n` +
        `  print -r -- "claude-term setup: $__cts"; eval "$__cts"; unset __cts\n` +
        `fi\n` +
        `if [[ -n "$CLAUDE_TERM_ATTACH" ]]; then\n` +
        `  __cta="$CLAUDE_TERM_ATTACH"; unset CLAUDE_TERM_ATTACH CLAUDE_TERM_RESUME CLAUDE_TERM_PROMPT CLAUDE_TERM_START\n` +
        `  "${realClaude}" attach "$__cta"; unset __cta\n` +
        `elif [[ -n "$CLAUDE_TERM_RESUME" ]]; then\n` +
        `  __ctr="$CLAUDE_TERM_RESUME"; __ctp="$CLAUDE_TERM_PROMPT"\n` +
        `  unset CLAUDE_TERM_RESUME CLAUDE_TERM_PROMPT CLAUDE_TERM_START\n` +
        `  if [[ -n "$__ctp" ]]; then claude --resume "$__ctr" "$__ctp"; else claude --resume "$__ctr"; fi\n` +
        `  unset __ctr __ctp\n` +
        `elif [[ -n "$CLAUDE_TERM_PROMPT" ]]; then\n` +
        `  __ctp="$CLAUDE_TERM_PROMPT"; unset CLAUDE_TERM_PROMPT CLAUDE_TERM_START\n` +
        `  claude "$__ctp"; unset __ctp\n` +
        `elif [[ -n "$CLAUDE_TERM_START" ]]; then\n` +
        `  unset CLAUDE_TERM_START; claude\n` +
        `fi\n`
    )
    return { ZDOTDIR: zdotdir }
  }

  if (process.platform === 'linux' && basename(shell) === 'bash') {
    const rcfile = join(dir, 'bashrc')
    writeFileSync(rcfile, bashRc(realClaude, mod))
    return { CLAUDE_TERM_RCFILE: rcfile }
  }

  // fallback: PATH shim
  const binDir = join(dir, 'bin')
  mkdirSync(binDir, { recursive: true })
  const shim = join(binDir, 'claude')
  writeFileSync(
    shim,
    `#!/bin/bash\n` +
      `exec "${realClaude}" --settings "$CLAUDE_TERM_SETTINGS" --plugin-dir '${mod}' "$@"\n`
  )
  chmodSync(shim, 0o755)
  return { CLAUDE_TERM_BIN: binDir }
}

/**
 * `bash --rcfile` is ignored by a login shell, so this reads the login files
 * itself, then adds what the zsh setup adds: the folder report and `claude`.
 */
export function bashRc(realClaude: string, mod: string): string {
  return (
    `[ -f /etc/profile ] && . /etc/profile\n` +
    `if [ -f "$HOME/.bash_profile" ]; then . "$HOME/.bash_profile"\n` +
    `elif [ -f "$HOME/.bash_login" ]; then . "$HOME/.bash_login"\n` +
    `elif [ -f "$HOME/.profile" ]; then . "$HOME/.profile"\n` +
    `elif [ -f "$HOME/.bashrc" ]; then . "$HOME/.bashrc"\n` +
    `fi\n` +
    `__claude_term_cwd() { local s=$?; printf '\\e]7;file://%s%s\\a' "$HOSTNAME" "$PWD"; return $s; }\n` +
    `PROMPT_COMMAND="__claude_term_cwd\${PROMPT_COMMAND:+;$PROMPT_COMMAND}"\n` +
    `claude() {\n` +
    `  "${realClaude}" --settings "$CLAUDE_TERM_SETTINGS" --plugin-dir '${mod}' "$@"\n` +
    `}\n`
  )
}

/**
 * Per-session settings passed via `claude --settings '<json>'`.
 * Never touches ~/.claude/settings.json: the statusLine is displaced for
 * this session only (forwarder POSTs the JSON to us and prints nothing),
 * and http hooks merge with — not replace — the user's own hooks.
 */
export function buildSettingsOverlay(
  port: number,
  tabId: string,
  token: string,
  set: WorktreeSet | null = null,
  folders: string[] = []
): string {
  const hookUrl = `http://127.0.0.1:${port}/hook?tab=${tabId}&token=${token}`
  return JSON.stringify({
    // quoted: userData is under "Application Support" (path contains a space)
    // and the statusLine command string is executed through a shell
    statusLine: { type: 'command', command: `'${installForwarder()}'` },
    hooks: buildHooks(hookUrl),
    // a session moved to the background loses the tab's env, but keeps its settings
    env: {
      CLAUDE_TERM_TAB_ID: tabId,
      CLAUDE_TERM_PORT: String(port),
      CLAUDE_TERM_TOKEN: token
    },
    ...(folders.length || set?.copies.length
      ? {
          permissions: {
            additionalDirectories: folders,
            // Claude Code adds the originals by itself when its own settings list them
            ...(set?.copies.length ? { ask: set.copies.map((c) => `Edit(/${c.original}/**)`) } : {})
          }
        }
      : {})
  })
}
