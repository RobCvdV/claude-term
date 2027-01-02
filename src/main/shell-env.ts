import { execFile } from 'child_process'
import { existsSync } from 'fs'
import { homedir } from 'os'
import { join, delimiter } from 'path'

let cachedEnv: NodeJS.ProcessEnv | null = null
let cachedClaudePath: string | null = null

/** The shell to assume: zsh on a Mac, the user's own elsewhere (bash on SteamOS). */
function defaultShell(): string {
  if (process.platform === 'darwin') return '/bin/zsh'
  return process.env.SHELL || '/bin/bash'
}

/**
 * macOS GUI apps don't inherit the login shell's PATH, so `claude`
 * (~/.local/bin) would be invisible. Capture the interactive login shell's
 * environment once and merge it over process.env.
 */
export async function loginShellEnv(): Promise<NodeJS.ProcessEnv> {
  if (cachedEnv) return cachedEnv
  const env = await new Promise<NodeJS.ProcessEnv>((resolve) => {
    execFile(
      defaultShell(),
      ['-ilc', 'env'],
      { timeout: 10_000, encoding: 'utf8' },
      (err, stdout) => {
        if (err || !stdout) return resolve({})
        const parsed: NodeJS.ProcessEnv = {}
        for (const line of stdout.split('\n')) {
          const eq = line.indexOf('=')
          if (eq > 0) parsed[line.slice(0, eq)] = line.slice(eq + 1)
        }
        resolve(parsed)
      }
    )
  })
  const PATH = withLoginPath(env.PATH, process.env.PATH)
  cachedEnv = { ...process.env, ...env, PATH }
  // every child, git included, needs it: git runs filters like git-lfs from PATH
  process.env.PATH = PATH
  return cachedEnv
}

/** Where Homebrew puts tools; kept on PATH even when the login shell can't be read. */
const TOOL_DIRS = ['/opt/homebrew/bin', '/usr/local/bin']

/** The login shell's PATH, then what the app had, then the tool dirs, without repeats. */
export function withLoginPath(login: string | undefined, current: string | undefined): string {
  const dirs = [login, current, TOOL_DIRS.join(delimiter)].flatMap((p) =>
    (p ?? '').split(delimiter)
  )
  return [...new Set(dirs.filter(Boolean))].join(delimiter)
}

/** The login-shell env once loginShellEnv() has resolved, else process.env. */
export function shellEnvSync(): NodeJS.ProcessEnv {
  return cachedEnv ?? process.env
}

export async function resolveShell(): Promise<string> {
  const env = await loginShellEnv()
  return env.SHELL || defaultShell()
}

export async function resolveClaudePath(): Promise<string> {
  if (cachedClaudePath) return cachedClaudePath
  const env = await loginShellEnv()
  for (const dir of (env.PATH ?? '').split(delimiter)) {
    const candidate = join(dir, 'claude')
    if (dir && existsSync(candidate)) {
      cachedClaudePath = candidate
      return candidate
    }
  }
  const fallback = join(homedir(), '.local', 'bin', 'claude')
  cachedClaudePath = fallback
  return fallback
}
