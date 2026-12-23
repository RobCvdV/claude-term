import type { TabLaunch } from '../shared/types'
import { fetchTicket } from './jira-client'
import { namedBranch, startTicket, ticketBranch } from './jira-start'
import { checkoutWorktree } from './work-start'
import { worktreeNote } from './work-start-data'
import { mainClone, setOf } from './worktree-set'
import { setupFor } from './worktree-setup'
import type { InUse } from './worktree-ready'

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
  prompt = '',
  inUse?: InUse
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
    const { branch, exists, base } = pick
    const { path: dir, reused } = await checkoutWorktree(root, branch, exists, base, inUse)
    let first = ''
    let warnings: string[] = []
    if (key) {
      const res = await startTicket(dir, key, null)
      if (!res.ok) return res
      first = res.prompt
      warnings = res.warnings
    }
    const setup = await setupFor(setOf(dir) ?? { dir, main: dir, copies: [] })
    const text = [first, prompt.trim()].filter(Boolean).join('\n\n')
    const launch: TabLaunch = text
      ? { prompt: `${text}\n\n${worktreeNote(setup, reused)}`, setup }
      : { claude: true, setup }
    return { ok: true, dir, branch: pick.branch, created: !pick.exists, launch, warnings }
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : String(e) }
  }
}
