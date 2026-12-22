import { basename } from 'path'
import { appSettings } from './app-settings'
import { remoteOf } from './work-start'
import type { WorktreeSet } from './worktree-set'

/** The setup commands for a set's folders, as one that runs in its main one. */
export async function setupFor(set: WorktreeSet): Promise<string | undefined> {
  const forRepo = async (path: string): Promise<string | undefined> => {
    const repo = (await remoteOf(path))?.repo
    return (repo && appSettings().worktreeSetup?.[repo]) || undefined
  }
  const [main, ...copies] = await Promise.all(
    [set.main, ...set.copies.map((c) => c.path)].map(forRepo)
  )
  const rest = copies.map((cmd, i) => cmd && `(cd '../${basename(set.copies[i].path)}' && ${cmd})`)
  return [main, ...rest].filter(Boolean).join('; ') || undefined
}
