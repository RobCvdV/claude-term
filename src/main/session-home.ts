import { existsSync, readdirSync, readFileSync } from 'fs'
import { homedir } from 'os'
import { basename, dirname, join, resolve } from 'path'
import { claudeConfigDir } from './claude-dir'

/** Where the session's transcript lives, or null when none exists. */
export function transcriptPathFor(
  sessionId: string,
  projectsDir = join(claudeConfigDir(), 'projects')
): string | null {
  let dirs: string[]
  try {
    dirs = readdirSync(projectsDir)
  } catch {
    return null
  }
  const file = `${sessionId}.jsonl`
  for (const d of dirs) {
    const path = join(projectsDir, d, file)
    if (existsSync(path)) return path
  }
  return null
}

/**
 * The directory a conversation lives in — its project dir, which is what the
 * transcript's parent folder name encodes. `claude --resume` from any other
 * directory re-homes the whole conversation (the CLI moves its transcript to
 * the launch dir), so restore must resume from here — not from wherever the
 * tab happens to spawn.
 *
 * Each record's `cwd` is the session's LIVE shell cwd, which visits other
 * workspace repos as the session works — so the last record's cwd is NOT the
 * home (a multi-repo session that quit while its shell sat in another repo
 * used to get re-homed there on restore). The home is the newest record cwd
 * that encodes to the folder the transcript actually lives in.
 * Null when the transcript is missing, unreadable, or never mentions it.
 */
export function sessionHomeDir(
  sessionId: string,
  projectsDir = join(claudeConfigDir(), 'projects')
): string | null {
  const path = transcriptPathFor(sessionId, projectsDir)
  return path ? homeCwd(path, basename(dirname(path))) : null
}

/** Every Claude config dir on this Mac that has sessions: one per login. */
export function configDirs(home = homedir()): string[] {
  const dirs = readdirSync(home)
    .filter((name) => /^\.claude(-|$)/.test(name))
    .sort()
    .map((name) => join(home, name))
  return dirs.filter((dir) => existsSync(join(dir, 'projects')))
}

/** The folder of a session claude-term has no record of, from its transcript; null when there is none. */
export async function foundHome(
  sessionId: string,
  dirs: string[],
  configDirOf: (folder: string) => Promise<string>
): Promise<{ folder: string } | { error: string } | null> {
  if (!/^[\w-]+$/.test(sessionId)) return null
  for (const dir of dirs) {
    const folder = sessionHomeDir(sessionId, join(dir, 'projects'))
    if (!folder) continue
    if (!existsSync(folder)) return { error: `its folder ${folder} is gone` }
    // resumed there, Claude would look for it under that login only
    if (resolve(await configDirOf(folder)) !== resolve(dir))
      return { error: `it was made with another Claude login than ${folder} uses now` }
    return { folder }
  }
  return null
}

/** Claude Code's project-folder encoding: every non-alphanumeric char → '-'. */
export function encodeProjectDir(path: string): string {
  return path.replace(/[^A-Za-z0-9]/g, '-')
}

function homeCwd(path: string, folderName: string): string | null {
  let text: string
  try {
    text = readFileSync(path, 'utf8')
  } catch {
    return null
  }
  const lines = text.split('\n')
  for (let i = lines.length - 1; i >= 0; i--) {
    const line = lines[i].trim()
    if (!line) continue
    try {
      const cwd = (JSON.parse(line) as { cwd?: unknown }).cwd
      if (typeof cwd === 'string' && cwd && encodeProjectDir(cwd) === folderName) return cwd
    } catch {
      // partial/corrupt trailing line — keep walking up
    }
  }
  return null
}
