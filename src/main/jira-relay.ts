import { startedAt0900, type JiraWorklogRaw } from './jira-helpers'
import { RelayError, type McpRelay, type RelayRequest } from './mcp-relay'
import type { WorklogPlanEntry } from '../shared/types'

// Jira through Claude Code's own Atlassian connection. The answers have
// the shape of Jira's REST API, so the same mappers read both.

const SITE = 'mendrix.atlassian.net'

export interface RelayIssue {
  key?: string
  fields?: Record<string, unknown>
  changelog?: unknown
}

let relay: McpRelay | null = null
let me: string | null = null

/** Set at startup; without it every call uses the API token. */
export function setJiraRelay(r: McpRelay | null): void {
  relay = r
  me = null
}

/** Log a call made with the API token beside the relay's own. */
export function logDirect<T>(
  call: { who: string; what: string; detail: string; change: boolean },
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

/** Whether Jira can be asked through Claude now, as far as we know before asking. */
export function relayUsable(): boolean {
  return !!relay && ['idle', 'starting', 'ready'].includes(relay.status().state)
}

async function ask(req: Omit<RelayRequest, 'service'>): Promise<unknown> {
  if (!relay) throw new RelayError('no Claude connection', 'unsent')
  return relay.call({ ...req, service: 'jira' })
}

async function searchPage(
  who: string,
  jql: string,
  fields: string[],
  maxResults: number,
  nextPageToken?: string
): Promise<unknown> {
  return ask({
    tool: 'searchJiraIssuesUsingJql',
    args: { cloudId: SITE, jql, fields, maxResults, ...(nextPageToken ? { nextPageToken } : {}) },
    who,
    detail: jql,
    sum: (d) => {
      const n = issuesOf(d).length
      return `${n} ticket${n === 1 ? '' : 's'}`
    }
  })
}

export async function relaySearch(
  who: string,
  jql: string,
  fields: string[],
  maxResults: number
): Promise<RelayIssue[]> {
  return issuesOf(await searchPage(who, jql, fields, maxResults))
}

function nextPage(data: unknown): string | undefined {
  const { nextPageToken, issues } = data as {
    nextPageToken?: string
    issues?: { pageInfo?: { hasNextPage?: boolean; endCursor?: string | null } }
  }
  if (nextPageToken) return nextPageToken
  if (!issues?.pageInfo?.hasNextPage) return undefined
  if (!issues.pageInfo.endCursor) throw new Error('the Atlassian server left out the next page')
  return issues.pageInfo.endCursor
}

/** The keys of every ticket a search finds, whatever their number. */
export async function relaySearchKeys(who: string, jql: string): Promise<string[]> {
  const keys: string[] = []
  let page: string | undefined
  do {
    const data = await searchPage(who, jql, ['key'], 100, page)
    for (const { key } of issuesOf(data)) if (key) keys.push(key)
    page = nextPage(data)
  } while (page)
  return keys
}

/** My Jira account id. */
export async function relayMe(who: string): Promise<string> {
  if (me) return me
  const answer = await ask({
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

/** A ticket's worklogs that started at or after `since`, everyone's. */
export async function relayWorklogs(
  who: string,
  key: string,
  since: number
): Promise<JiraWorklogRaw[]> {
  const out: JiraWorklogRaw[] = []
  for (;;) {
    const answer = await ask({
      tool: 'executeRead',
      args: {
        name: 'listJiraIssueWorklogs',
        cloudId: SITE,
        inputs: { issueIdOrKey: key, startedAfter: since, startAt: out.length, maxResults: 100 }
      },
      who,
      detail: key
    })
    const { data } = answer as { data?: { worklogs?: JiraWorklogRaw[]; total?: number } }
    if (!Array.isArray(data?.worklogs)) {
      throw new Error('unexpected answer from the Atlassian server')
    }
    out.push(...data.worklogs)
    if (!data.worklogs.length || out.length >= (data.total ?? 0)) return out
  }
}

/** The moves a ticket can make now, in the shape of Jira's REST answer. */
export async function relayTransitions(who: string, key: string): Promise<unknown> {
  const answer = await ask({
    tool: 'executeRead',
    args: { name: 'listJiraIssueTransitions', cloudId: SITE, inputs: { issueIdOrKey: key } },
    who,
    detail: key
  })
  const { data } = answer as { data?: { transitions?: unknown } }
  if (!Array.isArray(data?.transitions)) {
    throw new Error('unexpected answer from the Atlassian server')
  }
  return data
}

export async function relayTransition(
  who: string,
  key: string,
  to: { id: string; name: string }
): Promise<void> {
  await ask({
    tool: 'transitionJiraIssue',
    args: { cloudId: SITE, issueIdOrKey: key, transition: { id: to.id } },
    who,
    detail: `${key} to ${to.name}`
  })
}

export async function relayAssign(who: string, key: string, accountId: string): Promise<void> {
  await ask({
    tool: 'editJiraIssue',
    args: { cloudId: SITE, issueIdOrKey: key, assignee: { id: accountId } },
    who,
    detail: `${key} on my name`
  })
}

/** Jira's way to write a duration: "2h 30m". */
export function jiraDuration(hours: number): string {
  const min = Math.round(hours * 60)
  const parts = [min >= 60 ? `${Math.floor(min / 60)}h` : '', min % 60 ? `${min % 60}m` : '']
  return parts.filter(Boolean).join(' ')
}

/** Book hours; resolves to the new worklog's id. */
export async function relayBook(who: string, entry: WorklogPlanEntry): Promise<string> {
  const timeSpent = jiraDuration(entry.hours)
  const answer = await ask({
    tool: 'executeWrite',
    args: {
      name: 'addOrEditJiraIssueWorklog',
      cloudId: SITE,
      inputs: {
        issueIdOrKey: entry.issueKey,
        timeSpent,
        started: startedAt0900(entry.date),
        comment: entry.activity
      }
    },
    who,
    detail: `${entry.issueKey}: ${timeSpent} on ${entry.date}, ${entry.activity}`
  })
  return (answer as { data?: { id?: string } } | null)?.data?.id ?? ''
}
