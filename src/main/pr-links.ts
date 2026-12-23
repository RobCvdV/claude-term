import { execFile } from 'child_process'
import type { BranchPr } from '../shared/types'
import type { RepoRef } from '../shared/repo-links'
import { isTrunkBranch } from '../shared/repo-links'
import { bitbucketGet } from './bitbucket-api'
import { forBranch, mergedBitbucketPrs, openBitbucketPrs } from './bitbucket-prs'
import { bitbucketBranchPr, bitbucketBranchState, githubBranchPr } from './pr-data'
import { loginShellEnv } from './shell-env'

/** How long a resolved answer (PR or "no PR") stays good. */
const TTL_MS = 120_000
/** Hold after a failed lookup (the last answer stays up meanwhile) — short,
 *  since most failures are a dropped connection, not a missing token. */
const TTL_ERROR_MS = 90_000

export interface MergedPr {
  number: number
  url: string
  /** the commit it merged, to tell whether the branch moved on after it */
  head: string | null
}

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
      ;({ pr, merged } = await bitbucketBranch(repo, branch))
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
      'gh',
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
  branch: string
): Promise<{ pr: BranchPr | null; merged: MergedPr | null }> {
  const open = await openBitbucketPrs(repo)
  const pr = bitbucketBranchPr(forBranch(open, branch))
  if (pr) return { pr, merged: null }
  const mergedListing = await mergedBitbucketPrs(repo)
  const rows = forBranch(mergedListing, branch).values as {
    id?: number
    links?: { html?: { href?: string } }
    source?: { commit?: { hash?: string } }
  }[]
  const url = rows[0]?.links?.html?.href
  if (rows[0]?.id != null && url) {
    const head = rows[0].source?.commit?.hash ?? null
    return { pr: null, merged: { number: rows[0].id, url, head } }
  }
  if (!open.truncated && !mergedListing.truncated) return { pr: null, merged: null }
  const params = new URLSearchParams({
    q: `source.branch.name="${branch}"`,
    sort: '-updated_on',
    pagelen: '1',
    fields:
      'values.id,values.state,values.title,values.draft,values.comment_count,' +
      'values.links.html.href,values.participants.approved,values.participants.state,' +
      'values.source.commit.hash'
  })
  return bitbucketBranchState(
    await bitbucketGet(`/repositories/${repo.owner}/${repo.repo}/pullrequests`, params)
  )
}

async function githubMerged(cwd: string, branch: string): Promise<MergedPr | null> {
  const env = await loginShellEnv()
  const out = await new Promise<string | null>((resolve) => {
    execFile(
      'gh',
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
        'number,url,headRefOid'
      ],
      { cwd, env, timeout: 10_000, encoding: 'utf8' },
      (err, stdout) => resolve(err ? null : stdout)
    )
  })
  if (out === null) throw new Error('gh pr list failed')
  const row = (JSON.parse(out) as { number?: number; url?: string; headRefOid?: string }[])[0]
  return row?.number != null && row.url
    ? { number: row.number, url: row.url, head: row.headRefOid ?? null }
    : null
}
