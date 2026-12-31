import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { RelayView } from '../shared/relay'
import { answerData, McpRelay, refusalOf, type RelayError, type RelayRequest } from './mcp-relay'

const SEARCH: RelayRequest = {
  service: 'jira',
  tool: 'searchJiraIssuesUsingJql',
  args: { jql: 'key = A-1' },
  who: 'Status bar',
  detail: 'key = A-1',
  sum: () => '1 ticket'
}

let relay: McpRelay
let views: RelayView[]
let sessions: { url: string; exit: (why: string | null) => void; stopped: boolean }[]
const timings = { call: 400, poll: 100, start: 300 }

const post = async (path: string, body: object, n = sessions.length - 1): Promise<Response> =>
  fetch(`${sessions[n].url}${path}`, { method: 'POST', body: JSON.stringify(body) })
const next = async (): Promise<{ jobs: { id: string; tool: string; args: object }[] }> =>
  (await post('/next', {})).json() as never
const launched = (n = 1): Promise<void> =>
  vi.waitFor(() => expect(sessions).toHaveLength(n), { timeout: 1000 })

beforeEach(() => {
  views = []
  sessions = []
  relay = new McpRelay({
    timings,
    onChange: (v) => views.push(v),
    launch: async (url, onExit) => {
      const s = { url, exit: onExit, stopped: false }
      sessions.push(s)
      return { stop: () => void (s.stopped = true) }
    }
  })
})
afterEach(() => relay.stop())

describe('McpRelay', () => {
  it('starts with the first lookup and passes its answer back', async () => {
    expect(relay.status().state).toBe('idle')
    const asked = relay.call(SEARCH)
    await launched()
    expect(relay.status().state).toBe('starting')
    await post('/state', { state: 'ready', message: 'plugin_atlassian_atlassian' })
    const { jobs } = await next()
    expect(jobs).toMatchObject([{ tool: SEARCH.tool, args: SEARCH.args }])
    await post('/done', { id: jobs[0].id, isError: false, data: { issues: [] } })
    expect(await asked).toEqual({ issues: [] })
    const [call] = relay.view().calls
    expect(call).toMatchObject({
      who: 'Status bar',
      via: 'claude',
      state: 'ok',
      result: '1 ticket'
    })
    expect(relay.answer(call.id)).toContain('issues')
  })

  it('refuses a tool that is not on the list, without starting a session', async () => {
    for (const tool of ['executeWrite', 'executeRead', 'deleteJiraIssue']) {
      await expect(relay.call({ ...SEARCH, tool })).rejects.toThrow(/not on the relay's list/)
    }
    expect(sessions).toHaveLength(0)
    expect(relay.view().calls.every((c) => c.state === 'refused')).toBe(true)
  })

  it('rejects an error answer with its text', async () => {
    const asked = relay.call(SEARCH)
    const failed = expect(asked).rejects.toThrow('bad JQL')
    await launched()
    const { jobs } = await next()
    await post('/done', {
      id: jobs[0].id,
      isError: true,
      content: [{ type: 'text', text: 'bad JQL' }]
    })
    await failed
    expect(relay.view().calls[0]).toMatchObject({ state: 'failed', result: 'bad JQL' })
  })

  it('turns callers away after a needed sign-in, until restarted', async () => {
    const asked = expect(relay.call(SEARCH)).rejects.toThrow('sign in first')
    await launched()
    await post('/state', { state: 'signin', message: 'sign in first' })
    await asked
    expect(relay.status()).toEqual({ state: 'signin', message: 'sign in first' })
    expect(sessions[0].stopped).toBe(true)
    await expect(relay.call(SEARCH)).rejects.toThrow('sign in first')
    expect(sessions).toHaveLength(1)
    relay.restart()
    await launched(2)
    expect(relay.status().state).toBe('starting')
  })

  it('gives up on a session that never connects', async () => {
    await expect(relay.call(SEARCH)).rejects.toThrow('did not connect in time')
    expect(relay.status().state).toBe('error')
    expect(sessions[0].stopped).toBe(true)
  })

  it('reports why a session ended by itself', async () => {
    const asked = expect(relay.call(SEARCH)).rejects.toThrow('not logged in')
    await launched()
    sessions[0].exit('not logged in')
    await asked
    expect(relay.status()).toEqual({ state: 'error', message: 'not logged in' })
  })

  it('starts again with the next lookup after a working session crashed', async () => {
    void relay.call(SEARCH).catch(() => {})
    await launched()
    await post('/state', { state: 'ready', message: 's' })
    sessions[0].exit(null)
    expect(relay.status().state).toBe('error')
    void relay.call(SEARCH).catch(() => {})
    await launched(2)
  })

  it('starts afresh when a connected session stops picking up work', async () => {
    const first = expect(relay.call(SEARCH)).rejects.toThrow('no answer in time')
    await launched()
    await post('/state', { state: 'ready', message: 's' })
    await first
    expect(relay.status().state).toBe('idle')
    expect(sessions[0].stopped).toBe(true)
  })

  it('tells a call that was never sent from one that may have run', async () => {
    const outcome = (): Promise<string> =>
      relay.call(SEARCH).then(
        () => 'ok',
        (e: RelayError) => e.outcome
      )
    const unsent = outcome()
    await launched()
    relay.restart()
    expect(await unsent).toBe('unsent')

    await launched(2)
    const cut = outcome()
    await next()
    relay.restart()
    expect(await cut).toBe('unknown')

    await launched(3)
    const refused = outcome()
    const thrown = outcome()
    const { jobs } = await next()
    await post('/done', { id: jobs[0].id, isError: true, data: 'no permission' })
    await post('/done', { id: jobs[1].id, isError: true, error: 'connection lost', lost: true })
    expect(await refused).toBe('failed')
    expect(await thrown).toBe('unknown')

    relay.setEnabled(false)
    expect(await outcome()).toBe('unsent')
  })

  it('marks a change in the log, under the name of its operation', async () => {
    void relay
      .call({
        ...SEARCH,
        tool: 'executeWrite',
        args: { name: 'addOrEditJiraIssueWorklog', inputs: { issueIdOrKey: 'A-1' } }
      })
      .catch(() => {})
    expect(relay.view().calls[0]).toMatchObject({ what: 'addOrEditJiraIssueWorklog', change: true })
    await launched()
  })

  it('while paused stops the session and starts none', async () => {
    const asked = expect(relay.call(SEARCH)).rejects.toThrow('paused')
    await launched()
    relay.setEnabled(false)
    await asked
    expect(sessions[0].stopped).toBe(true)
    await expect(relay.call(SEARCH)).rejects.toThrow('paused')
    expect(sessions).toHaveLength(1)
    relay.setEnabled(true)
    expect(relay.status().state).toBe('idle')
  })

  it('ignores an ended session and strangers', async () => {
    void relay.call(SEARCH).catch(() => {})
    await launched()
    relay.restart()
    await launched(2)
    expect((await post('/state', { state: 'ready' }, 0)).status).toBe(410)
    expect(relay.status().state).toBe('starting')
    const { origin } = new URL(sessions[1].url)
    expect((await fetch(`${origin}/guess/2/next`, { method: 'POST', body: '{}' })).status).toBe(403)
    expect((await fetch(`${sessions[1].url}/next`)).status).toBe(403)
  })

  it('answers an idle poll empty', async () => {
    void relay.call(SEARCH).catch(() => {})
    await launched()
    expect((await next()).jobs).toHaveLength(1)
    expect((await next()).jobs).toHaveLength(0)
  })

  it('logs calls made with our own token, failures too', async () => {
    const call = { who: 'Move ticket', service: 'jira', what: 'POST /x', detail: '', change: true }
    await relay.record({ ...call, via: 'token' }, async () => 'done')
    await relay
      .record({ ...call, via: 'token' }, () => Promise.reject(new Error('Jira 403')))
      .catch(() => {})
    expect(relay.view().calls.map((c) => [c.via, c.state])).toEqual([
      ['token', 'failed'],
      ['token', 'ok']
    ])
  })
})

describe('answerData', () => {
  it('prefers the structured result, else reads the JSON text', () => {
    expect(answerData({ data: { a: 1 }, content: [{ type: 'text', text: '2' }] })).toEqual({ a: 1 })
    expect(answerData({ data: null, content: [{ type: 'text', text: '{"a":2}' }] })).toEqual({
      a: 2
    })
    expect(answerData({ content: [{ type: 'text', text: 'oops' }] })).toBe('oops')
  })
})

describe('refusalOf', () => {
  const answer = (message: string, statusCode: number): object => ({
    error: true,
    message,
    statusCode
  })

  it("puts Jira's own words first", () => {
    const body = { errorMessages: ['No such issue.'], errors: { timeSpent: 'Too short.' } }
    expect(refusalOf(answer(JSON.stringify(body), 404))).toEqual({
      why: 'No such issue. Too short.',
      certain: true
    })
    expect(refusalOf(answer('Slow down', 429))).toEqual({ why: 'Slow down', certain: true })
  })

  it('is not certain after a server error', () => {
    expect(refusalOf(answer('Bad gateway', 502))).toEqual({ why: 'Bad gateway', certain: false })
  })

  it('keeps text, and anything else as it came', () => {
    expect(refusalOf('bad JQL')).toEqual({ why: 'bad JQL', certain: true })
    expect(refusalOf({ a: 1 })).toEqual({ why: '{"a":1}', certain: true })
  })
})
