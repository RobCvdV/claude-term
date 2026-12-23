import type { TabStatus } from '../shared/types'
import { isTrunkBranch } from '../shared/repo-links'
import { isReusable, sessionStage } from '../shared/session-stage'
import { nameOf } from '../shared/status-folders'
import { git } from './jira-start'
import { listWorktrees } from './work-start'
import { worktreeNote, type LocalRepo } from './work-start-data'
import { isReserved } from './worktree-claim'
import { mainClone, mainRef, setOf } from './worktree-set'
import { readySet, resetCopies, type InUse } from './worktree-ready'
import { setupFor } from './worktree-setup'
import { tabIn } from './worktree-work'

const tabName = (s: TabStatus): string => s.sessionName || nameOf(s.cwd)

/**
 * Why new work can't start in `folder` as it is, or null when it can: no
 * session there with work not merged yet, no live session at all, and its
 * checkout clean on the main branch.
 */
export function folderBusy(
  folder: string,
  snapshots: readonly TabStatus[],
  head: { branch: string; dirty: boolean },
  held: string | null
): string | null {
  if (held) return held
  for (const s of snapshots) {
    if (s.cwd !== folder && !s.extraRepos.some((r) => r.root === folder)) continue
    const { stage, why } = sessionStage(s)
    if (!isReusable(stage)) return `"${tabName(s)}" ${stage}: ${why}`
    if (s.claudeActive) return `"${tabName(s)}" has a session in it`
  }
  if (head.dirty) return 'it has uncommitted changes'
  // commits on a detached HEAD can't be told apart from main's here
  if (head.branch === 'HEAD') return 'it is on a detached HEAD'
  if (!isTrunkBranch(head.branch)) return `it is on ${head.branch}`
  return null
}

/** The checked-out branch and whether anything is uncommitted; no answer counts as uncommitted. */
export async function headOf(folder: string): Promise<{ branch: string; dirty: boolean }> {
  const [branch, status] = await Promise.all([
    git(folder, ['branch', '--show-current']).catch(() => ''),
    // other sessions work there too: no lock on their index
    git(folder, ['--no-optional-locks', 'status', '--porcelain']).catch(() => 'unreadable')
  ])
  return { branch: branch || 'HEAD', dirty: !!status }
}

/** The folders of `repos` new work can start in now. */
export async function idleFolders(
  repos: readonly LocalRepo[],
  snapshots: readonly TabStatus[],
  heldBy: (folder: string) => string | null
): Promise<Set<string>> {
  const sets = repos.filter((r) => setOf(r.root))
  const clones = repos.filter((r) => !setOf(r.root) && !isReserved(r.root))
  const [worktrees, busy] = await Promise.all([
    listWorktrees(sets, snapshots, (dir) => !!heldBy(dir)),
    Promise.all(
      clones.map(async ({ root }) => folderBusy(root, snapshots, await headOf(root), heldBy(root)))
    )
  ])
  return new Set([
    ...worktrees.filter((w) => w.done && !w.inUse).map((w) => w.root),
    ...clones.filter((_, i) => !busy[i]).map((r) => r.root)
  ])
}

/** A worktree of `folder`'s repo for new work, detached at origin's main branch: a finished one, or new. */
export async function freshWorktree(
  folder: string,
  why: string,
  inUse?: InUse
): Promise<
  | { ok: true; dir: string; note: string; setup?: string; reused: boolean }
  | { ok: false; error: string }
> {
  try {
    const base = await mainRef(await mainClone(folder))
    const { set, reused } = await readySet(folder, { branch: null, base }, inUse)
    const setup = await setupFor(set)
    const note =
      `claude-term: this session starts in a worktree of its own at ${base}, because ${why}.` +
      ` Make a branch before you commit. ${worktreeNote(setup, reused)}`
    return { ok: true, dir: set.main, note, setup, reused }
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : String(e) }
  }
}

/** Put a clean checkout back on origin's main branch, up to date, before new work starts there. */
export async function toMainBranch(
  folder: string
): Promise<{ ok: true } | { ok: false; error: string }> {
  try {
    if ((await headOf(folder)).dirty) return { ok: false, error: 'it has uncommitted changes' }
    const set = setOf(folder)
    if (set) await resetCopies(set)
    const base = await mainRef(folder)
    const local = base.replace(/^origin\//, '')
    try {
      await git(folder, ['switch', local])
      await git(folder, ['merge', '--ff-only', base])
    } catch {
      // main is checked out in another worktree
      await git(folder, ['switch', '--detach', base])
    }
    return { ok: true }
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : String(e) }
  }
}

export interface ReuseDeps {
  snapshots: () => TabStatus[]
  toMain: (folder: string) => Promise<{ ok: true } | { ok: false; error: string }>
  /** end its session and start claude again there, with `prompt` */
  restart: (tabId: string, prompt?: string) => Promise<void>
  activate: (tabId: string) => void
}

/** Another tab in the set `tab` is in: starting over resets all of it. */
function inSet(snapshots: readonly TabStatus[], tab: TabStatus): TabStatus | undefined {
  const set = setOf(tab.cwd)
  return set ? tabIn(snapshots, set.dir, tab.tabId) : undefined
}

/** Start over in a done session's tab, on its repo's main branch: no work of its own is left. */
export async function reuseTab(
  deps: ReuseDeps,
  tabId: string,
  prompt?: string
): Promise<{ ok: true; folder: string } | { ok: false; error: string }> {
  const snaps = deps.snapshots()
  const tab = snaps.find((s) => s.tabId === tabId)
  if (!tab) return { ok: false, error: 'no such tab' }
  const name = `"${tabName(tab)}"`
  const { stage, why } = sessionStage(tab)
  if (!isReusable(stage)) return { ok: false, error: `${name} is ${stage}: ${why}` }
  const other =
    snaps.find((s) => s.tabId !== tabId && s.claudeActive && s.cwd === tab.cwd) ?? inSet(snaps, tab)
  if (other) return { ok: false, error: `"${tabName(other)}" also works in ${tab.cwd}` }
  if (tab.git) {
    const res = await deps.toMain(tab.cwd)
    if (!res.ok) return { ok: false, error: `${name} can't go back to main: ${res.error}` }
  }
  await deps.restart(tabId, prompt)
  deps.activate(tabId)
  return { ok: true, folder: tab.cwd }
}
