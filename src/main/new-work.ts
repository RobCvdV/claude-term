import { existsSync } from 'fs'
import { basename, dirname, join } from 'path'
import type { TabStatus } from '../shared/types'
import { isTrunkBranch } from '../shared/repo-links'
import { isReusable, sessionStage } from '../shared/session-stage'
import { appSettings } from './app-settings'
import { git } from './jira-start'
import { mainClone, remoteOf } from './work-start'
import { worktreeNote } from './work-start-data'

const slug = (name: string): string =>
  name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '')
    .slice(0, 40) || 'session'

const tabName = (s: TabStatus): string => s.sessionName || basename(s.cwd)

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

/** The checked-out branch and whether anything is uncommitted. */
export async function headOf(folder: string): Promise<{ branch: string; dirty: boolean }> {
  const [branch, status] = await Promise.all([
    git(folder, ['branch', '--show-current']).catch(() => ''),
    git(folder, ['status', '--porcelain']).catch(() => '')
  ])
  return { branch: branch || 'HEAD', dirty: !!status }
}

/** origin's main branch after a fetch, e.g. `origin/main`. */
async function mainRef(root: string): Promise<string> {
  await git(root, ['fetch', '--prune', 'origin'], 30_000).catch(() => {
    // offline → the refs we have
  })
  const head = await git(root, ['symbolic-ref', '--short', 'refs/remotes/origin/HEAD']).catch(
    () => ''
  )
  if (head) return head
  for (const ref of ['origin/main', 'origin/master']) {
    if (await git(root, ['rev-parse', '--verify', '--quiet', ref]).catch(() => '')) return ref
  }
  throw new Error('no main branch on origin')
}

/** A big repo with LFS files checks out slowly. */
export const WORKTREE_ADD_MS = 180_000

/** A new worktree of `folder`'s repo, detached at origin's main branch, for new work. */
export async function freshWorktree(
  folder: string,
  name: string,
  why: string
): Promise<{ ok: true; dir: string; note: string; setup?: string } | { ok: false; error: string }> {
  try {
    const root = await mainClone(folder)
    const base = await mainRef(root)
    const parent = join(dirname(root), '.worktrees', basename(root), slug(name))
    let dir = parent
    for (let i = 2; existsSync(dir); i++) dir = `${parent}-${i}`
    await git(root, ['worktree', 'add', '--detach', dir, base], WORKTREE_ADD_MS).catch(
      async (e: unknown) => {
        // a stopped git can leave a half checkout behind
        if (existsSync(dir)) await git(root, ['worktree', 'remove', '--force', dir]).catch(() => {})
        throw e
      }
    )
    const repo = (await remoteOf(root))?.repo
    const setup = (repo && appSettings().worktreeSetup?.[repo]) || undefined
    const note =
      `claude-term: this session starts in a fresh worktree at ${base}, because ${why}.` +
      ` Make a branch before you commit. ${worktreeNote(setup)}`
    return { ok: true, dir, note, setup }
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
  const other = snaps.find((s) => s.tabId !== tabId && s.claudeActive && s.cwd === tab.cwd)
  if (other) return { ok: false, error: `"${tabName(other)}" also works in ${tab.cwd}` }
  if (tab.git) {
    const res = await deps.toMain(tab.cwd)
    if (!res.ok) return { ok: false, error: `${name} can't go back to main: ${res.error}` }
  }
  await deps.restart(tabId, prompt)
  deps.activate(tabId)
  return { ok: true, folder: tab.cwd }
}
