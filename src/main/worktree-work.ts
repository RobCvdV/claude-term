import { execFile } from 'child_process'
import { existsSync, readFileSync, statSync } from 'fs'
import { join } from 'path'
import { repoStage, worstOf, type RepoStage } from '../shared/session-stage'
import { isTrunkBranch } from '../shared/repo-links'
import type { GitInfo, TabStatus } from '../shared/types'
import { git } from './git-diff'
import { gitInfo } from './git-info'
import { hasNotes, othersIn, setOf, WORKTREES } from './worktree-set'
import { findOnPath } from './find-on-path'

/** Where the work in a worktree, its whole set included, stands. */
export interface WorktreeWork {
  stage: RepoStage
  why: string
  /** uncommitted changes in it */
  dirty?: boolean
}

/** The folder that goes when `root` is removed. */
export const removedDir = (root: string): string => setOf(root)?.dir ?? root

const foldersOf = (root: string): string[] => {
  const set = setOf(root)
  if (!set) return [root]
  const added = othersIn(set).filter((p) => existsSync(join(p, '.git')))
  return [set.main, ...set.copies.map((c) => c.path), ...added]
}

/** The worktree `path` is in, a set's main one for its copies; null outside `.worktrees`. */
export function worktreeOf(path: string): string | null {
  const m = new RegExp(`^.*/${WORKTREES.replace('.', '\\.')}/[^/]+/[^/]+`).exec(path)
  return m && (setOf(m[0])?.main ?? m[0])
}

/** A folder's stage; a branch without anything on it holds no work either. */
export function folderWork(info: GitInfo | null): WorktreeWork & { merged: boolean } {
  if (!info) return { stage: 'unknown', why: 'git state not readable', merged: false }
  const { stage, why } = repoStage(info)
  const empty =
    !info.changed && !info.unpushed && info.ahead === 0 && !info.pr && info.prKnown !== false
  if (empty && !info.mergedPr) return { stage: 'done', why: 'holds no work', merged: false }
  return { stage, why, merged: stage === 'done' && !isTrunkBranch(info.branch) }
}

/** One verdict for a set: the worst of its folders, or what got merged when all are done. */
export function combine(
  folders: { root: string; info: GitInfo | null; notes?: boolean }[]
): WorktreeWork {
  const each = folders.map(({ root, info }) => ({ root, ...folderWork(info) }))
  const { stage, why } = worstOf(each)
  if (stage !== 'done') return { stage, why, dirty: folders.some((f) => !!f.info?.changed) }
  const merged = each.filter((f) => f.merged)
  // an investigation has nothing else to show for it
  if (!merged.length && folders.some((f) => f.notes)) {
    return { stage: 'unfinished', why: 'holds research notes, nothing merged' }
  }
  return { stage, why: merged.length ? worstOf(merged).why : 'holds no work' }
}

const judged = new Map<string, { key: string; at: number; work: WorktreeWork }>()
/** a PR lookup per branch hides behind each verdict */
const RECHECK_MS = 5 * 60_000
/** the PR lookup is on its way */
const UNKNOWN_MS = 5_000

/** The stage of the work in `root`; `maxAgeMs` 0 looks again. */
export async function worktreeWork(root: string, maxAgeMs = RECHECK_MS): Promise<WorktreeWork> {
  const paths = foldersOf(root)
  const [heads, notes] = await Promise.all([
    Promise.all(paths.map((p) => git(p, ['status', '--porcelain=v2', '--branch']))),
    Promise.all(paths.map((p) => hasNotes(p).catch(() => true)))
  ])
  // no answer would read as no changes
  if (heads.some((h) => !h)) return { stage: 'unknown', why: 'git state not readable' }
  const key = [...heads, ...notes].join('\n\n')
  const hit = judged.get(root)
  if (hit && hit.key === key) {
    const age = hit.work.stage === 'unknown' ? Math.min(maxAgeMs, UNKNOWN_MS) : maxAgeMs
    // merged stays merged for as long as nothing changes in it
    if (hit.work.stage === 'done' || Date.now() - hit.at < age) return hit.work
  }
  const infos = await Promise.all(paths.map((p) => gitInfo(p).catch(() => null)))
  const work = combine(paths.map((root, i) => ({ root, info: infos[i], notes: notes[i] })))
  judged.set(root, { key, at: Date.now(), work })
  return work
}

/** The same, waiting a little for PR lookups that aren't back yet. */
export async function settledWork(root: string, waitMs = 4_000): Promise<WorktreeWork> {
  const until = Date.now() + waitMs
  let work = await worktreeWork(root, 0)
  while (work.stage === 'unknown' && Date.now() < until) {
    await new Promise((r) => setTimeout(r, 400))
    work = await worktreeWork(root, 0)
  }
  return work
}

const inside = (dir: string, path: string): boolean => path === dir || path.startsWith(dir + '/')

/** A tab other than `self` that is in `dir`, or has a folder in it added. */
export const tabIn = (
  snapshots: readonly TabStatus[],
  dir: string,
  self?: string
): TabStatus | undefined =>
  snapshots.find(
    (s) =>
      s.tabId !== self &&
      [s.cwd, ...s.addedDirs, ...s.extraRepos.map((r) => r.root)].some((p) => inside(dir, p))
  )

/** When a commit or checkout last happened in it. */
export function lastUsed(root: string): number | null {
  const times = foldersOf(root).map((path) => {
    try {
      const gitdir = /^gitdir: (.+)$/m.exec(readFileSync(join(path, '.git'), 'utf8'))?.[1]
      return gitdir ? statSync(join(gitdir, 'logs/HEAD')).mtimeMs : 0
    } catch {
      return 0
    }
  })
  return Math.max(...times) || null
}

const sizes = new Map<string, { kb: number; at: number }>()
const measuring = new Set<string>()
const SIZE_MS = 60 * 60_000

function measure(dir: string): Promise<void> {
  if (measuring.has(dir)) return Promise.resolve()
  measuring.add(dir)
  return new Promise((resolve) =>
    execFile(findOnPath('du'), ['-sk', dir], { timeout: 120_000 }, (_err, out) => {
      const kb = parseInt(out, 10)
      if (kb) sizes.set(dir, { kb, at: Date.now() })
      measuring.delete(dir)
      resolve()
    })
  )
}

/** Disk use in kB per folder, as far as it is known within `waitMs`; the rest is there next time. */
export async function diskUse(dirs: string[], waitMs = 3_000): Promise<Map<string, number>> {
  const queue = dirs.filter((d) => Date.now() - (sizes.get(d)?.at ?? 0) > SIZE_MS)
  const worker = async (): Promise<void> => {
    for (let d = queue.shift(); d; d = queue.shift()) await measure(d)
  }
  const all = Promise.all([worker(), worker(), worker(), worker()])
  await Promise.race([all, new Promise((r) => setTimeout(r, waitMs))])
  return new Map(dirs.flatMap((d) => (sizes.has(d) ? [[d, sizes.get(d)!.kb]] : [])))
}
