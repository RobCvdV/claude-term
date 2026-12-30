import { beforeEach, describe, expect, it, vi } from 'vitest'
import { tmpdir } from 'os'

const box = vi.hoisted(() => vi.fn())
const remove = vi.hoisted(() => vi.fn())
vi.mock('./work-start', () => ({ removeWorktree: remove }))
vi.mock('electron', () => ({
  app: { getPath: () => tmpdir() },
  dialog: { showMessageBox: box },
  Menu: {},
  safeStorage: {}
}))

import type { BrowserWindow } from 'electron'
import type { BoardWorktree, GitInfo, TabStatus } from '../shared/types'
import { askClose, closeVerdict, removableAll, removeAll, worktreeLabel } from './worktree-remove'
import { combine } from './worktree-work'

const DIR = '/src/.worktrees/next-4'
const info = (over: Partial<GitInfo> = {}): GitInfo =>
  ({
    branch: 'HEAD',
    changed: 0,
    unpushed: 0,
    pr: null,
    mergedPr: null,
    prKnown: true,
    ahead: 0,
    ...over
  }) as GitInfo
const merged = info({
  branch: 'fix/x',
  ahead: 3,
  mergedPr: { number: 12, url: 'u' },
  afterMerge: 0
})
const tab = (over: Partial<TabStatus> = {}): TabStatus =>
  ({
    tabId: 't1',
    cwd: `${DIR}/mendrix-mobile-next`,
    claudeActive: true,
    activity: 'idle',
    addedDirs: [],
    extraRepos: [],
    git: merged,
    ...over
  }) as TabStatus

describe('combine', () => {
  const set = (...infos: (GitInfo | null)[]): ReturnType<typeof combine> =>
    combine(
      infos.map((i, n) => ({ root: `${DIR}/${['mendrix-mobile-next', 'mmxlib'][n]}`, info: i }))
    )

  it('is done when all is merged, and says what was', () => {
    expect(set(merged, info())).toEqual({ stage: 'done', why: 'PR #12 merged' })
    expect(set(info(), info({ branch: 'fix/started' }))).toEqual({
      stage: 'done',
      why: 'holds no work'
    })
  })

  it('lets notes go once something is merged', () => {
    const root = `${DIR}/mendrix-mobile-next`
    expect(combine([{ root, info: merged, notes: true }]).stage).toBe('done')
    expect(combine([{ root, info: info(), notes: true }]).stage).toBe('unfinished')
  })

  it('is not done for anything open or not known in one folder', () => {
    const later = { ...merged, afterMerge: 1 }
    expect(set(later, info())).toMatchObject({ stage: 'unfinished' })
    expect(set(merged, info({ branch: 'fix/y', ahead: 2 })).why).toBe(
      'next-4/mmxlib: 2 commits in no PR'
    )
    expect(set(merged, info({ branch: 'fix/y', ahead: 0, prKnown: false })).stage).toBe('unknown')
    expect(set(merged, info({ ahead: null })).stage).toBe('unknown')
    expect(set(merged, null).stage).toBe('unknown')
    expect(set(merged, info({ changed: 1 }))).toMatchObject({ stage: 'unfinished', dirty: true })
  })
})

describe('closeVerdict', () => {
  const done = { stage: 'done' as const, why: 'PR #12 merged' }
  const verdict = (
    t: TabStatus,
    others: TabStatus[] = [],
    queued = 0,
    held: string | null = null
  ): unknown => closeVerdict(t, [t, ...others], DIR, queued, held, done)

  it('lets a finished one go', () => {
    expect(verdict(tab())).toEqual({ removable: true, why: 'PR #12 merged' })
  })

  it('keeps it while something still runs, waits or works there', () => {
    expect(verdict(tab({ activity: 'busy' }))).toMatchObject({ removable: false })
    expect(verdict(tab({ activity: 'needs-attention' }))).toEqual({
      removable: false,
      why: 'waiting on you'
    })
    expect(verdict(tab({ running: [{ label: 'npm run dev' }] as TabStatus['running'] }))).toEqual({
      removable: false,
      why: 'running npm run dev'
    })
    expect(verdict(tab(), [], 1)).toMatchObject({ removable: false })
    const other = tab({
      tabId: 't2',
      cwd: '/src/app',
      addedDirs: [`${DIR}/mmxlib`],
      sessionName: 'Other'
    })
    expect(verdict(tab(), [other])).toEqual({ removable: false, why: '"Other" works in it too' })
    expect(verdict(tab(), [], 0, 'Third')).toEqual({
      removable: false,
      why: '"Third" works in it too'
    })
  })
})

describe('askClose', () => {
  const win = {} as BrowserWindow
  const offer = { root: `${DIR}/x`, name: 'next-4', removable: true, why: 'PR #12 merged' }
  beforeEach(() => box.mockReset())

  it('removes only when that is picked, never on Enter or Escape', async () => {
    for (const [response, answer] of [
      [0, 'close'],
      [1, 'remove'],
      [2, 'cancel']
    ] as const) {
      box.mockResolvedValue({ response })
      expect(await askClose(win, async () => offer, null)).toBe(answer)
    }
    const opts = box.mock.calls[0][1]
    expect([opts.buttons[opts.defaultId], opts.buttons[opts.cancelId]]).toEqual([
      'Close Tab',
      'Cancel'
    ])
  })

  it('says why an unfinished one stays, and asks nothing for a tab that closes silently', async () => {
    const stays = { ...offer, removable: false, why: '2 uncommitted changes' }
    expect(await askClose(win, async () => stays, null)).toBe('close')
    expect(box).not.toHaveBeenCalled()
    box.mockResolvedValue({ response: 1 })
    expect(await askClose(win, async () => stays, 'Close it?\n\nCan be resumed.')).toBe('close')
    expect(box.mock.calls[0][1]).toMatchObject({
      message: 'Close it?',
      detail: 'Can be resumed.\n\nnext-4 stays: 2 uncommitted changes.'
    })
  })
})

describe('what changed since it was asked', () => {
  const win = {} as BrowserWindow
  const offer = { root: `${DIR}/x`, name: 'next-4', removable: true, why: 'PR #12 merged' }
  const wt = { root: `${DIR}/x`, repo: 'next', branch: 'fix/x', done: true } as BoardWorktree
  beforeEach(() => {
    box.mockReset()
    remove.mockReset().mockResolvedValue({ ok: true })
  })

  it('a tab that got new work while the question was open stays, worktree and all', async () => {
    box.mockResolvedValue({ response: 1 })
    const look = vi
      .fn()
      .mockResolvedValueOnce(offer)
      .mockResolvedValueOnce({ ...offer, removable: false, why: 'a turn is running' })
    expect(await askClose(win, look, null)).toBe('cancel')
    expect(box.mock.calls[1][1].detail).toBe('next-4 stays: a turn is running.')
  })

  it('a live session never closes without a question, also where there is nothing to offer', async () => {
    box.mockResolvedValue({ response: 0 })
    expect(await askClose(win, async () => null, 'Close it?')).toBe('cancel')
    expect(box).toHaveBeenCalledOnce()
  })

  it('the menu skips what is taken or no longer done, and says so', async () => {
    const two = { ...wt, root: '/2', branch: 'two' }
    const three = { ...wt, root: '/3', branch: 'three' }
    const now: Record<string, BoardWorktree | null> = {
      [wt.root]: wt,
      '/2': { ...two, inUse: true },
      '/3': { ...three, done: false, why: '1 uncommitted change' }
    }
    expect(await removeAll([wt, two, three], async (root) => now[root])).toEqual([
      'next / two: a session works in it now',
      'next / three: 1 uncommitted change'
    ])
    expect(remove.mock.calls).toEqual([[wt.root]])
  })
})

describe('the worktree menu', () => {
  const now = Date.UTC(2026, 0, 10)
  const wt = (over: Partial<BoardWorktree> = {}): BoardWorktree => ({
    root: '/src/.worktrees/app/fix-x',
    repo: 'app',
    branch: 'fix/x',
    done: true,
    why: 'PR #12 merged',
    dirty: false,
    inUse: false,
    spare: false,
    lastUsed: now - 3 * 86_400_000,
    ...over
  })

  it('shows state, age and size', () => {
    expect(worktreeLabel(wt(), 1.25 * 1024 * 1024, now)).toBe(
      'app / fix/x — PR #12 merged · 3 days ago · 1.3 GB'
    )
    expect(worktreeLabel(wt({ spare: true, branch: '' }), undefined, now)).toBe(
      'app / no branch — PR #12 merged · kept ready for new work · 3 days ago'
    )
  })

  it('takes all finished ones but the spare and those in use', () => {
    const list = [wt(), wt({ spare: true }), wt({ inUse: true }), wt({ done: false })]
    expect(removableAll(list)).toEqual([list[0]])
  })
})
