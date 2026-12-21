import { describe, expect, it } from 'vitest'
import type { BranchPr, GitInfo, TabStatus } from './types'
import { isReusable, sessionStage } from './session-stage'

const git = (over: Partial<GitInfo> = {}): GitInfo =>
  ({
    branch: 'main',
    changed: 0,
    unpushed: 0,
    behind: 0,
    remoteUrl: '',
    prUrl: null,
    pr: null,
    mergedPr: null,
    ticket: null,
    hasWorkflows: false,
    prKnown: true,
    ahead: 0,
    ...over
  }) as GitInfo

const tab = (over: Partial<TabStatus> = {}): TabStatus =>
  ({
    tabId: 't1',
    cwd: '/src/app',
    claudeActive: true,
    activity: 'idle',
    git: git(),
    extraRepos: [],
    running: [],
    ...over
  }) as TabStatus

const pr = (over: Partial<BranchPr> = {}): BranchPr => ({
  url: 'u',
  number: 12,
  title: 't',
  review: 'approved',
  approvals: 1,
  draft: false,
  comments: null,
  ...over
})

describe('sessionStage', () => {
  it('a turn, a question or running work is working', () => {
    expect(sessionStage(tab({ activity: 'busy' })).stage).toBe('working')
    expect(sessionStage(tab({ activity: 'needs-attention' })).why).toBe('waiting on you')
    const running = [{ kind: 'shell', label: 'npm test', since: null }]
    expect(sessionStage(tab({ running })).why).toBe('running npm test')
  })

  it('uncommitted changes or commits in no PR are unfinished', () => {
    expect(sessionStage(tab({ git: git({ changed: 2 }) }))).toEqual({
      stage: 'unfinished',
      why: '2 uncommitted changes'
    })
    expect(sessionStage(tab({ git: git({ branch: 'fix/x', ahead: 1 }) }))).toEqual({
      stage: 'unfinished',
      why: '1 commit in no PR'
    })
    expect(sessionStage(tab({ git: git({ unpushed: 3 }) })).stage).toBe('unfinished')
    expect(sessionStage(tab({ git: git({ branch: 'fix/x' }) })).why).toBe(
      'on fix/x, nothing committed yet'
    )
  })

  // the case a PR ready but not merged must not take new work
  it('an open PR is in review, whatever its review says', () => {
    expect(sessionStage(tab({ git: git({ branch: 'fix/x', pr: pr() }) }))).toEqual({
      stage: 'in-review',
      why: 'PR #12 open, approved'
    })
    expect(sessionStage(tab({ git: git({ branch: 'fix/x', pr: pr({ draft: true }) }) })).why).toBe(
      'PR #12 open, draft'
    )
  })

  it('merged and clean is done; on main and clean too', () => {
    const merged = git({
      branch: 'fix/x',
      ahead: 4,
      mergedPr: { number: 12, url: 'u', head: 'abc' },
      afterMerge: 0
    })
    expect(sessionStage(tab({ git: merged }))).toEqual({ stage: 'done', why: 'PR #12 merged' })
    expect(sessionStage(tab())).toEqual({ stage: 'done', why: 'on main, clean' })
  })

  // pushed follow-ups, or a pruned branch, still leave work the merge didn't take
  it('commits after the merged PR are unfinished; unknown when not compared', () => {
    const later = git({ branch: 'fix/x', mergedPr: { number: 12, url: 'u' }, afterMerge: 2 })
    expect(sessionStage(tab({ git: later }))).toEqual({
      stage: 'unfinished',
      why: '2 commits after PR #12 was merged'
    })
    const unsure = git({ branch: 'fix/x', mergedPr: { number: 12, url: 'u' }, afterMerge: null })
    expect(sessionStage(tab({ git: unsure })).stage).toBe('unknown')
  })

  it('never reads as done before it is known', () => {
    expect(sessionStage(tab({ git: git({ branch: 'fix/x', prKnown: false }) })).stage).toBe(
      'unknown'
    )
    expect(sessionStage(tab({ git: git({ ahead: null }) })).stage).toBe('unknown')
    expect(sessionStage(tab({ git: null })).stage).toBe('unknown')
  })

  it('a tab without a session is free when its folder holds no work', () => {
    expect(sessionStage(tab({ claudeActive: false })).stage).toBe('free')
    expect(sessionStage(tab({ claudeActive: false, git: null })).stage).toBe('free')
    expect(sessionStage(tab({ claudeActive: false, git: git({ changed: 1 }) })).stage).toBe(
      'unfinished'
    )
  })

  it('the worst of every repo the session works in decides', () => {
    const extraRepos = [{ root: '/src/lib', git: git({ branch: 'fix/y', pr: pr() }), ci: null }]
    expect(sessionStage(tab({ extraRepos }))).toEqual({
      stage: 'in-review',
      why: 'lib: PR #12 open, approved'
    })
  })

  it('only done and free take new work', () => {
    expect(isReusable('done')).toBe(true)
    expect(isReusable('free')).toBe(true)
    for (const s of ['working', 'unfinished', 'in-review', 'unknown'] as const) {
      expect(isReusable(s)).toBe(false)
    }
  })
})
