import { git } from './jira-start'
import { claim, handOver, isReserved, release } from './worktree-claim'
import {
  copiesFor,
  createSet,
  dropNotes,
  mainClone,
  mainRef,
  othersIn,
  setOf,
  unsaved,
  WORKTREE_ADD_MS,
  worktreePaths,
  type WorktreeSet
} from './worktree-set'
import { lastUsed, settledWork } from './worktree-work'

/** Whether a session works in the folder, or in one inside it. */
export type InUse = (dir: string) => boolean

/** What gets checked out: a branch (new ones start at `base`), or `base` itself. */
export interface Target {
  branch: string | null
  exists?: boolean
  base: string | null
}

/** A set for new work: a finished one that nobody uses, else a new one. */
export async function readySet(
  repo: string,
  target: Target,
  inUse?: InUse
): Promise<{ set: WorktreeSet; reused: boolean }> {
  const root = await mainClone(repo)
  // `HEAD` would be the old work's in a used one
  if (inUse && (target.exists || (target.base && target.base !== 'HEAD'))) {
    const set = await reuse(root, target, inUse, setOf(repo)?.dir)
    if (set) return { set, reused: true }
  }
  const { branch, exists, base } = target
  const set = await createSet(root, (path) => {
    if (!branch) return ['--detach', path, base ?? 'HEAD']
    if (exists) return [path, branch]
    return [...(base ? ['--no-track'] : []), '-b', branch, path, ...(base ? [base] : [])]
  })
  return { set, reused: false }
}

/** The repo's finished sets, `first` and then the last used ones first: they are the most up to date. */
async function idleSets(root: string, inUse: InUse, first?: string): Promise<WorktreeSet[]> {
  const wanted = await copiesFor(root)
  const sets = (await worktreePaths(root)).flatMap((path) => {
    const set = setOf(path)
    return set?.main === path && isFree(set, inUse) ? [set] : []
  })
  const fit = sets.filter((set) =>
    wanted.every((w) => set.copies.some((c) => c.original === w.original))
  )
  const done = await Promise.all(
    fit.map(async (set) => (await settledWork(set.main)).stage === 'done')
  )
  const rank = (set: WorktreeSet): number =>
    set.dir === first ? Infinity : (lastUsed(set.main) ?? 0)
  return fit.filter((_, i) => done[i]).sort((a, b) => (rank(b) > rank(a) ? 1 : -1))
}

const isFree = (set: WorktreeSet, inUse: InUse): boolean =>
  !isReserved(set.dir) && !inUse(set.dir) && !othersIn(set).length

async function reuse(
  root: string,
  target: Target,
  inUse: InUse,
  first?: string
): Promise<WorktreeSet | null> {
  for (const set of await idleSets(root, inUse, first).catch(() => [])) {
    if (!isFree(set, inUse) || !claim(set.dir)) continue
    try {
      if ((await settledWork(set.main)).stage !== 'done' || inUse(set.dir)) throw new Error('taken')
      await checkout(set, target)
      handOver(set.dir, true)
      return set
    } catch {
      // nothing in it is lost: try the next one
      release(set.dir)
    }
  }
  return null
}

async function mustBeSaved(path: string): Promise<void> {
  const why = await unsaved(path)
  if (why) throw new Error(`${path} has ${why}`)
}

/** Put a set's copies back on their main branch; throws before touching one with unsaved work. */
export async function resetCopies(set: WorktreeSet): Promise<void> {
  await Promise.all(set.copies.map((c) => mustBeSaved(c.path)))
  const reset = await Promise.allSettled(
    set.copies.map(async ({ path }) =>
      git(path, ['switch', '--detach', await mainRef(path)], WORKTREE_ADD_MS)
    )
  )
  const failed = reset.find((r) => r.status === 'rejected')
  if (failed) throw failed.reason
}

async function checkout(set: WorktreeSet, { branch, exists, base }: Target): Promise<void> {
  await mustBeSaved(set.main)
  // before the main one: a failure must not leave a new branch behind
  await resetCopies(set)
  const to = !branch ? ['--detach', base!] : exists ? [branch] : ['--no-track', '-c', branch, base!]
  await git(set.main, ['switch', ...to], WORKTREE_ADD_MS)
  await Promise.allSettled([set.main, ...set.copies.map((c) => c.path)].map(dropNotes))
}
