import { safeStorage, app } from 'electron'
import { existsSync, readFileSync, unlinkSync, writeFileSync } from 'fs'
import { join } from 'path'
import type {
  BookResult,
  BookedWorklog,
  JiraStatus,
  JiraTodo,
  TicketStatus,
  WorklogPlanEntry
} from '../shared/types'
import { todoJql } from '../shared/jira-labels'
import { adfToText, mapTicketStatus, mapTodos, pickTransition } from './jira-todo-data'
import type { TicketStage } from '../shared/work-rules'
import { forgetTicket } from './ticket-status'
import { basicAuth, buildWorklogBody, sinceDateFor, toBookedWorklogs } from './jira-helpers'
import type { JiraWorklogRaw } from './jira-helpers'
import {
  logDirect,
  relayAssign,
  relayBook,
  relayMe,
  relaySearch,
  relaySearchKeys,
  relayTransition,
  relayTransitions,
  relayUsable,
  relayWorklogs
} from './jira-relay'
import { RelayError } from './mcp-relay'
import { appendLoggedWorklogs } from './worklog-store'

const SITE = 'https://mendrix.atlassian.net'
const CACHE_TTL_MS = 60_000
/** worklog lists asked for at the same time */
const AT_ONCE = 5

interface StoredCreds {
  email: string
  /** base64 of the safeStorage-encrypted token (or of the raw token when enc=false) */
  token: string
  enc: boolean
  accountId: string
  /** REST base that accepted the token — the site URL for classic API tokens,
   *  api.atlassian.com/ex/jira/<cloudId> for tokens created with scopes */
  base: string
}

interface Creds {
  email: string
  token: string
  accountId: string
  base: string
}

function credsPath(): string {
  return join(app.getPath('userData'), 'jira-credentials.json')
}

function readCreds(): Creds | null {
  const p = credsPath()
  if (!existsSync(p)) return null
  try {
    const s = JSON.parse(readFileSync(p, 'utf8')) as StoredCreds
    const buf = Buffer.from(s.token, 'base64')
    const token = s.enc ? safeStorage.decryptString(buf) : buf.toString('utf8')
    return { email: s.email, token, accountId: s.accountId, base: s.base || SITE }
  } catch {
    return null
  }
}

function writeCreds(email: string, token: string, accountId: string, base: string): void {
  const enc = safeStorage.isEncryptionAvailable()
  const stored: StoredCreds = {
    email,
    token: enc
      ? safeStorage.encryptString(token).toString('base64')
      : Buffer.from(token, 'utf8').toString('base64'),
    enc,
    accountId,
    base
  }
  writeFileSync(credsPath(), JSON.stringify(stored), { mode: 0o600 })
}

async function jiraFetch(
  creds: Creds,
  path: string,
  init: { who: string; method?: string; body?: object; change?: boolean }
): Promise<Response> {
  const method = init.method ?? 'GET'
  const body = init.body ? JSON.stringify(init.body) : undefined
  let answer: Response | null = null
  const ask = async (): Promise<string> => {
    answer = await fetch(`${creds.base}${path}`, {
      method,
      headers: {
        Authorization: basicAuth(creds.email, creds.token),
        Accept: 'application/json',
        ...(body ? { 'Content-Type': 'application/json' } : {})
      },
      ...(body ? { body } : {})
    })
    // the log shows a refusal as a failure; the caller reads the response itself
    if (!answer.ok) throw new Error(await errorText(answer.clone()))
    return answer.clone().text()
  }
  const what = `${method} ${path.replace(/^\/rest\/api\/3/, '').split('?')[0]}`
  try {
    await logDirect({ who: init.who, what, detail: body ?? path, change: !!init.change }, ask)
  } catch (e) {
    if (!answer) throw e
  }
  return answer as unknown as Response
}

/** Through Claude Code's connection first, else with the API token when there is one. */
async function readJira<T>(
  viaClaude: () => Promise<T>,
  viaToken: (creds: Creds) => Promise<T>
): Promise<T> {
  try {
    return await viaClaude()
  } catch (e) {
    const creds = readCreds()
    if (creds) return viaToken(creds)
    throw noFallback(e)
  }
}

/** Like `readJira`, but the token is only used when nothing was sent: a change must not run twice. */
async function changeJira<T>(
  viaClaude: () => Promise<T>,
  viaToken: (creds: Creds) => Promise<T>
): Promise<T> {
  try {
    return await viaClaude()
  } catch (e) {
    if (!(e instanceof RelayError) || e.outcome === 'failed') throw e
    if (e.outcome === 'unknown') {
      throw new Error(`${e.message} — it may have gone through, so check Jira before trying again`)
    }
    const creds = readCreds()
    if (creds) return viaToken(creds)
    throw noFallback(e)
  }
}

function noFallback(e: unknown): Error {
  return new Error(`Jira through Claude: ${messageOf(e)} (no API token to fall back to)`)
}

const messageOf = (e: unknown): string => (e instanceof Error ? e.message : String(e))

async function errorText(res: Response): Promise<string> {
  let detail = ''
  try {
    const body = (await res.json()) as { errorMessages?: string[]; errors?: Record<string, string> }
    detail = [...(body.errorMessages ?? []), ...Object.values(body.errors ?? {})].join('; ')
  } catch {
    /* non-JSON error body */
  }
  return `Jira ${res.status}${detail ? `: ${detail}` : ''}`
}

/** What Jira can be reached with. The token is only looked for, not decrypted, so
 *  asking raises no keychain prompt. */
export function jiraStatus(): JiraStatus {
  const claude = relayUsable()
  try {
    const s = JSON.parse(readFileSync(credsPath(), 'utf8')) as StoredCreds
    if (s.email && s.token) return { connected: true, email: s.email, claude }
  } catch {
    /* no token */
  }
  return { connected: false, claude }
}

/** api.atlassian.com REST base for this site — the only base scoped tokens accept. */
async function gatewayBase(): Promise<string> {
  const res = await fetch(`${SITE}/_edge/tenant_info`)
  if (!res.ok) throw new Error(`could not resolve cloud id (${res.status})`)
  const info = (await res.json()) as { cloudId?: string }
  if (!info.cloudId) throw new Error('could not resolve cloud id')
  return `https://api.atlassian.com/ex/jira/${info.cloudId}`
}

/**
 * Validate the token against /myself and persist it (encrypted). Classic API
 * tokens authenticate on the site URL; tokens created WITH scopes only work on
 * the api.atlassian.com gateway — try the site first, then the gateway.
 */
export async function jiraConnect(
  email: string,
  token: string
): Promise<{ ok: boolean; error?: string }> {
  const auth = basicAuth(email.trim(), token.trim())
  const tryBase = async (base: string): Promise<{ res: Response; me?: { accountId?: string } }> => {
    const res = await fetch(`${base}/rest/api/3/myself`, {
      headers: { Authorization: auth, Accept: 'application/json' }
    })
    return res.ok ? { res, me: (await res.json()) as { accountId?: string } } : { res }
  }
  try {
    let base = SITE
    let attempt = await tryBase(base)
    if (!attempt.me) {
      base = await gatewayBase()
      attempt = await tryBase(base)
    }
    if (!attempt.me) {
      const detail = await errorText(attempt.res)
      const hint =
        attempt.res.status === 401
          ? ' — check the email and token'
          : attempt.res.status === 403
            ? ' — a scoped token also needs the read:jira-user scope'
            : ''
      return { ok: false, error: `${detail}${hint}` }
    }
    if (!attempt.me.accountId) return { ok: false, error: 'Jira did not return an account id' }
    writeCreds(email.trim(), token.trim(), attempt.me.accountId, base)
    forgetTicket()
    bookedCache = null
    return { ok: true }
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : String(e) }
  }
}

export function jiraDisconnect(): void {
  try {
    unlinkSync(credsPath())
  } catch {
    /* already gone */
  }
  bookedCache = null
  forgetTicket()
}

let bookedCache: { since: string; at: number; data: BookedWorklog[] } | null = null

export type BookedResult = { ok: true; booked: BookedWorklog[] } | { ok: false; error: string }

/** My worklogs within the trailing window, straight from Jira (60s cache). */
export async function fetchBooked(rangeDays: number): Promise<BookedResult> {
  const since = sinceDateFor(rangeDays)
  if (bookedCache && bookedCache.since <= since && Date.now() - bookedCache.at < CACHE_TTL_MS) {
    return { ok: true, booked: bookedCache.data.filter((w) => w.date >= since) }
  }
  try {
    const all = await readJira(
      () => bookedViaClaude(since),
      async (creds) => {
        const out: BookedWorklog[] = []
        for (const key of await searchWorkedIssues(creds, since)) {
          out.push(...(await fetchIssueWorklogs(creds, key, since)))
        }
        return out
      }
    )
    bookedCache = { since, at: Date.now(), data: all }
    return { ok: true, booked: all }
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : String(e) }
  }
}

const workedJql = (since: string): string =>
  `worklogAuthor = currentUser() AND worklogDate >= "${since}"`

async function bookedViaClaude(since: string): Promise<BookedWorklog[]> {
  const who = 'Activity hours'
  const [keys, me] = await Promise.all([relaySearchKeys(who, workedJql(since)), relayMe(who)])
  const midnight = new Date(`${since}T00:00:00`).getTime()
  const out: BookedWorklog[] = []
  for (let i = 0; i < keys.length; i += AT_ONCE) {
    const lists = await Promise.all(
      keys
        .slice(i, i + AT_ONCE)
        .map(async (key) =>
          toBookedWorklogs(key, await relayWorklogs(who, key, midnight), me, since)
        )
    )
    out.push(...lists.flat())
  }
  return out
}

/** Issue keys I logged work on since the date (paginated JQL search). */
async function searchWorkedIssues(creds: Creds, since: string): Promise<string[]> {
  const keys: string[] = []
  let nextPageToken: string | undefined
  do {
    const res = await jiraFetch(creds, '/rest/api/3/search/jql', {
      who: 'Activity hours',
      method: 'POST',
      body: {
        jql: workedJql(since),
        fields: ['key'],
        maxResults: 100,
        ...(nextPageToken ? { nextPageToken } : {})
      }
    })
    if (!res.ok) throw new Error(await errorText(res))
    const page = (await res.json()) as {
      issues?: { id?: string; key?: string }[]
      nextPageToken?: string
    }
    for (const i of page.issues ?? []) {
      const k = i.key ?? i.id
      if (k) keys.push(k)
    }
    nextPageToken = page.nextPageToken
  } while (nextPageToken)
  return keys
}

async function fetchIssueWorklogs(
  creds: Creds,
  issueKey: string,
  since: string
): Promise<BookedWorklog[]> {
  const out: BookedWorklog[] = []
  let startAt = 0
  for (;;) {
    const res = await jiraFetch(
      creds,
      `/rest/api/3/issue/${issueKey}/worklog?startAt=${startAt}&maxResults=100`,
      { who: 'Activity hours' }
    )
    if (!res.ok) throw new Error(await errorText(res))
    const page = (await res.json()) as { worklogs?: JiraWorklogRaw[]; total?: number }
    const raw = page.worklogs ?? []
    out.push(...toBookedWorklogs(issueKey, raw, creds.accountId, since))
    startAt += raw.length
    if (raw.length === 0 || startAt >= (page.total ?? 0)) break
  }
  return out
}

/**
 * Post the entries to Jira one by one; a failure doesn't stop the rest. Each
 * success is also appended to ~/.claude/activity-worklog-log.json so the local
 * audit trail (and the old Claude flow's idempotency) stays intact.
 */
export async function bookWorklogs(entries: WorklogPlanEntry[]): Promise<BookResult[]> {
  const who = 'Activity hours'
  const results: BookResult[] = []
  for (const entry of entries) {
    try {
      const worklogId = await changeJira(
        () => relayBook(who, entry),
        async (creds) => {
          const res = await jiraFetch(
            creds,
            `/rest/api/3/issue/${entry.issueKey}/worklog?notifyUsers=false`,
            { who, method: 'POST', body: buildWorklogBody(entry), change: true }
          )
          if (!res.ok) throw new Error(await errorText(res))
          return ((await res.json()) as { id?: string }).id ?? ''
        }
      )
      appendLoggedWorklogs([
        {
          date: entry.date,
          issueKey: entry.issueKey,
          hours: entry.hours,
          activity: entry.activity,
          worklogId,
          at: Date.now()
        }
      ])
      results.push({ ...pick(entry), ok: true })
    } catch (e) {
      results.push({ ...pick(entry), ok: false, error: messageOf(e) })
    }
  }
  bookedCache = null
  return results
}

function pick(e: WorklogPlanEntry): { date: string; issueKey: string; hours: number } {
  return { date: e.date, issueKey: e.issueKey, hours: e.hours }
}

const TODO_LIMIT = 50

const todoCache = new Map<string, { at: number; todos: JiraTodo[] }>()

const TODO_FIELDS = ['summary', 'issuetype', 'priority', 'assignee']

async function searchWithToken(
  creds: Creds,
  who: string,
  body: { jql: string; fields: string[]; maxResults: number }
): Promise<unknown> {
  const res = await jiraFetch(creds, '/rest/api/3/search/jql', { who, method: 'POST', body })
  if (!res.ok) throw new Error(await errorText(res))
  return res.json()
}

/** To-do tickets with these labels that are free or mine, in board order (60s cache). */
export async function fetchTodos(labels: string[]): Promise<{ todos: JiraTodo[]; error?: string }> {
  const key = labels.join(',')
  const hit = todoCache.get(key)
  if (hit && Date.now() - hit.at < CACHE_TTL_MS) return { todos: hit.todos }
  const who = 'To-do list'
  const jql = todoJql(labels)
  try {
    const todos = await readJira(
      async () => {
        const [issues, me] = await Promise.all([
          relaySearch(who, jql, TODO_FIELDS, TODO_LIMIT),
          relayMe(who)
        ])
        return mapTodos({ issues }, me)
      },
      async (creds) =>
        mapTodos(
          await searchWithToken(creds, who, { jql, fields: TODO_FIELDS, maxResults: TODO_LIMIT }),
          creds.accountId
        )
    )
    todoCache.set(key, { at: Date.now(), todos })
    return { todos }
  } catch (e) {
    return { todos: hit?.todos ?? [], error: e instanceof Error ? e.message : String(e) }
  }
}

/** My open issues (any project, not Done), as a raw `/search/jql` body. */
export async function fetchMyIssues(who: string): Promise<unknown> {
  const jql = 'assignee = currentUser() AND statusCategory != Done ORDER BY updated DESC'
  const fields = ['summary', 'status', 'assignee', 'issuetype', 'labels', 'updated']
  return readJira<unknown>(
    async () => ({ issues: await relaySearch(who, jql, fields, 100) }),
    (creds) => searchWithToken(creds, who, { jql, fields, maxResults: 100 })
  )
}

const byKey = (key: string): string => `key = "${key.replace(/["\\]/g, '')}"`

/** The ticket's status and newest changes, raw, for when it entered its status. */
export async function fetchStatusChanges(key: string): Promise<unknown> {
  const who = 'Work board'
  return readJira<unknown>(
    async () => {
      const [issue] = await relaySearch(who, byKey(key), ['status', 'created', 'changelog'], 1)
      if (!issue) throw new Error(`${key} not found`)
      return issue
    },
    async (creds) => {
      const res = await jiraFetch(
        creds,
        `/rest/api/3/issue/${encodeURIComponent(key)}?fields=status,created&expand=changelog`,
        { who }
      )
      if (!res.ok) throw new Error(await errorText(res))
      return res.json()
    }
  )
}

/** Status of one ticket for the status bar; null when Jira doesn't know it. */
export async function fetchTicketStatus(key: string): Promise<TicketStatus | null> {
  const who = 'Status bar'
  return readJira(
    async () => {
      const [issue] = await relaySearch(who, byKey(key), ['summary', 'status', 'assignee'], 1)
      return issue ? mapTicketStatus(issue, key) : null
    },
    async (creds) => {
      const res = await jiraFetch(
        creds,
        `/rest/api/3/issue/${encodeURIComponent(key)}?fields=summary,status,assignee`,
        { who }
      )
      if (res.status === 404) return null
      if (!res.ok) throw new Error(await errorText(res))
      return mapTicketStatus(await res.json(), key)
    }
  )
}

const issuePath = (key: string): string => `/rest/api/3/issue/${encodeURIComponent(key)}`

/** The moves a ticket can make now, raw. */
async function fetchTransitions(who: string, key: string): Promise<unknown> {
  return readJira(
    () => relayTransitions(who, key),
    async (creds) => {
      const res = await jiraFetch(creds, `${issuePath(key)}/transitions`, { who })
      if (!res.ok) throw new Error(await errorText(res))
      return res.json()
    }
  )
}

async function transition(
  who: string,
  key: string,
  to: { id: string; name: string }
): Promise<void> {
  await changeJira(
    () => relayTransition(who, key, to),
    async (creds) => {
      const res = await jiraFetch(creds, `${issuePath(key)}/transitions`, {
        who,
        method: 'POST',
        body: { transition: { id: to.id } },
        change: true
      })
      if (!res.ok) throw new Error(await errorText(res))
    }
  )
}

/** Move a ticket to the board stage; resolves to the status name it landed on. */
export async function moveTicket(key: string, stage: TicketStage): Promise<string> {
  const who = 'Move ticket'
  const to = pickTransition(await fetchTransitions(who, key), stage)
  if (!to) throw new Error(`no transition to ${stage} from the ticket's current status`)
  await transition(who, key, to)
  forgetTicket(key)
  return to.name
}

export interface TicketDetails {
  key: string
  summary: string
  type: string
  description: string
  assigneeId: string | null
  status: string
}

interface RawTicket {
  key?: string
  fields?: {
    summary?: string
    issuetype?: { name?: string }
    /** a document tree from the REST API, markdown from the Atlassian MCP server */
    description?: unknown
    assignee?: { accountId?: string } | null
    status?: { name?: string }
  }
}

export async function fetchTicket(key: string): Promise<TicketDetails> {
  const who = 'Start ticket'
  const fields = ['summary', 'issuetype', 'description', 'assignee', 'status']
  const issue = await readJira<RawTicket | null>(
    async () => {
      const [found] = await relaySearch(who, byKey(key), fields, 1)
      return (found as RawTicket | undefined) ?? null
    },
    async (creds) => {
      const res = await jiraFetch(
        creds,
        `/rest/api/3/issue/${encodeURIComponent(key)}?fields=${fields.join(',')}`,
        { who }
      )
      if (!res.ok) throw new Error(await errorText(res))
      return (await res.json()) as RawTicket
    }
  )
  if (!issue) throw new Error(`Jira has no ticket ${key}, or you can't see it`)
  const description = issue.fields?.description
  return {
    key: issue.key ?? key,
    summary: issue.fields?.summary ?? '',
    type: issue.fields?.issuetype?.name ?? '',
    description: typeof description === 'string' ? description : adfToText(description),
    assigneeId: issue.fields?.assignee?.accountId ?? null,
    status: issue.fields?.status?.name ?? ''
  }
}

type RawAssignee = { accountId?: string; displayName?: string } | null | undefined

/**
 * Who has each ticket when it isn't me: the assignee's name, or "unassigned".
 * Tickets on my name, and ones Jira can't find, are left out.
 */
export async function ticketsNotMine(keys: string[]): Promise<Map<string, string>> {
  const who = 'Work board'
  const out = new Map<string, string>()
  const add = (key: string, assignee: RawAssignee, me: string): void => {
    if (assignee?.accountId !== me) out.set(key, assignee?.displayName ?? 'unassigned')
  }
  await readJira(
    async () => {
      const me = await relayMe(who)
      for (let i = 0; i < keys.length; i += 100) {
        const some = keys.slice(i, i + 100)
        const jql = `key in (${some.map((k) => `"${k}"`).join(', ')})`
        for (const issue of await relaySearch(who, jql, ['assignee'], 100)) {
          // a moved ticket answers under its new key: nobody asked for that one
          if (issue.key && some.includes(issue.key))
            add(issue.key, issue.fields?.assignee as RawAssignee, me)
        }
      }
    },
    async (creds) => {
      await Promise.all(
        keys.map(async (key) => {
          const res = await jiraFetch(
            creds,
            `/rest/api/3/issue/${encodeURIComponent(key)}?fields=assignee`,
            { who }
          ).catch(() => null)
          if (!res?.ok) return
          const { fields } = (await res.json()) as { fields?: { assignee?: RawAssignee } }
          add(key, fields?.assignee, creds.accountId)
        })
      )
    }
  )
  return out
}

async function assignToMe(who: string, ticket: TicketDetails): Promise<void> {
  const me = await readJira(
    () => relayMe(who),
    async (creds) => creds.accountId
  )
  if (ticket.assigneeId === me) return
  await changeJira(
    () => relayAssign(who, ticket.key, me),
    async (creds) => {
      const res = await jiraFetch(creds, `${issuePath(ticket.key)}/assignee`, {
        who,
        method: 'PUT',
        body: { accountId: me },
        change: true
      })
      if (!res.ok) throw new Error(await errorText(res))
    }
  )
}

async function activate(who: string, ticket: TicketDetails): Promise<void> {
  if (ticket.status.toLowerCase() === 'active') return
  const { transitions = [] } = (await fetchTransitions(who, ticket.key)) as {
    transitions?: { id: string; to?: { name?: string } }[]
  }
  const active = transitions.find((t) => t.to?.name?.toLowerCase() === 'active')
  if (!active) throw new Error(`no transition to Active from "${ticket.status}"`)
  await transition(who, ticket.key, { id: active.id, name: 'Active' })
}

/** Put the ticket on my name and move it to Active; returns what failed. */
export async function claimTicket(ticket: TicketDetails): Promise<string[]> {
  const who = 'Start ticket'
  const warnings: string[] = []
  await assignToMe(who, ticket).catch((e) => warnings.push(`assign: ${messageOf(e)}`))
  await activate(who, ticket).catch((e) => warnings.push(`move to Active: ${messageOf(e)}`))
  todoCache.clear()
  return warnings
}
