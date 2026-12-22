import { existsSync, readdirSync, statSync } from 'fs'
import { open } from 'fs/promises'
import { dirname, join } from 'path'
import { homedir } from 'os'
import type {
  BoardStart,
  BoardWorktree,
  StartPlan,
  TabId,
  TabStatus,
  WorkItem
} from '../shared/types'
import { parseRemote, type RepoRef } from '../shared/repo-links'
import { git } from './git-diff'
import { switchBranch } from './git-actions'
import { git as gitOrThrow, startTicket, ticketBranch } from './jira-start'
import { branchTicket } from '../shared/jira-labels'
import { claudeConfigDirIn } from './claude-dir'
import { encodeProjectDir } from './session-home'
import { cardPrompt, lastBranchIn, resumePrompt, type LocalRepo } from './work-start-data'
import { readProjectSettings } from './project-settings'
import { isReusable, sessionStage } from '../shared/session-stage'
import { nameOf } from '../shared/status-folders'
import {
  createSet,
  holdsUnpushed,
  isSetCopy,
  removeWithSet,
  setOf,
  WORKTREES,
  worktreeOn
} from './worktree-set'

const remotes = new Map<string, RepoRef | null>()

export async function remoteOf(root: string): Promise<RepoRef | null> {
  if (!remotes.has(root)) {
    const url = await git(root, ['config', '--get', 'remote.origin.url'])
    remotes.set(root, url ? parseRemote(url) : null)
  }
  return remotes.get(root) ?? null
}

/** Git repos next to a known one: clones the app hasn't seen a tab in yet. */
function siblings(parent: string): string[] {
  if (parent === homedir() || parent === '/') return []
  try {
    return (
      readdirSync(parent, { withFileTypes: true })
        // a worktree's .git is a file, a clone's a folder
        .filter((d) => d.isDirectory() && existsSync(join(parent, d.name, '.git')))
        .map((d) => join(parent, d.name))
    )
  } catch {
    return []
  }
}

export const isWorktree = (root: string): boolean => root.includes(`/${WORKTREES}/`)

function worktreesUnder(parent: string): string[] {
  const dir = join(parent, WORKTREES)
  try {
    return readdirSync(dir).flatMap((repo) => siblings(join(dir, repo)))
  } catch {
    return []
  }
}

/** The local clones the app knows of: `seeds` (history, open tabs), their siblings and worktrees. */
export async function localRepos(seeds: string[]): Promise<LocalRepo[]> {
  const roots = new Set(seeds.filter((r) => existsSync(r)))
  for (const parent of new Set([...roots].map(dirname))) {
    for (const r of [...siblings(parent), ...worktreesUnder(parent)]) roots.add(r)
  }
  // a set's copy only counts for the branch that is worked on in it
  for (const r of roots) {
    if (isSetCopy(r) && !(await headState(r, PLAN_GIT_MAX_AGE_MS)).current) roots.delete(r)
  }
  const found = await Promise.all(
    [...roots].map(async (root) => {
      const ref = await remoteOf(root)
      if (!ref) return null
      const labels = readProjectSettings(root).jiraLabels
      return labels ? { root, ref, labels } : { root, ref }
    })
  )
  return found.filter((r): r is LocalRepo => r !== null)
}

const branchIn = (s: TabStatus, root: string): string | undefined =>
  s.cwd === root ? s.git?.branch : s.extraRepos.find((r) => r.root === root)?.git.branch

/** Open tabs working in `root`. */
export function tabsIn(snapshots: readonly TabStatus[], root: string): TabStatus[] {
  return snapshots.filter((s) => branchIn(s, root) !== undefined)
}

const tabName = (s: TabStatus): string => s.sessionName || nameOf(s.cwd)

export type CloneState =
  /** a tab already works on the card's branch here */
  | { kind: 'here'; tabId: TabId }
  | { kind: 'free' }
  /** its own tab's work is merged and clean (or it has no session): reuse that tab */
  | { kind: 'takeover'; tabId: TabId }
  | { kind: 'busy'; why: string }

const heads = new Map<string, { at: number; current: string; dirty: boolean }>()

/** The checked-out branch and whether anything is uncommitted; `maxAgeMs` allows a cached answer. */
async function headState(
  root: string,
  maxAgeMs: number
): Promise<{ current: string; dirty: boolean }> {
  const hit = heads.get(root)
  if (hit && maxAgeMs > 0 && Date.now() - hit.at <= maxAgeMs) return hit
  const [current, status] = await Promise.all([
    git(root, ['branch', '--show-current']),
    git(root, ['status', '--porcelain'])
  ])
  const state = { at: Date.now(), current: current?.trim() ?? '', dirty: !!status?.trim() }
  heads.set(root, state)
  return state
}

/** Whether a clone can host the card's session, and how. */
export async function cloneState(
  item: WorkItem,
  start: BoardStart,
  snapshots: readonly TabStatus[],
  maxAgeMs = 0
): Promise<CloneState> {
  const { root } = start
  const key = item.ticket?.key
  const wanted = (b: string | undefined): boolean =>
    !!b && (start.branch ? b === start.branch : !!key && branchTicket(b) === key)
  const users = tabsIn(snapshots, root)
  const here = users.find((s) => wanted(branchIn(s, root)))
  if (here) return { kind: 'here', tabId: here.tabId }
  // a review or issue session stays on whatever is checked out
  if (!key && !start.branch) return { kind: 'free' }
  // a session with work not merged yet keeps its checkout: new work would mix into it
  for (const s of users) {
    const { stage, why } = sessionStage(s)
    if (!isReusable(stage)) return { kind: 'busy', why: `"${tabName(s)}" ${stage}: ${why}` }
  }
  const { current, dirty } = await headState(root, maxAgeMs)
  if (!wanted(current) && isSetCopy(root)) {
    return { kind: 'busy', why: `belongs to ${nameOf(root)}` }
  }
  if (!wanted(current) && dirty) {
    return { kind: 'busy', why: `uncommitted changes on ${current || 'HEAD'}` }
  }
  const own = users.find((s) => s.cwd === root)
  const live = users.filter((s) => s.claudeActive && s !== own)
  if (live.length) return { kind: 'busy', why: `"${tabName(live[0])}" has a session in it` }
  return own ? { kind: 'takeover', tabId: own.tabId } : { kind: 'free' }
}

/** A new worktree of `root` on the card's branch (found, or created for a ticket). */
export async function addWorktree(
  item: WorkItem,
  root: string
): Promise<{ ok: true; start: BoardStart } | { ok: false; error: string }> {
  try {
    let branch = item.prs[0]?.branch ?? ''
    let exists = true
    let base: string | null = null
    if (item.ticket) {
      const { key, type, summary } = item.ticket
      ;({ branch, exists, base } = await ticketBranch(root, key, type, summary))
    } else if (branch) {
      await gitOrThrow(root, ['fetch', 'origin', branch], 30_000).catch(() => {})
    } else {
      return { ok: false, error: 'no branch to check out' }
    }
    const path = await checkoutWorktree(root, branch, exists, base)
    return { ok: true, start: { root: path, branch, sure: true } }
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : String(e) }
  }
}

/**
 * `branch` of `root` in a worktree of its own: added unless it is there
 * already. A branch that doesn't exist yet starts at `base`.
 */
export async function checkoutWorktree(
  root: string,
  branch: string,
  exists: boolean,
  base: string | null
): Promise<string> {
  const there = exists ? await worktreeOn(root, branch) : null
  if (there) return there
  const set = await createSet(root, (path) =>
    exists
      ? [path, branch]
      : [...(base ? ['--no-track'] : []), '-b', branch, path, ...(base ? [base] : [])]
  )
  return set.main
}

/** Conversations older than this are not worth resuming. */
const RESUME_MAX_AGE_MS = 30 * 24 * 3600_000
const TAIL_BYTES = 256 * 1024

async function tailOf(path: string, size: number): Promise<string> {
  const fh = await open(path, 'r')
  try {
    const len = Math.min(size, TAIL_BYTES)
    const buf = Buffer.alloc(len)
    await fh.read(buf, 0, len, size - len)
    return buf.toString('utf8')
  } finally {
    await fh.close()
  }
}

/** The newest conversation in `root` that was last on `branch`, unless a tab has it open. */
export async function lastSessionOn(
  root: string,
  branch: string,
  openIds: ReadonlySet<string>,
  now = Date.now()
): Promise<string | null> {
  const dir = join(await claudeConfigDirIn(root), 'projects', encodeProjectDir(root))
  let files: { id: string; path: string; mtime: number; size: number }[]
  try {
    files = readdirSync(dir)
      .filter((f) => f.endsWith('.jsonl'))
      .map((f) => {
        const st = statSync(join(dir, f))
        return { id: f.slice(0, -6), path: join(dir, f), mtime: st.mtimeMs, size: st.size }
      })
  } catch {
    return null
  }
  files.sort((a, b) => b.mtime - a.mtime)
  for (const f of files) {
    if (now - f.mtime > RESUME_MAX_AGE_MS) break
    if (openIds.has(f.id)) continue
    try {
      if (lastBranchIn(await tailOf(f.path, f.size)) === branch) return f.id
    } catch {
      // unreadable transcript: try the next one
    }
  }
  return null
}

export type PreparedStart =
  | { ok: true; cwd: string; prompt: string; resume: string | null; warnings: string[] }
  | { ok: false; error: string }

/**
 * Put `start.root` on the card's branch (cloneState said it may) and build the
 * first prompt. The last conversation on the branch is resumed rather than a
 * new one started. `note` is added to a new session's prompt.
 */
export async function prepareStart(
  item: WorkItem,
  start: BoardStart,
  snapshots: readonly TabStatus[],
  note = ''
): Promise<PreparedStart> {
  const { root } = start
  const openSessions = new Set(snapshots.map((s) => s.sessionId).filter((id): id is string => !!id))
  const withNote = (prompt: string): string => (note ? `${prompt}\n\n${note}` : prompt)
  const resumed = async (
    branch: string,
    fresh: string,
    warnings: string[]
  ): Promise<PreparedStart> => {
    const resume = await lastSessionOn(root, branch, openSessions)
    const prompt = resume ? resumePrompt(item) : withNote(fresh)
    return { ok: true, cwd: root, prompt, resume, warnings }
  }

  if (item.ticket) {
    const res = await startTicket(root, item.ticket.key, null, item.ticket.category === 'todo')
    if (!res.ok) return res
    const fresh = cardPrompt(item, res.prompt)
    if (res.created) {
      return { ok: true, cwd: root, prompt: withNote(fresh), resume: null, warnings: res.warnings }
    }
    return resumed(res.branch, fresh, res.warnings)
  }
  const current = (await git(root, ['branch', '--show-current']))?.trim() ?? ''
  if (start.branch && start.branch !== current) {
    await git(root, ['fetch', 'origin', start.branch])
    const res = await switchBranch(root, start.branch)
    if (!res.ok) return { ok: false, error: res.error ?? 'git switch failed' }
  }
  if (start.branch) return resumed(start.branch, cardPrompt(item, null), [])
  return {
    ok: true,
    cwd: root,
    prompt: withNote(cardPrompt(item, null)),
    resume: null,
    warnings: []
  }
}

/** What ▶ session would do on a click right now, for the chip; null when it can't. */
export async function planStart(
  item: WorkItem,
  snapshots: readonly TabStatus[],
  resumable: (root: string, branch: string) => Promise<boolean>
): Promise<StartPlan | null> {
  const [start] = item.starts
  if (!start) return null
  if (!start.sure) return { kind: 'choose' }
  const state = await cloneState(item, start, snapshots, PLAN_GIT_MAX_AGE_MS)
  if (state.kind === 'busy') return { kind: 'choose', why: state.why }
  if (state.kind === 'here') return { kind: 'goto' }
  const resume = !!start.branch && (await resumable(start.root, start.branch))
  return { kind: resume ? 'resume' : 'new', root: start.root, takeover: state.kind === 'takeover' }
}

/** Plans run on every tab change; git state that old is good enough for a label. */
const PLAN_GIT_MAX_AGE_MS = 20_000

/** Every one detached at a commit that is in its origin's main already. */
async function holdsNothing(roots: string[]): Promise<boolean> {
  const each = roots.map(async (root) => {
    const refs = await git(root, ['for-each-ref', '--contains', 'HEAD', 'refs/remotes/origin'])
    return (
      !(await headState(root, 0)).current && !!refs && /origin\/(main|master|HEAD)$/m.test(refs)
    )
  })
  return (await Promise.all(each)).every(Boolean)
}

/**
 * Every worktree ▶ session made, with whether it can go: no open PR for its
 * set, and its branch was deleted upstream, its ticket left my work, or it holds no work.
 */
export async function listWorktrees(
  repos: readonly LocalRepo[],
  snapshots: readonly TabStatus[],
  openBranches: ReadonlySet<string>,
  activeTickets: ReadonlySet<string>
): Promise<BoardWorktree[]> {
  return Promise.all(
    repos
      .filter((r) => isWorktree(r.root) && !isSetCopy(r.root))
      .map(async (r): Promise<BoardWorktree> => {
        const set = setOf(r.root)
        const { current: branch, dirty } = await headState(r.root, 0)
        const copies = await Promise.all((set?.copies ?? []).map((c) => headState(c.path, 0)))
        const open =
          [branch, ...copies.map((c) => c.current)].some((b) => openBranches.has(b)) ||
          (await Promise.all((set?.copies ?? []).map((c) => holdsUnpushed(c.path)))).some(Boolean)
        const track = branch
          ? await git(r.root, [
              'for-each-ref',
              '--format=%(upstream:track)',
              `refs/heads/${branch}`
            ])
          : null
        const key = branchTicket(branch)
        const stale = open
          ? null
          : !branch
            ? (await holdsNothing([r.root, ...(set?.copies ?? []).map((c) => c.path)]))
              ? 'holds no work'
              : null
            : track?.includes('[gone]')
              ? 'branch deleted upstream'
              : key && !activeTickets.has(key)
                ? `${key} is no longer in your work`
                : null
        return {
          root: r.root,
          repo: r.ref.repo,
          branch,
          stale,
          dirty: dirty || copies.some((c) => c.dirty),
          inUse:
            tabsIn(snapshots, r.root).length > 0 ||
            (set?.copies ?? []).some((c) => tabsIn(snapshots, c.path).length > 0)
        }
      })
  )
}

/** Remove a worktree and its set; its branch stays. */
export async function removeWorktree(root: string): Promise<{ ok: boolean; error?: string }> {
  try {
    await removeWithSet(root)
    heads.delete(root)
    return { ok: true }
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : String(e) }
  }
}
