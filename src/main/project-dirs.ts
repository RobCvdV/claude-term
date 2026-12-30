import { existsSync, readFileSync } from 'fs'
import { homedir } from 'os'
import { basename, dirname, isAbsolute, join, resolve } from 'path'
import { readProjectSettings } from './project-settings'

/** The main checkout's root when `cwd` is in a linked worktree, else its own; null outside git. */
export function mainCheckout(cwd: string): string | null {
  for (let dir = cwd; ; dir = dirname(dir)) {
    const git = join(dir, '.git')
    if (existsSync(git)) {
      try {
        const gitDir = resolve(dir, /^gitdir: (.+)/.exec(readFileSync(git, 'utf8'))![1].trim())
        const common = resolve(gitDir, readFileSync(join(gitDir, 'commondir'), 'utf8').trim())
        return basename(common) === '.git' ? dirname(common) : dir
      } catch {
        return dir // a folder: the main checkout itself
      }
    }
    if (dir === dirname(dir)) return null
  }
}

function absolute(dir: string, base: string): string {
  const expanded = dir === '~' || dir.startsWith('~/') ? join(homedir(), dir.slice(1)) : dir
  return isAbsolute(expanded) ? expanded : resolve(base, expanded)
}

/**
 * The project's extra folders: additionalDirectories from its Claude settings files,
 * and the main checkout's own `extraFolders`, which Claude Code doesn't know of. The statusline
 * payload's added_dirs only carries runtime /add-dir entries — settings-sourced
 * working dirs never appear there, so the status bar must learn them from the
 * files. A worktree's session gets the main checkout's local settings.
 * Comment-bearing settings files fail JSON.parse and are skipped.
 */
export function settingsAddedDirs(cwd: string): string[] {
  const out: string[] = []
  const main = mainCheckout(cwd) ?? cwd
  const local = [cwd, main].map((d) => join(d, '.claude/settings.local.json'))
  for (const file of new Set([join(cwd, '.claude/settings.json'), ...local])) {
    let dirs: unknown
    try {
      const parsed = JSON.parse(readFileSync(file, 'utf8')) as {
        permissions?: { additionalDirectories?: unknown }
      }
      dirs = parsed.permissions?.additionalDirectories
    } catch {
      continue
    }
    if (!Array.isArray(dirs)) continue
    for (const d of dirs) {
      if (typeof d !== 'string' || !d) continue
      out.push(absolute(d, cwd))
    }
  }
  for (const d of readProjectSettings(main).extraFolders ?? []) out.push(absolute(d, main))
  return [...new Set(out)]
}
