import { readFileSync, statSync } from 'fs'
import { dirname, join } from 'path'

/** The checkout a folder belongs to, its main one for a worktree; null outside a repo. */
export function projectOf(folder: string): string | null {
  for (let dir = folder; ; dir = dirname(dir)) {
    const git = join(dir, '.git')
    try {
      if (statSync(git).isDirectory()) return dir
      // a worktree's .git is a file: "gitdir: <main checkout>/.git/worktrees/<name>"
      return (
        /^gitdir: (.*)\/\.git\/worktrees\/[^/]+\s*$/.exec(readFileSync(git, 'utf8'))?.[1] ?? dir
      )
    } catch {
      if (dirname(dir) === dir) return null
    }
  }
}
