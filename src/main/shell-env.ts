import { execFile } from 'child_process'
import { existsSync } from 'fs'
import { homedir } from 'os'
import { join, delimiter, win32 } from 'path'

let cachedEnv: NodeJS.ProcessEnv | null = null
let cachedClaudePath: string | null = null

/**
 * macOS GUI apps don't inherit the login shell's PATH, so `claude`
 * (~/.local/bin) would be invisible. Capture the interactive login shell's
 * environment once and merge it over process.env.
 */
export async function loginShellEnv(): Promise<NodeJS.ProcessEnv> {
  if (cachedEnv) return cachedEnv
  // Windows GUI apps inherit the full user PATH already, and there is no zsh
  if (process.platform === 'win32') {
    cachedEnv = { ...process.env }
    return cachedEnv
  }
  const env = await new Promise<NodeJS.ProcessEnv>((resolve) => {
    execFile('/bin/zsh', ['-ilc', 'env'], { timeout: 10_000, encoding: 'utf8' }, (err, stdout) => {
      if (err || !stdout) return resolve({})
      const parsed: NodeJS.ProcessEnv = {}
      for (const line of stdout.split('\n')) {
        const eq = line.indexOf('=')
        if (eq > 0) parsed[line.slice(0, eq)] = line.slice(eq + 1)
      }
      resolve(parsed)
    })
  })
  cachedEnv = { ...process.env, ...env }
  return cachedEnv
}

/** The login-shell env once loginShellEnv() has resolved, else process.env. */
export function shellEnvSync(): NodeJS.ProcessEnv {
  return cachedEnv ?? process.env
}

export async function resolveShell(): Promise<string> {
  const env = await loginShellEnv()
  if (process.platform === 'win32') return windowsShell(env)
  return env.SHELL || '/bin/zsh'
}

/**
 * The shell a tab runs on Windows: Git Bash, the same bash Claude Code itself
 * needs there, so the launcher, statusline forwarder and session namer (all bash
 * scripts) work as on a Mac. Without Git, PowerShell: a working terminal, but
 * `claude` started in it isn't wired to the app's status bar.
 */
export function windowsShell(
  env: NodeJS.ProcessEnv,
  exists: (path: string) => boolean = existsSync
): string {
  const bash = findGitBash(env, exists)
  if (bash) return bash
  const systemRoot = env.SystemRoot || env.SYSTEMROOT || 'C:\\Windows'
  const ps = win32.join(systemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe')
  return exists(ps) ? ps : env.ComSpec || env.COMSPEC || 'cmd.exe'
}

/** Git for Windows' bash.exe — never System32's bash.exe, which is WSL. */
export function findGitBash(
  env: NodeJS.ProcessEnv,
  exists: (path: string) => boolean = existsSync
): string | null {
  const candidates: string[] = []
  // the variable Claude Code itself reads to find Git Bash
  if (env.CLAUDE_CODE_GIT_BASH_PATH) candidates.push(env.CLAUDE_CODE_GIT_BASH_PATH)
  for (const root of [env.ProgramFiles, env['ProgramFiles(x86)'], env.ProgramW6432]) {
    if (root) candidates.push(win32.join(root, 'Git', 'bin', 'bash.exe'))
  }
  if (env.LOCALAPPDATA)
    candidates.push(win32.join(env.LOCALAPPDATA, 'Programs', 'Git', 'bin', 'bash.exe'))
  // git.exe on PATH lives in <Git>\cmd (or <Git>\bin, <Git>\mingw64\bin)
  for (const dir of (env.PATH ?? env.Path ?? '').split(win32.delimiter)) {
    if (!dir || !exists(win32.join(dir, 'git.exe'))) continue
    candidates.push(win32.join(dir, 'bash.exe'), win32.join(win32.dirname(dir), 'bin', 'bash.exe'))
    candidates.push(win32.join(win32.dirname(win32.dirname(dir)), 'bin', 'bash.exe'))
  }
  return candidates.find((c) => !/[\\/]system32[\\/]/i.test(c) && exists(c)) ?? null
}

/** A path as written inside a bash script: Git Bash takes C:/x but not C:\x everywhere. */
export function bashPath(path: string): string {
  return process.platform === 'win32' ? path.replace(/\\/g, '/') : path
}

export async function resolveClaudePath(): Promise<string> {
  if (cachedClaudePath) return cachedClaudePath
  const env = await loginShellEnv()
  const names = process.platform === 'win32' ? ['claude.exe', 'claude.cmd'] : ['claude']
  for (const dir of (env.PATH ?? env.Path ?? '').split(delimiter)) {
    for (const name of names) {
      const candidate = join(dir, name)
      if (dir && existsSync(candidate)) {
        cachedClaudePath = candidate
        return candidate
      }
    }
  }
  const fallback = join(homedir(), '.local', 'bin', names[0])
  cachedClaudePath = fallback
  return fallback
}
