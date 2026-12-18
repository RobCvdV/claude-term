import type { TabLaunch } from '../shared/types'
import { appSettings } from './app-settings'
import { fetchTicket } from './jira-client'
import { namedBranch, startTicket, ticketBranch } from './jira-start'
import { checkoutWorktree, mainClone, remoteOf } from './work-start'
import { worktreeNote } from './work-start-data'

/** upper case only: `release-1` is a branch */
const TICKET_RE = /^[A-Z][A-Z0-9]+-\d+$/

export type WorktreeTab =
  | {
      ok: true
      dir: string
      branch: string
      /** the branch is new */
      created: boolean
      launch: TabLaunch
      /** Jira steps that failed — the worktree itself is in place */
      warnings: string[]
    }
  | { ok: false; error: string }

/**
 * A worktree of the repo `from` is in, on `target`: a branch (made from the
 * default branch when new), or a ticket's branch, which then goes to Active on
 * my name. Also how its tab starts claude, with `prompt` added to the first prompt.
 */
export async function prepareWorktreeTab(
  from: string,
  target: string,
  prompt = ''
): Promise<WorktreeTab> {
  try {
    const root = await mainClone(from)
    const key = TICKET_RE.test(target) ? target : null
    let pick: { branch: string; exists: boolean; base: string | null }
    if (key) {
      const ticket = await fetchTicket(key)
      pick = await ticketBranch(root, ticket.key, ticket.type, ticket.summary)
    } else {
      pick = await namedBranch(root, target)
    }
    const dir = await checkoutWorktree(root, pick.branch, pick.exists, pick.base)
    let first = ''
    let warnings: string[] = []
    if (key) {
      const res = await startTicket(dir, key, null)
      if (!res.ok) return res
      first = res.prompt
      warnings = res.warnings
    }
    const repo = (await remoteOf(root))?.repo
    const setup = (repo && appSettings().worktreeSetup?.[repo]) || undefined
    const text = [first, prompt.trim()].filter(Boolean).join('\n\n')
    const launch: TabLaunch = text
      ? { prompt: `${text}\n\n${worktreeNote(setup)}`, setup }
      : { claude: true, setup }
    return { ok: true, dir, branch: pick.branch, created: !pick.exists, launch, warnings }
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : String(e) }
  }
}
