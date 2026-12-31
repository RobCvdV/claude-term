import { execFile } from 'child_process'
import type { StartTicketResult } from '../shared/types'
import { claimTicket, fetchTicket } from './jira-client'
import { forgetTicket } from './ticket-status'
import { branchNameFor, findTicketBranch, startPrompt } from './jira-todo-data'
import { findOnPath } from './find-on-path'

/** git in `cwd`; throws with git's own message. */
export function git(cwd: string, args: string[], timeout = 10_000): Promise<string> {
  return new Promise((resolve, reject) =>
    execFile(
      findOnPath('git'),
      ['-C', cwd, ...args],
      { timeout, encoding: 'utf8' },
      (err, stdout, stderr) =>
        err
          ? reject(new Error(gitError(args, (stderr || err.message).trim(), err.killed)))
          : resolve(stdout.trim())
    )
  )
}

/** git's error in words, for the failures whose raw text doesn't say what to do. */
export function gitError(args: string[], text: string, killed = false): string {
  if (/git-lfs\b.*not found/i.test(text))
    return 'the repository uses Git LFS, but git-lfs was not found (install it with "brew install git-lfs")'
  if (killed) return `git ${args[0]} took too long and was stopped${text ? `: ${text}` : ''}`
  return text
}

const refs = async (cwd: string, prefix: string): Promise<string[]> =>
  (await git(cwd, ['for-each-ref', '--format=%(refname:short)', prefix]))
    .split('\n')
    .filter(Boolean)

/** What a new branch starts from: the remote's default branch, never whatever is checked out. */
async function baseRef(cwd: string, remote: string[]): Promise<string | null> {
  try {
    return await git(cwd, ['symbolic-ref', '--short', 'refs/remotes/origin/HEAD'])
  } catch {
    return (
      ['origin/main', 'origin/master', 'origin/develop'].find((b) => remote.includes(b)) ?? null
    )
  }
}

/** The ticket's branch in `cwd` after a fetch: an existing one, or the name and base for a new one. */
export async function ticketBranch(
  cwd: string,
  key: string,
  type: string,
  summary: string
): Promise<{ branch: string; exists: boolean; base: string | null }> {
  await git(cwd, ['fetch', '--prune', 'origin'], 30_000).catch(() => {
    // offline → work from the refs we have
  })
  const local = await refs(cwd, 'refs/heads')
  const remote = await refs(cwd, 'refs/remotes/origin')
  const existing = findTicketBranch(key, local, remote)
  if (existing) return { branch: existing.name, exists: true, base: null }
  return {
    branch: branchNameFor(key, type, summary),
    exists: false,
    base: await baseRef(cwd, remote)
  }
}

/** `name` in `cwd` after a fetch: an existing local or origin branch, or the base for a new one. */
export async function namedBranch(
  cwd: string,
  name: string
): Promise<{ branch: string; exists: boolean; base: string | null }> {
  await git(cwd, ['fetch', '--prune', 'origin'], 30_000).catch(() => {
    // offline → work from the refs we have
  })
  const branch = name.replace(/^origin\//, '')
  await git(cwd, ['check-ref-format', '--branch', branch])
  const local = await refs(cwd, 'refs/heads')
  const remote = await refs(cwd, 'refs/remotes/origin')
  if (local.includes(branch) || remote.includes(`origin/${branch}`)) {
    return { branch, exists: true, base: null }
  }
  return { branch, exists: false, base: await baseRef(cwd, remote) }
}

/**
 * "Start branch" on a to-do ticket: switch `cwd` to the ticket's branch
 * (creating it off the default branch when there is none), then put the ticket
 * on my name in Active (unless `claim` is off). The branch decides success;
 * Jira hiccups are warnings.
 */
export async function startTicket(
  cwd: string,
  key: string,
  root: string | null,
  claim = true
): Promise<StartTicketResult> {
  try {
    const ticket = await fetchTicket(key)
    const { branch, exists, base } = await ticketBranch(
      cwd,
      ticket.key,
      ticket.type,
      ticket.summary
    )
    if (exists) {
      const current = await git(cwd, ['branch', '--show-current'])
      if (current !== branch) await git(cwd, ['switch', branch])
    } else {
      await git(cwd, ['switch', '-c', branch, ...(base ? ['--no-track', base] : [])])
    }
    const created = !exists
    const warnings = claim ? await claimTicket(ticket) : []
    if (claim) forgetTicket(ticket.key)
    const prompt = startPrompt({
      key: ticket.key,
      summary: ticket.summary,
      type: ticket.type,
      description: ticket.description,
      branch,
      created,
      base,
      root
    })
    return { ok: true, branch, created, prompt, warnings }
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : String(e) }
  }
}
