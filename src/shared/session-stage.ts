import type { SessionStage } from 'claude-term-protocol'
import type { GitInfo, TabStatus } from './types'
import { isTrunkBranch } from './repo-links'
import { nameOf } from './status-folders'

export interface StageInfo {
  stage: SessionStage
  /** a few words, e.g. "PR #12 open, approved" */
  why: string
}

export type RepoStage = Exclude<SessionStage, 'free' | 'working'>

/** worst first: what decides a tab with several repos */
const RANK: Record<RepoStage, number> = { unfinished: 0, 'in-review': 1, unknown: 2, done: 3 }

const plural = (n: number, word: string): string => `${n} ${word}${n === 1 ? '' : 's'}`

/** One repo's state. Anything not known yet is never done. */
export function repoStage(git: GitInfo): { stage: RepoStage; why: string } {
  if (git.changed > 0) {
    return { stage: 'unfinished', why: plural(git.changed, 'uncommitted change') }
  }
  const ahead = git.ahead ?? null
  if (isTrunkBranch(git.branch)) {
    if (git.unpushed > 0) {
      return { stage: 'unfinished', why: `${plural(git.unpushed, 'commit')} not pushed` }
    }
    if (ahead === null) return { stage: 'unknown', why: `${git.branch} not compared with main` }
    if (ahead > 0) {
      return { stage: 'unfinished', why: `${plural(ahead, 'commit')} on ${git.branch} not in main` }
    }
    return { stage: 'done', why: `on ${git.branch}, clean` }
  }
  if (git.pr) {
    const review = git.pr.draft
      ? 'draft'
      : git.pr.review === 'approved'
        ? 'approved'
        : git.pr.review === 'changes'
          ? 'changes requested'
          : 'waiting for review'
    return { stage: 'in-review', why: `PR #${git.pr.number} open, ${review}` }
  }
  if (!git.prKnown) return { stage: 'unknown', why: `PR state of ${git.branch} not known yet` }
  if (git.mergedPr) {
    const n = git.mergedPr.number
    const after = git.afterMerge ?? null
    if (after === null) return { stage: 'unknown', why: `not compared with merged PR #${n}` }
    if (after > 0) {
      return { stage: 'unfinished', why: `${plural(after, 'commit')} after PR #${n} was merged` }
    }
    return { stage: 'done', why: `PR #${n} merged` }
  }
  if (ahead === null) return { stage: 'unknown', why: `${git.branch} not compared with main` }
  if (ahead > 0 || git.unpushed > 0) {
    return {
      stage: 'unfinished',
      why: `${plural(Math.max(ahead, git.unpushed), 'commit')} in no PR`
    }
  }
  return { stage: 'unfinished', why: `on ${git.branch}, nothing committed yet` }
}

/** What decides for several repos: the worst stage, with the reason of each repo at it. */
export function worstOf(repos: { root: string; stage: RepoStage; why: string }[]): {
  stage: RepoStage
  why: string
} {
  const worst = Math.min(...repos.map((r) => RANK[r.stage]))
  const at = repos.filter((r) => RANK[r.stage] === worst)
  return {
    stage: at[0].stage,
    why: at.map((r) => (repos.length > 1 ? `${nameOf(r.root)}: ${r.why}` : r.why)).join('; ')
  }
}

/** Where a tab's work stands, for deciding whether it may take new work. */
export function sessionStage(s: TabStatus): StageInfo {
  if (s.activity === 'needs-attention' && s.claudeActive) {
    return { stage: 'working', why: 'waiting on you' }
  }
  if (s.activity === 'busy' && s.claudeActive) return { stage: 'working', why: 'a turn is running' }
  const running = s.running ?? []
  if (running.length) return { stage: 'working', why: `running ${running[0].label}` }
  if (!s.git) {
    return s.claudeActive
      ? { stage: 'unknown', why: 'not a git folder' }
      : { stage: 'free', why: 'no session' }
  }
  const repos = [
    { root: s.cwd, ...repoStage(s.git) },
    ...s.extraRepos.map((r) => ({ root: r.root, ...repoStage(r.git) }))
  ]
  const { stage, why } = worstOf(repos)
  if (stage === 'done')
    return s.claudeActive ? { stage, why } : { stage: 'free', why: 'no session' }
  return { stage, why }
}

/** It may take new work: nothing of its own is left unmerged. */
export const isReusable = (stage: SessionStage): boolean => stage === 'done' || stage === 'free'
