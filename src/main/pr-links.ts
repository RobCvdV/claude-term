import { execFile } from 'child_process'
import type { BranchPr, MergedPr } from '../shared/types'
import type { RepoRef } from '../shared/repo-links'
import { isTrunkBranch } from '../shared/repo-links'
import { bitbucketGet } from './bitbucket-api'
import {
  forBranch,
  forgetMergedBitbucketPrs,
  mergedBitbucketPrs,
  openBitbucketPrs
} from './bitbucket-prs'
import {
  BB_MERGED_FIELDS,
  bitbucketBranchPr,
  bitbucketBranchState,
  bitbucketMerged,
  githubBranchPr,
  githubMergedPr
} from './pr-data'
import { loginShellEnv } from './shell-env'
import { findOnPath } from './find-on-path'

/** How long a resolved answer (PR or "no PR") stays good. */
const TTL_MS = 120_000
/** Hold after a failed lookup (the last answer stays up meanwhile) — short,
 *  since most failures are a dropped connection, not a missing token. */
const TTL_ERROR_MS = 90_000

interface Entry {
  pr: BranchPr | null
  merged: MergedPr | null
  expiresAt: number
  inflight: boolean
  /** a lookup has succeeded: a null pr/merged means none */
  known: boolean
}

const cache = new Map<string, Entry>()

/**
 * The open pull request for `branch` with its review state, or null when there
 * is none (yet). Answers from cache only — a stale entry triggers a background
 * refresh and the next git poll picks up the result, so status updates never
 * wait on the network.
 */
export function branchPullRequest(
  cwd: string,
  repo: RepoRef,
  branch: string
): { pr: BranchPr | null; merged: MergedPr | null; known: boolean } {
  if (isTrunkBranch(branch)) return { pr: null, merged: null, known: true }
  const key = `${repo.host}/${repo.owner}/${repo.repo}#${branch}`
  const entry = cache.get(key)
  if (!entry || (entry.expiresAt < Date.now() && !entry.inflight)) {
    void refresh(key, cwd, repo, branch)
  }
  return { pr: entry?.pr ?? null, merged: entry?.merged ?? null, known: !!entry?.known }
}

/** A board full of worktrees asks for all their branches at once. */
const MAX_LOOKUPS = 4
let running = 0
const queued: (() => void)[] = []

async function inTurn<T>(run: () => Promise<T>): Promise<T> {
  if (running >= MAX_LOOKUPS) await new Promise<void>((next) => queued.push(next))
  else running++
  try {
    return await run()
  } finally {
    const next = queued.shift()
    if (next) next()
    else running--
  }
}

async function refresh(key: string, cwd: string, repo: RepoRef, branch: string): Promise<void> {
  const prev = cache.get(key)
  cache.set(key, {
    pr: prev?.pr ?? null,
    merged: prev?.merged ?? null,
    expiresAt: prev?.expiresAt ?? 0,
    inflight: true,
    known: prev?.known ?? false
  })
  let pr: BranchPr | null = null
  let merged: MergedPr | null = null
  let ok = true
  try {
    if (repo.host === 'github') {
      await inTurn(async () => {
        pr = await githubPr(cwd, branch)
        if (!pr) merged = await githubMerged(cwd, branch)
      })
    } else {
      ;({ pr, merged } = await bitbucketBranch(repo, branch, !!prev?.pr))
    }
  } catch {
    ok = false
  }
  cache.set(key, {
    pr: ok ? pr : (prev?.pr ?? null),
    merged: ok ? merged : (prev?.merged ?? null),
    expiresAt: Date.now() + (ok ? TTL_MS : TTL_ERROR_MS),
    inflight: false,
    known: ok || (prev?.known ?? false)
  })
}

/** Uses the `gh` CLI so we ride on its existing auth (private repos included). */
async function githubPr(cwd: string, branch: string): Promise<BranchPr | null> {
  const env = await loginShellEnv()
  const out = await new Promise<string | null>((resolve) => {
    execFile(
      findOnPath('gh', env.PATH),
      [
        'pr',
        'list',
        '--head',
        branch,
        '--state',
        'open',
        '--limit',
        '1',
        '--json',
        'url,number,title,isDraft,reviewDecision,latestReviews,comments'
      ],
      { cwd, env, timeout: 10_000, encoding: 'utf8' },
      (err, stdout) => resolve(err ? null : stdout)
    )
  })
  if (out === null) throw new Error('gh pr list failed')
  return githubBranchPr(out)
}

/**
 * From the repo's shared open and merged listings. A busy repo's listings are
 * one page each, so a branch missing from both asks Bitbucket directly for its
 * newest PR in any state — `state` is filtered by hand, as Bitbucket ignores a
 * `state=` parameter next to `q`.
 */
async function bitbucketBranch(
  repo: RepoRef,
  branch: string,
  wasOpen: boolean
): Promise<{ pr: BranchPr | null; merged: MergedPr | null }> {
  const open = await openBitbucketPrs(repo)
  const pr = bitbucketBranchPr(forBranch(open, branch))
  if (pr) return { pr, merged: null }
  // gone from the open list: the merged listing may be too old to have it
  if (wasOpen) {
    const now = await askBranch(repo, branch)
    if (now.merged) forgetMergedBitbucketPrs(repo)
    return now
  }
  const mergedListing = await mergedBitbucketPrs(repo)
  const merged = bitbucketMerged(forBranch(mergedListing, branch).values[0])
  if (merged) return { pr: null, merged }
  if (!open.truncated && !mergedListing.truncated) return { pr: null, merged: null }
  return askBranch(repo, branch)
}

/** The branch's newest PR as Bitbucket has it now. */
async function askBranch(
  repo: RepoRef,
  branch: string
): Promise<{ pr: BranchPr | null; merged: MergedPr | null }> {
  const params = new URLSearchParams({
    q: `source.branch.name="${branch}"`,
    sort: '-updated_on',
    pagelen: '1',
    fields: [
      ...BB_MERGED_FIELDS,
      'values.state',
      'values.title',
      'values.draft',
      'values.comment_count',
      'values.participants.approved',
      'values.participants.state'
    ].join(',')
  })
  return bitbucketBranchState(
    await bitbucketGet(`/repositories/${repo.owner}/${repo.repo}/pullrequests`, params)
  )
}

async function githubMerged(cwd: string, branch: string): Promise<MergedPr | null> {
  const env = await loginShellEnv()
  const out = await new Promise<string | null>((resolve) => {
    execFile(
      findOnPath('gh', env.PATH),
      [
        'pr',
        'list',
        '--head',
        branch,
        '--state',
        'merged',
        '--limit',
        '1',
        '--json',
        'number,url,headRefOid,mergedAt,mergedBy,baseRefName'
      ],
      { cwd, env, timeout: 10_000, encoding: 'utf8' },
      (err, stdout) => resolve(err ? null : stdout)
    )
  })
  if (out === null) throw new Error('gh pr list failed')
  return githubMergedPr(out)
}
