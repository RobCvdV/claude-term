import { execFile } from 'child_process'
import { existsSync } from 'fs'
import { join } from 'path'
import { isTrunkBranch, parseRemote } from '../shared/repo-links'
import type { GitInfo } from '../shared/types'
import { branchPullRequest } from './pr-links'
import { ticketStatus } from './ticket-status'
import { findOnPath } from './find-on-path'

/** Rejects when git gives no answer in time; null is git saying no. */
function runGit(cwd: string, args: string[]): Promise<string | null> {
  return new Promise((resolve, reject) => {
    execFile(
      findOnPath('git'),
      ['--no-optional-locks', '-C', cwd, ...args],
      { timeout: 4_000, encoding: 'utf8', maxBuffer: 16 * 1024 * 1024 },
      (err, stdout) => {
        if (err?.killed || err?.signal) reject(new Error(`git ${args[0]} gave no answer in ${cwd}`))
        else resolve(err ? null : stdout.trim())
      }
    )
  })
}

/** origin's URL, falling back to the repo's first remote whatever its name —
 *  a repo remoted as e.g. "BitBucket" is still part of the workspace. */
export async function firstRemoteUrl(cwd: string): Promise<string | null> {
  const origin = await runGit(cwd, ['remote', 'get-url', 'origin'])
  if (origin) return origin
  const first = (await runGit(cwd, ['remote']))?.split('\n')[0]?.trim()
  return first ? runGit(cwd, ['remote', 'get-url', first]) : null
}

/** Commits `to` has and `from` lacks; null when one of them isn't here. */
async function countBetween(cwd: string, from: string, to: string): Promise<number | null> {
  const count = await runGit(cwd, ['rev-list', '--count', `${from}..${to}`])
  return count === null ? null : parseInt(count, 10) || 0
}

/** Commits on HEAD that origin's main branch lacks; null without such a branch. */
async function aheadOfMain(cwd: string): Promise<number | null> {
  const head = await runGit(cwd, ['symbolic-ref', '--short', 'refs/remotes/origin/HEAD'])
  for (const ref of [head, 'origin/main', 'origin/master']) {
    const count = ref && (await countBetween(cwd, ref, 'HEAD'))
    if (typeof count === 'number') return count
  }
  return null
}

async function behindMain(cwd: string): Promise<number> {
  for (const ref of ['main', 'origin/main']) {
    const count = await countBetween(cwd, 'HEAD', ref)
    if (count !== null) return count
  }
  return 0
}

/** What `git status` alone tells. */
interface Head {
  commit: string
  branch: string
  /** ahead of the upstream; null without one */
  unpushed: number | null
  changed: number
}

const onTrunk = ({ branch, unpushed }: Head): boolean =>
  unpushed !== null && branch !== 'HEAD' && isTrunkBranch(branch)

async function headOf(cwd: string): Promise<Head | null> {
  const out = await runGit(cwd, ['status', '--porcelain=v2', '--branch', '--ahead-behind'])
  if (out === null) return null
  const lines = out.split('\n').filter(Boolean)
  const header = (name: string): string | undefined =>
    lines.find((l) => l.startsWith(`# branch.${name} `))?.slice(`# branch.${name} `.length)
  const commit = header('oid')
  const branch = header('head')
  if (!commit || !branch || commit === '(initial)') return null
  const ahead = /^\+(\d+)/.exec(header('ab') ?? '')
  return {
    commit,
    branch: branch === '(detached)' ? 'HEAD' : branch,
    unpushed: ahead ? parseInt(ahead[1], 10) : null,
    changed: lines.filter((l) => !l.startsWith('# ')).length
  }
}

/** What takes several commands more, and stays the same while no branch moves. */
interface Slow {
  key: string
  at: number
  behind: number
  ahead: number | null
  remoteUrl: string
  topLevel: string | null
  afterMerge: Map<string, number | null>
}

type LocalGit = Head & { slow: Slow }

const MAIN_REFS = [
  'refs/heads/main',
  'refs/remotes/origin/HEAD',
  'refs/remotes/origin/main',
  'refs/remotes/origin/master'
]
/** a remote can change without a branch moving */
const SLOW_MS = 5 * 60_000
const slows = new Map<string, Slow>()

async function slowOf(cwd: string, head: Head): Promise<Slow> {
  const format = '--format=%(refname) %(objectname) %(symref)'
  const refs = await runGit(cwd, ['for-each-ref', format, ...MAIN_REFS])
  // a trunk branch with an upstream (develop) is measured against it, not main
  const trunk = onTrunk(head)
  const key = [head.commit, head.branch, trunk, refs].join('\n')
  const known = slows.get(cwd)
  if (known?.key === key && Date.now() - known.at < SLOW_MS) return known
  const [behind, ahead, remoteUrl, topLevel] = await Promise.all([
    head.branch === 'main' ? 0 : behindMain(cwd),
    trunk ? null : aheadOfMain(cwd),
    firstRemoteUrl(cwd),
    runGit(cwd, ['rev-parse', '--show-toplevel'])
  ])
  const slow: Slow = {
    key,
    at: Date.now(),
    behind,
    ahead,
    remoteUrl: remoteUrl ?? '',
    topLevel,
    afterMerge: new Map()
  }
  slows.set(cwd, slow)
  return slow
}

async function readLocal(cwd: string): Promise<LocalGit | null> {
  const head = await headOf(cwd)
  return head && { ...head, slow: await slowOf(cwd, head) }
}

const looks = new Map<string, { at: number; local: Promise<LocalGit | null> }>()

/** One look per folder, for every tab that has it. */
function localGit(cwd: string, maxAgeMs: number): Promise<LocalGit | null> {
  const last = looks.get(cwd)
  if (last && Date.now() - last.at < maxAgeMs) return last.local
  const local = readLocal(cwd)
  looks.set(cwd, { at: Date.now(), local })
  local.catch(() => {
    if (looks.get(cwd)?.local === local) looks.delete(cwd)
  })
  return local
}

/** Commits on HEAD that the merged pull request didn't have. */
async function countAfter(cwd: string, { afterMerge }: Slow, head: string): Promise<number | null> {
  const known = afterMerge.get(head)
  if (known !== undefined) return known
  const count = await countBetween(cwd, head, 'HEAD')
  afterMerge.set(head, count)
  return count
}

/**
 * A folder's git state; null outside a repo. PR and ticket are as known now, the
 * rest is at most `maxAgeMs` old. Rejects when git gives no answer in time.
 */
export async function gitInfo(cwd: string, maxAgeMs = 0): Promise<GitInfo | null> {
  const local = await localGit(cwd, maxAgeMs)
  if (!local) return null
  const { branch, changed, slow } = local
  const unpushed = local.unpushed ?? 0
  const repo = parseRemote(slow.remoteUrl)
  const prs = repo ? branchPullRequest(cwd, repo, branch) : null
  const mergedHead = prs?.merged?.head
  const pr = prs?.pr ?? null
  return {
    branch,
    changed,
    unpushed,
    behind: slow.behind,
    remoteUrl: slow.remoteUrl,
    prUrl: pr?.url ?? null,
    pr,
    mergedPr: prs?.merged ?? null,
    prKnown: prs?.known ?? !repo,
    ahead: onTrunk(local) ? unpushed : slow.ahead,
    afterMerge: mergedHead ? await countAfter(cwd, slow, mergedHead) : null,
    ticket: ticketStatus(branch),
    hasWorkflows: slow.topLevel ? existsSync(join(slow.topLevel, '.github', 'workflows')) : false
  }
}
