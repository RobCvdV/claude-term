import { describe, expect, it } from 'vitest'
import type { PrInfo } from '../shared/types'
import {
  accountIdFromCommits,
  bitbucketBranchPr,
  bitbucketBranchState,
  githubBranchPr,
  githubMergedPr,
  mapBitbucketReviews,
  mapGithubReviews,
  mapBitbucketPrs,
  mapGithubPrs,
  MAX_PRS,
  rankPrs
} from './pr-data'

const ghRow = (
  n: number,
  login = 'someone'
): { number: number; title: string; url: string; author: { login: string } } => ({
  number: n,
  title: `feat: change ${n}`,
  url: `https://github.com/o/r/pull/${n}`,
  author: { login }
})

describe('mapGithubPrs', () => {
  it('maps gh output and carries the repo merge capability', () => {
    expect(mapGithubPrs(JSON.stringify([ghRow(39), ghRow(38)]), true)).toEqual([
      {
        number: 39,
        title: 'feat: change 39',
        url: 'https://github.com/o/r/pull/39',
        canMerge: true,
        mine: false
      },
      {
        number: 38,
        title: 'feat: change 38',
        url: 'https://github.com/o/r/pull/38',
        canMerge: true,
        mine: false
      }
    ])
  })

  it('marks the PRs the signed-in user opened', () => {
    const json = JSON.stringify([ghRow(2, 'rob'), ghRow(1, 'colleague')])
    expect(mapGithubPrs(json, false, 'rob').map((p) => [p.number, p.mine])).toEqual([
      [2, true],
      [1, false]
    ])
  })

  it('claims nothing when we do not know who is signed in', () => {
    // an unmarked PR is a small loss; marking someone else's as yours is not
    const json = JSON.stringify([ghRow(2, 'rob')])
    expect(mapGithubPrs(json, false).every((p) => p.mine)).toBe(false)
    expect(mapGithubPrs(json, false, null).every((p) => p.mine)).toBe(false)
    expect(mapGithubPrs(json, false, '').every((p) => p.mine)).toBe(false)
  })

  it('drops malformed rows', () => {
    const rows = [...Array.from({ length: 15 }, (_, i) => ghRow(i + 1)), { title: 'no number' }]
    const prs = mapGithubPrs(JSON.stringify(rows), false)
    expect(prs).toHaveLength(15)
    expect(prs.every((p) => !p.canMerge)).toBe(true)
  })

  it('survives a row with no author at all', () => {
    const json = JSON.stringify([{ number: 5, title: 'x', url: 'https://h/5' }])
    expect(mapGithubPrs(json, false, 'rob')[0].mine).toBe(false)
  })
})

describe('rankPrs', () => {
  const pr = (n: number, mine = false): PrInfo => ({
    number: n,
    title: `t${n}`,
    url: `https://h/${n}`,
    canMerge: false,
    mine
  })
  const newestFirst = Array.from({ length: 30 }, (_, i) => pr(30 - i, [3, 12].includes(30 - i)))

  it('puts the branch PR first, then mine, then the newest of the rest up to the cap', () => {
    const ranked = rankPrs(newestFirst, { url: 'https://h/5', number: 5, title: 't5' })
    expect(ranked.map((p) => p.number)).toEqual([5, 12, 3, 30, 29, 28, 27, 26, 25, 24])
    expect(ranked).toHaveLength(MAX_PRS)
  })

  it('adds the branch PR when the listing page missed it', () => {
    const ranked = rankPrs([pr(9)], { url: 'https://h/1', number: 1, title: 'old one' })
    expect(ranked.map((p) => [p.number, p.title])).toEqual([
      [1, 'old one'],
      [9, 't9']
    ])
  })

  it('never drops my own PRs to make the cap', () => {
    const mine = Array.from({ length: 12 }, (_, i) => pr(i + 1, true))
    expect(rankPrs([...mine, pr(50)], null)).toHaveLength(12)
  })
})

describe('mapBitbucketPrs', () => {
  const bbRow = (id: number, accountId?: string): Record<string, unknown> => ({
    id,
    title: `MTX-${id} fix`,
    links: { html: { href: `https://bitbucket.org/o/r/pull-requests/${id}` } },
    ...(accountId ? { author: { account_id: accountId } } : {})
  })

  it('maps the API listing and never offers merge', () => {
    const body = { values: [bbRow(7), { id: 8, title: 'broken row, no link' }] }
    expect(mapBitbucketPrs(body)).toEqual([
      {
        number: 7,
        title: 'MTX-7 fix',
        url: 'https://bitbucket.org/o/r/pull-requests/7',
        canMerge: false,
        mine: false
      }
    ])
  })

  it('marks mine by account id — display names are not identity', () => {
    const body = { values: [bbRow(7, 'me-id'), bbRow(8, 'them-id')] }
    expect(mapBitbucketPrs(body, 'me-id').map((p) => [p.number, p.mine])).toEqual([
      [7, true],
      [8, false]
    ])
    expect(mapBitbucketPrs(body).every((p) => p.mine)).toBe(false)
  })

  it('tolerates an empty/malformed body', () => {
    expect(mapBitbucketPrs({})).toEqual([])
  })
})

describe('accountIdFromCommits', () => {
  const commit = (raw: string, accountId?: string): Record<string, unknown> => ({
    author: { raw, ...(accountId ? { user: { account_id: accountId } } : {}) }
  })

  it('takes the account of the first linked commit with our email', () => {
    const body = {
      values: [
        commit('Someone <other@x.nl>', 'other-id'),
        commit('Rob <R.Coenen@mendrix.nl>'),
        commit('Rob C <r.coenen@mendrix.nl>', 'me-id')
      ]
    }
    expect(accountIdFromCommits(body, 'r.coenen@mendrix.nl')).toBe('me-id')
  })

  it('does not match an email that merely contains ours', () => {
    const body = { values: [commit('X <xr.coenen@mendrix.nl>', 'x-id')] }
    expect(accountIdFromCommits(body, 'r.coenen@mendrix.nl')).toBeNull()
    expect(accountIdFromCommits({}, 'r.coenen@mendrix.nl')).toBeNull()
  })
})

describe('githubBranchPr', () => {
  const row = (extra: object): string =>
    JSON.stringify([{ url: 'https://x/pull/7', number: 7, title: 'T', isDraft: false, ...extra }])

  it('uses reviewDecision when the repo requires reviews', () => {
    expect(
      githubBranchPr(row({ reviewDecision: 'APPROVED', latestReviews: [{ state: 'APPROVED' }] }))
    ).toMatchObject({ review: 'approved', approvals: 1 })
    expect(githubBranchPr(row({ reviewDecision: 'CHANGES_REQUESTED' }))?.review).toBe('changes')
    expect(githubBranchPr(row({ reviewDecision: 'REVIEW_REQUIRED' }))?.review).toBe('pending')
  })

  it('falls back on the latest reviews without required reviews', () => {
    const reviews = (...s: string[]): object => ({
      reviewDecision: '',
      latestReviews: s.map((state) => ({ state }))
    })
    expect(githubBranchPr(row(reviews()))?.review).toBe('pending')
    expect(githubBranchPr(row(reviews('APPROVED')))?.review).toBe('approved')
    expect(githubBranchPr(row(reviews('APPROVED', 'CHANGES_REQUESTED')))?.review).toBe('changes')
  })

  it('is null without a PR', () => {
    expect(githubBranchPr('[]')).toBeNull()
  })
})

describe('bitbucketBranchPr', () => {
  const body = (participants: object[]): unknown => ({
    values: [
      {
        id: 280,
        title: 'T',
        draft: false,
        comment_count: 7,
        links: { html: { href: 'https://bb/pr/280' } },
        participants
      }
    ]
  })

  it('reads approvals and requested changes from the participants', () => {
    expect(bitbucketBranchPr(body([{ approved: false, state: null }]))).toMatchObject({
      number: 280,
      review: 'pending',
      comments: 7
    })
    expect(
      bitbucketBranchPr(body([{ approved: true, state: 'approved' }, { approved: true }]))
    ).toMatchObject({ review: 'approved', approvals: 2 })
    expect(
      bitbucketBranchPr(body([{ approved: true }, { state: 'changes_requested' }]))?.review
    ).toBe('changes')
  })

  it('is null without a PR', () => {
    expect(bitbucketBranchPr({ values: [] })).toBeNull()
  })
})

describe('review queue mapping', () => {
  it('reads my verdict from the Bitbucket participants', () => {
    const body = {
      values: [
        {
          id: 3,
          title: 'Fix',
          links: { html: { href: 'https://bb/3' } },
          author: { display_name: 'Ann' },
          participants: [{ user: { account_id: 'me' }, approved: true, state: 'approved' }]
        },
        {
          id: 4,
          title: 'Feat',
          links: { html: { href: 'https://bb/4' } },
          participants: [
            { user: { account_id: 'me' }, approved: false, state: 'changes_requested' }
          ]
        },
        { id: 5, title: 'New', links: { html: { href: 'https://bb/5' } } }
      ]
    }
    expect(mapBitbucketReviews(body, 'ws/repo', 'me').map((r) => r.myVerdict)).toEqual([
      'approved',
      'changes',
      null
    ])
  })

  it('maps a gh search', () => {
    const json = JSON.stringify([
      {
        number: 7,
        title: 'T',
        url: 'https://gh/7',
        repository: { nameWithOwner: 'o/r' },
        author: { login: 'x' }
      }
    ])
    expect(mapGithubReviews(json)).toEqual([
      { repo: 'o/r', number: 7, title: 'T', url: 'https://gh/7', author: 'x', myVerdict: null }
    ])
  })
})

describe('merged PRs under a branch query', () => {
  const row = (state: string): object => ({
    id: 4058,
    state,
    title: 'T',
    links: { html: { href: 'https://bb/4058' } },
    participants: []
  })

  it('never reads a merged row as an open PR', () => {
    expect(bitbucketBranchPr({ values: [row('MERGED')] })).toBeNull()
    expect(bitbucketBranchPr({ values: [row('OPEN')] })?.number).toBe(4058)
  })

  it('takes the newest PR of any state as open or merged', () => {
    expect(bitbucketBranchState({ values: [row('MERGED')] })).toEqual({
      pr: null,
      merged: {
        number: 4058,
        url: 'https://bb/4058',
        head: null,
        by: null,
        at: null,
        into: null
      }
    })
    expect(bitbucketBranchState({ values: [row('OPEN')] }).pr?.review).toBe('pending')
    expect(bitbucketBranchState({ values: [row('DECLINED')] })).toEqual({ pr: null, merged: null })
    expect(bitbucketBranchState({ values: [] })).toEqual({ pr: null, merged: null })
  })
})

describe('who merged a PR, when and into what', () => {
  it('reads a Bitbucket row', () => {
    const row = {
      id: 203,
      state: 'MERGED',
      links: { html: { href: 'https://bb/203' } },
      source: { commit: { hash: 'abc' } },
      destination: { branch: { name: 'develop' } },
      closed_by: { display_name: 'Ann' },
      updated_on: '2026-12-29T13:14:11Z'
    }
    expect(bitbucketBranchState({ values: [row] }).merged).toEqual({
      number: 203,
      url: 'https://bb/203',
      head: 'abc',
      by: 'Ann',
      at: '2026-12-29T13:14:11Z',
      into: 'develop'
    })
  })

  it('reads gh pr list', () => {
    const json = JSON.stringify([
      {
        number: 7,
        url: 'https://gh/7',
        headRefOid: 'abc',
        mergedAt: '2026-12-29T13:14:11Z',
        mergedBy: { login: 'ann', name: '' },
        baseRefName: 'main'
      }
    ])
    expect(githubMergedPr(json)).toMatchObject({ number: 7, by: 'ann', into: 'main' })
    expect(githubMergedPr('[]')).toBeNull()
  })
})
