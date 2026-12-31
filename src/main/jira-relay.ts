import type { McpRelay } from './mcp-relay'

// Jira's reads through Claude Code's own Atlassian connection. The answers have
// the shape of Jira's REST API, so the same mappers read both.

const SITE = 'mendrix.atlassian.net'

export interface RelayIssue {
  key?: string
  fields?: Record<string, unknown>
  changelog?: unknown
}

let relay: McpRelay | null = null
let me: string | null = null

/** Set at startup; without it every read uses the API token. */
export function setJiraRelay(r: McpRelay | null): void {
  relay = r
  me = null
}

/** Log a call made with the API token beside the relay's own. */
export function logDirect<T>(
  call: { who: string; what: string; detail: string },
  run: () => Promise<T>
): Promise<T> {
  return relay ? relay.record({ ...call, service: 'jira', via: 'token' }, run) : run()
}

/** The issues of a search answer, whichever version of the Atlassian server gave it. */
export function issuesOf(data: unknown): RelayIssue[] {
  const { issues } = (data ?? {}) as { issues?: RelayIssue[] | { nodes?: RelayIssue[] } }
  const list = Array.isArray(issues) ? issues : issues?.nodes
  if (!Array.isArray(list)) throw new Error('unexpected answer from the Atlassian server')
  return list
}

export async function relaySearch(
  who: string,
  jql: string,
  fields: string[],
  maxResults: number
): Promise<RelayIssue[]> {
  if (!relay) throw new Error('no Claude connection')
  const data = await relay.call({
    service: 'jira',
    tool: 'searchJiraIssuesUsingJql',
    args: { cloudId: SITE, jql, fields, maxResults },
    who,
    detail: jql,
    sum: (d) => {
      const n = issuesOf(d).length
      return `${n} ticket${n === 1 ? '' : 's'}`
    }
  })
  return issuesOf(data)
}

/** My Jira account id. */
export async function relayMe(who: string): Promise<string> {
  if (me) return me
  if (!relay) throw new Error('no Claude connection')
  const answer = await relay.call({
    service: 'jira',
    tool: 'atlassianUserInfo',
    args: {},
    who,
    detail: 'who am I',
    sum: () => 'my account'
  })
  const { data, account_id: id } = answer as {
    data?: { accountId?: string }
    account_id?: string
  }
  me = data?.accountId ?? id ?? (answer as { accountId?: string }).accountId ?? null
  if (!me) throw new Error('unexpected answer from the Atlassian server')
  return me
}
