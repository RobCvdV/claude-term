/** What the relay may do, checked by claude-term before it asks and by the mod before it calls. */

type Args = Record<string, unknown>

const only = (args: unknown, keys: string[]): boolean =>
  Object.keys((args ?? {}) as Args).every((k) => keys.includes(k))

const READS = new Set(['listJiraIssueTransitions', 'listJiraIssueWorklogs'])

/** Tools of the Atlassian MCP server, each with what its arguments may hold. */
const ALLOWED: Record<string, (args: Args) => boolean> = {
  searchJiraIssuesUsingJql: () => true,
  atlassianUserInfo: () => true,
  executeRead: (a) => READS.has(String(a.name)),
  // no worklogId: it may book hours, not change what is booked
  executeWrite: (a) =>
    a.name === 'addOrEditJiraIssueWorklog' &&
    only(a.inputs, ['issueIdOrKey', 'timeSpent', 'started', 'comment']),
  transitionJiraIssue: (a) => only(a, ['cloudId', 'issueIdOrKey', 'transition']),
  editJiraIssue: (a) => only(a, ['cloudId', 'issueIdOrKey', 'assignee'])
}

const CHANGES = new Set(['executeWrite', 'transitionJiraIssue', 'editJiraIssue'])

/** The operation a call runs: `executeRead` and `executeWrite` carry its name as an argument. */
export function operation(tool: string, args: Args): string {
  return tool.startsWith('execute') && typeof args.name === 'string' ? args.name : tool
}

export function isChange(tool: string): boolean {
  return CHANGES.has(tool)
}

/** Why this call is refused; null when it may run. */
export function refusal(service: string, tool: string, args: Args = {}): string | null {
  if (service !== 'jira') return `unknown service "${service}"`
  if (Object.hasOwn(ALLOWED, tool) && ALLOWED[tool](args)) return null
  return `"${operation(tool, args)}" with these arguments is not on the relay's list of allowed calls`
}
