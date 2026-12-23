import { arrived } from './worktree-claim'
import type { WorktreeWork } from './worktree-work'
import { execFileSync } from 'child_process'
import { existsSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type { BoardPr, TabStatus, WorkItem } from '../shared/types'
import {
  addWorktree,
  cloneState,
  isWorktree,
  listWorktrees,
  planStart,
  removeWorktree
} from './work-start'

let dir: string
let repo: string
const git = (...args: string[]): string =>
  execFileSync('git', ['-C', repo, ...args], { encoding: 'utf8' }).trim()

beforeAll(() => {
  dir = realpathSync(mkdtempSync(join(tmpdir(), 'work-start-')))
  repo = join(dir, 'app')
  execFileSync('git', ['init', '-q', '-b', 'main', repo])
  git('-c', 'user.email=t@t', '-c', 'user.name=t', 'commit', '-q', '--allow-empty', '-m', 'init')
  git('branch', 'feature/x')
})
afterAll(() => rmSync(dir, { recursive: true, force: true }))

const pr = { branch: 'feature/x', url: 'https://github.com/me/app/pull/1' } as BoardPr
const item = { kind: 'pr', ticket: null, prs: [pr] } as unknown as WorkItem
const start = (): { root: string; branch: string; sure: boolean } => ({
  root: repo,
  branch: 'feature/x',
  sure: true
})
const tab = (over: Partial<TabStatus>): TabStatus =>
  ({
    tabId: 't1',
    cwd: repo,
    claudeActive: true,
    activity: 'idle',
    git: clean,
    extraRepos: [],
    ...over
  }) as TabStatus
const clean = {
  branch: 'main',
  changed: 0,
  unpushed: 0,
  ahead: 0,
  prKnown: true,
  pr: null,
  mergedPr: null
} as unknown as TabStatus['git']

describe('cloneState', () => {
  it('a clone without tabs is free; with its own idle tab, that tab is taken over', async () => {
    expect(await cloneState(item, start(), [])).toEqual({ kind: 'free' })
    expect(await cloneState(item, start(), [tab({})])).toEqual({ kind: 'takeover', tabId: 't1' })
  })

  it('a working tab, or uncommitted changes on another branch, keep it busy', async () => {
    expect((await cloneState(item, start(), [tab({ activity: 'busy' })])).kind).toBe('busy')
    writeFileSync(join(repo, 'wip.txt'), 'x')
    try {
      expect(await cloneState(item, start(), [])).toEqual({
        kind: 'busy',
        why: 'uncommitted changes on main'
      })
    } finally {
      rmSync(join(repo, 'wip.txt'))
    }
  })

  // new work in a session whose PR waits for review would mix the two
  it('a session with an open PR or unmerged commits keeps its clone', async () => {
    const pr = { number: 7, review: 'pending', draft: false } as NonNullable<TabStatus['git']>['pr']
    const review = tab({ git: { ...clean!, branch: 'fix/y', pr } })
    expect(await cloneState(item, start(), [review])).toEqual({
      kind: 'busy',
      why: `"app" in-review: PR #7 open, waiting for review`
    })
    const unmerged = tab({ git: { ...clean!, branch: 'fix/y', ahead: 2 } })
    expect((await cloneState(item, start(), [unmerged])).kind).toBe('busy')
  })

  it('a session whose PR is merged and clean is taken over', async () => {
    const merged = tab({
      git: {
        ...clean!,
        branch: 'fix/y',
        ahead: 3,
        mergedPr: { number: 7, url: 'u' },
        afterMerge: 0
      }
    })
    expect(await cloneState(item, start(), [merged])).toEqual({ kind: 'takeover', tabId: 't1' })
  })

  it('a second session in the clone keeps it busy', async () => {
    const other = tab({
      tabId: 't2',
      cwd: join(repo, 'sub'),
      extraRepos: [{ root: repo, git: clean!, ci: null }]
    })
    expect((await cloneState(item, start(), [tab({}), other])).kind).toBe('busy')
  })

  it('a tab already on the branch is the place to go', async () => {
    const on = tab({ activity: 'busy', git: { branch: 'feature/x' } as TabStatus['git'] })
    expect(await cloneState(item, start(), [on])).toEqual({ kind: 'here', tabId: 't1' })
  })
})

describe('addWorktree', () => {
  it('checks the PR branch out next to the repo, once', async () => {
    const res = await addWorktree(item, repo)
    expect(res).toEqual({
      ok: true,
      start: { root: join(dir, '.worktrees', 'app-2', 'app'), branch: 'feature/x', sure: true },
      reused: false
    })
    if (!res.ok) return
    expect(isWorktree(res.start.root)).toBe(true)
    expect(
      execFileSync('git', ['-C', res.start.root, 'branch', '--show-current']).toString().trim()
    ).toBe('feature/x')
    expect(await addWorktree(item, repo)).toEqual({ ...res, reused: true })
  })
})

describe('planStart', () => {
  const sure = (): WorkItem => ({ ...item, starts: [start()] }) as WorkItem
  it('resumes when the branch has a conversation, else starts new', async () => {
    await cloneState(item, start(), []) // plans read git state cached by the last check
    expect(await planStart(sure(), [], async () => true)).toEqual({
      kind: 'resume',
      root: repo,
      takeover: false
    })
    expect(await planStart(sure(), [tab({})], async () => false)).toEqual({
      kind: 'new',
      root: repo,
      takeover: true
    })
  })

  it('asks when the clone is not sure or busy', async () => {
    const unsure = (): WorkItem => ({ ...item, starts: [{ ...start(), sure: false }] }) as WorkItem
    expect(await planStart(unsure(), [], async () => false)).toEqual({ kind: 'choose' })
    expect((await planStart(sure(), [tab({ activity: 'busy' })], async () => false))?.kind).toBe(
      'choose'
    )
  })
})

describe('listWorktrees / removeWorktree', () => {
  it('a finished worktree can go, one a session is in or writes in is in use', async () => {
    git('branch', 'bugfix/MTX-1-x')
    const ticket = { kind: 'pr', ticket: null, prs: [{ ...pr, branch: 'bugfix/MTX-1-x' }] }
    const wt = await addWorktree(ticket as unknown as WorkItem, repo)
    if (!wt.ok) throw new Error(wt.error)
    const { root } = wt.start
    const ref = { host: 'github' as const, owner: 'me', repo: 'app' }
    const repos = [
      { root: repo, ref },
      { root, ref }
    ]
    const work = (stage: 'done' | 'unfinished') => async (): Promise<WorktreeWork> => ({
      stage,
      why: 'because'
    })
    const free = (): boolean => false
    // handed to a session whose tab isn't there yet
    expect((await listWorktrees(repos, [], free, work('done')))[0].inUse).toBe(true)
    expect((await removeWorktree(root)).ok).toBe(false)
    arrived(root)
    const [listed] = await listWorktrees(repos, [], free, work('done'))
    expect(listed).toMatchObject({
      repo: 'app',
      branch: 'bugfix/MTX-1-x',
      done: true,
      why: 'because',
      inUse: false,
      spare: true
    })
    expect(Date.now() - listed.lastUsed!).toBeLessThan(60_000)
    const [open] = await listWorktrees(repos, [], free, work('unfinished'))
    expect(open).toMatchObject({ done: false, spare: false })
    const inIt = tab({ cwd: join(root, 'src'), addedDirs: [], extraRepos: [] })
    expect((await listWorktrees(repos, [inIt], free, work('done')))[0].inUse).toBe(true)
    expect((await listWorktrees(repos, [], () => true, work('done')))[0].inUse).toBe(true)
    expect(await removeWorktree(root)).toEqual({ ok: true })
    expect(existsSync(root)).toBe(false)
    expect(git('branch', '--list', 'bugfix/MTX-1-x')).toContain('bugfix/MTX-1-x')
  })
})
