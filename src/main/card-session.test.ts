import { afterAll, describe, expect, it, vi } from 'vitest'
import { execFileSync } from 'child_process'
import { mkdtempSync, realpathSync, rmSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'

vi.mock('electron', () => ({ BrowserWindow: class {}, dialog: {}, Menu: {}, app: {} }))
vi.mock('./app-settings', () => ({ appSettings: () => ({}) }))

import type { BoardStart, GitInfo, TabStatus, WorkItem } from '../shared/types'
import { autoChoice, startFromCard, type CardSessionDeps } from './card-session'
import type { CloneState } from './work-start'

const start = (root: string, sure = false): BoardStart => ({ root, branch: null, sure })
const item = (starts: BoardStart[]): WorkItem => ({ starts }) as WorkItem

describe('autoChoice', () => {
  it('takes an open tab on the card first, then a free sure clone, then any usable one', () => {
    const starts = [start('/tms'), start('/tms-2', true), start('/tms-3')]
    const free: CloneState = { kind: 'free' }
    expect(autoChoice(item(starts), [free, free, free])?.start.root).toBe('/tms-2')
    expect(autoChoice(item(starts), [free, free, { kind: 'here', tabId: 't3' }])?.start.root).toBe(
      '/tms-3'
    )
    expect(
      autoChoice(item(starts), [
        { kind: 'takeover', tabId: 't1' },
        { kind: 'busy', why: 'uncommitted changes on main' },
        free
      ])?.start.root
    ).toBe('/tms-3')
  })

  it('has nothing when every clone is busy', () => {
    const busy: CloneState = { kind: 'busy', why: 'a working tab is on main' }
    expect(autoChoice(item([start('/tms'), start('/tms-2')]), [busy, busy])).toBeNull()
  })
})

describe('startFromCard for an assistant', () => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'card-session-')))
  const repo = join(dir, 'app')
  afterAll(() => rmSync(dir, { recursive: true, force: true }))

  // the clone's own session has a PR waiting: the card gets a worktree, not its checkout
  it('makes a worktree when every clone is taken', async () => {
    execFileSync('git', ['init', '-q', '-b', 'main', repo])
    const git = (...args: string[]): string =>
      execFileSync('git', ['-C', repo, '-c', 'user.email=t@t', '-c', 'user.name=t', ...args], {
        encoding: 'utf8'
      })
    git('commit', '-q', '--allow-empty', '-m', 'init')
    git('branch', 'feature/x')
    const inReview = {
      tabId: 't1',
      cwd: repo,
      claudeActive: true,
      activity: 'idle',
      sessionName: 'Old fix',
      extraRepos: [],
      git: {
        branch: 'fix/y',
        changed: 0,
        unpushed: 0,
        ahead: 1,
        prKnown: true,
        pr: { number: 4, review: 'approved', draft: false }
      } as GitInfo
    } as unknown as TabStatus
    const send = vi.fn()
    const win = { isMinimized: () => false, show: vi.fn(), focus: vi.fn(), webContents: { send } }
    const item = {
      id: 'i1',
      kind: 'pr',
      title: 'Feature X',
      ticket: null,
      prs: [{ branch: 'feature/x', number: 9, url: 'u', title: 'Feature X' }],
      starts: [{ root: repo, branch: 'feature/x', sure: true }]
    } as unknown as WorkItem
    const deps = {
      item: () => item,
      snapshots: () => [inReview],
      windows: { focusedOrPrimary: () => win, activate: vi.fn() },
      ptys: {},
      status: {},
      refresh: vi.fn(),
      heldBy: () => null
    } as unknown as CardSessionDeps
    const res = await startFromCard(deps, null, 'i1', 'auto', 'Look at it')
    const wt = join(dir, '.worktrees', 'app', 'feature-x')
    expect(res).toEqual({ ok: true, folder: wt, worktree: true })
    expect(send).toHaveBeenCalledWith('folder:openTab', wt, expect.anything(), null)
  })

  // its own live session holds the clone: that's where the card goes, not a worktree
  it('goes to the tab already on the branch, even while it holds the clone', async () => {
    const onIt = {
      tabId: 't2',
      cwd: repo,
      claudeActive: true,
      activity: 'busy',
      extraRepos: [],
      git: { branch: 'feature/x' } as GitInfo
    } as unknown as TabStatus
    const activate = vi.fn()
    const item = {
      id: 'i2',
      kind: 'pr',
      ticket: null,
      prs: [{ branch: 'feature/x' }],
      starts: [{ root: repo, branch: 'feature/x', sure: true }]
    } as unknown as WorkItem
    const deps = {
      item: () => item,
      snapshots: () => [onIt],
      windows: { focusedOrPrimary: () => null, activate },
      ptys: {},
      status: {},
      refresh: vi.fn(),
      heldBy: () => '"On it" already works in app'
    } as unknown as CardSessionDeps
    expect(await startFromCard(deps, null, 'i2', 'auto')).toEqual({ ok: true })
    expect(activate).toHaveBeenCalledWith('t2')
  })
})
