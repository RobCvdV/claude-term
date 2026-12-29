import type { HookEvent, MergedPr, TabId, TabStatus } from '../shared/types'
import { branchKey } from './work-watch'

const pad = (n: number): string => String(n).padStart(2, '0')

function when(iso: string): string | null {
  const t = new Date(iso)
  if (Number.isNaN(t.getTime())) return null
  const day = `${t.getFullYear()}-${pad(t.getMonth() + 1)}-${pad(t.getDate())}`
  return `on ${day} at ${pad(t.getHours())}:${pad(t.getMinutes())}`
}

/** What the session that works on a PR is told once it is merged. */
export function mergeNote(pr: MergedPr): string {
  const how = [
    pr.into ? `into ${pr.into}` : null,
    pr.by ? `by ${pr.by}` : null,
    pr.at ? when(pr.at) : null
  ].filter(Boolean)
  return [
    `PR #${pr.number} was merged${how.length ? ` ${how.join(' ')}` : ''}: ${pr.url}`,
    'claude-term sends this by itself; the user did not type it. ' +
      'Finish what waited for this merge: if you keep a ticket record or work card for it, ' +
      'update those, then say in a few lines what is left to do.',
    'Because of this message alone, do not start new work, release anything, move the Jira ticket ' +
      'or remove branches or worktrees. Do so only if the user already asked for it after the merge.'
  ].join('\n\n')
}

/** The session a merged PR belongs to; null when none is open, or it isn't clear which. */
export function sessionOfBranch(
  key: string,
  snapshots: readonly TabStatus[],
  writerOf: (root: string) => TabId | null
): TabId | null {
  const active = snapshots.filter(
    (s) => s.claudeActive && s.sessionId && !s.readOnly && !s.folderClash
  )
  const own = active.find((s) => s.git && branchKey(s.git) === key)
  if (own) return own.tabId
  // an extra folder can be shared by several sessions: the one that writes there
  const shared = active.flatMap((s) =>
    s.extraRepos.filter((r) => branchKey(r.git) === key).map((r) => ({ tabId: s.tabId, r }))
  )
  if (shared.length < 2) return shared[0]?.tabId ?? null
  const writers = new Set(shared.map(({ r }) => writerOf(r.root)))
  return shared.find(({ tabId }) => writers.has(tabId))?.tabId ?? null
}

/** the PR lookups notice a merge well within this */
const OWN_MERGE_MS = 10 * 60_000

const GH_MERGE = /(?:^|[;&|(\n])\s*gh\s+pr\s+merge\b([^;&|\n]*)/g
const API_MERGE = /\/pull(?:request)?s\/([^/\s"']+)\/merge\b/g
const MERGE_TOOL = /^mcp__.*merge_?(pull|pr)/i

const digits = (v: unknown): number | null => (/^\d+$/.test(String(v)) ? Number(v) : null)

/** The PRs a tool call merges; null for one whose number it doesn't show. */
export function mergesIn(evt: HookEvent): (number | null)[] {
  const input = (evt.tool_input ?? {}) as Record<string, unknown>
  const tool = String(evt.tool_name ?? '')
  if (MERGE_TOOL.test(tool)) {
    return [digits(input.pr_id ?? input.pull_number ?? input.pullNumber)]
  }
  if (tool !== 'Bash' || typeof input.command !== 'string') return []
  const gh = [...input.command.matchAll(GH_MERGE)]
    // --auto merges later, when the session no longer looks
    .filter(([, args]) => !/--auto\b/.test(args))
    .map(([, args]) => digits(/(?:^|\s|\/pull\/)(\d+)(?=\s|$)/.exec(args)?.[1]))
  const api = [...input.command.matchAll(API_MERGE)].map(([, n]) => digits(n))
  return [...gh, ...api]
}

/** Merges the sessions made themselves: those are no news to them. */
export class OwnMerges {
  private made = new Map<TabId, { number: number | null; at: number }[]>()
  /** in the call that runs now, which may go on after the merge */
  private running = new Map<TabId, (number | null)[]>()

  constructor(private readonly now: () => number = Date.now) {}

  onHook(tabId: TabId, evt: HookEvent): void {
    this.running.delete(tabId)
    if (evt.hook_event_name !== 'PreToolUse' && evt.hook_event_name !== 'PostToolUse') return
    const merges = mergesIn(evt)
    if (!merges.length) return
    if (evt.hook_event_name === 'PreToolUse') this.running.set(tabId, merges)
    else {
      const at = this.now()
      this.made.set(tabId, [...this.recent(tabId), ...merges.map((number) => ({ number, at }))])
    }
  }

  has(tabId: TabId, number: number): boolean {
    const all = [...(this.running.get(tabId) ?? []), ...this.recent(tabId).map((m) => m.number)]
    return all.some((n) => n === null || n === number)
  }

  private recent(tabId: TabId): { number: number | null; at: number }[] {
    return (this.made.get(tabId) ?? []).filter((m) => this.now() - m.at < OWN_MERGE_MS)
  }
}
