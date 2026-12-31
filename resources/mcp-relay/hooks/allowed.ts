/** What the relay may do, checked by claude-term before it asks and by the mod before it calls. */

/** Read-only tools of the Atlassian MCP server. */
const READS = new Set(['searchJiraIssuesUsingJql', 'atlassianUserInfo'])

/** Why this call is refused; null when it may run. */
export function refusal(service: string, tool: string): string | null {
  if (service !== 'jira') return `unknown service "${service}"`
  return READS.has(tool) ? null : `"${tool}" is not on the relay's list of allowed lookups`
}
