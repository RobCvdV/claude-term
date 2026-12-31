import { tmpdir } from 'os'
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'fs'
import { join } from 'path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const at = vi.hoisted(() => ({ profile: '' }))
vi.mock('electron', () => ({
  app: { getPath: () => at.profile },
  safeStorage: {}
}))
const logged = vi.hoisted(() => vi.fn())
vi.mock('./worklog-store', () => ({ appendLoggedWorklogs: logged }))

import { bookWorklogs, claimTicket, fetchBooked, jiraStatus, moveTicket } from './jira-client'
import { setJiraRelay } from './jira-relay'
import { RelayError, type McpRelay, type RelayRequest } from './mcp-relay'
import { localDateOf } from './jira-helpers'

const entry = { date: '2026-08-06', issueKey: 'MTX-1', hours: 2.5, activity: 'coding' as const }
const ticket = { key: 'MTX-1', summary: '', type: 'Bug', description: '' }
const TRANSITIONS = {
  data: {
    transitions: [
      { id: '71', to: { name: 'Active', statusCategory: { key: 'indeterminate' } } },
      { id: '51', to: { name: 'Deploy', statusCategory: { key: 'indeterminate' } } }
    ]
  }
}

type Reply = (req: RelayRequest) => unknown
let asked: RelayRequest[]
let state: string
const fetched = vi.fn()

function relay(answer: Reply): void {
  setJiraRelay({
    status: () => ({ state, message: null }),
    record: (_req: unknown, run: () => unknown) => run(),
    call: async (req: RelayRequest) => {
      asked.push(req)
      if (req.tool === 'atlassianUserInfo') return { data: { accountId: 'me' } }
      return answer(req)
    }
  } as unknown as McpRelay)
}

function withToken(): void {
  const token = Buffer.from('t').toString('base64')
  writeFileSync(
    join(at.profile, 'jira-credentials.json'),
    JSON.stringify({ email: 'a@b.nl', token, enc: false, accountId: 'me', base: 'https://jira' })
  )
}

const changes = (): RelayRequest[] =>
  asked.filter((r) => ['executeWrite', 'transitionJiraIssue', 'editJiraIssue'].includes(r.tool))

beforeEach(() => {
  at.profile = mkdtempSync(join(tmpdir(), 'jira-writes-'))
  asked = []
  state = 'ready'
  logged.mockReset()
  fetched.mockReset()
  fetched.mockImplementation(async () => Response.json({ id: '9' }))
  vi.stubGlobal('fetch', fetched)
})
afterEach(() => {
  setJiraRelay(null)
  vi.unstubAllGlobals()
  if (existsSync(at.profile)) rmSync(at.profile, { recursive: true })
})

describe('booking hours', () => {
  it('books through Claude and keeps the local log', async () => {
    relay(() => ({ data: { id: '42' } }))
    expect(await bookWorklogs([entry])).toMatchObject([{ issueKey: 'MTX-1', ok: true }])
    expect(asked[0]).toMatchObject({
      tool: 'executeWrite',
      args: {
        name: 'addOrEditJiraIssueWorklog',
        inputs: {
          issueIdOrKey: 'MTX-1',
          timeSpent: '2h 30m',
          comment: 'coding',
          started: expect.stringMatching(/^2026-08-06T09:00:00/)
        }
      }
    })
    expect(logged.mock.calls[0][0]).toMatchObject([{ worklogId: '42', hours: 2.5 }])
    expect(fetched).not.toHaveBeenCalled()
  })

  it('uses the token when the call never left claude-term', async () => {
    withToken()
    relay(() => {
      throw new RelayError('paused', 'unsent')
    })
    expect(await bookWorklogs([entry])).toMatchObject([{ ok: true }])
    expect(fetched).toHaveBeenCalledTimes(1)
  })

  it('never books again when the first try may have gone through', async () => {
    withToken()
    relay(() => {
      throw new RelayError('no answer in time', 'unknown')
    })
    const [r] = await bookWorklogs([entry])
    expect(r.ok).toBe(false)
    expect(r.error).toMatch(/may have gone through/)
    expect(fetched).not.toHaveBeenCalled()
    expect(logged).not.toHaveBeenCalled()
  })

  it("passes on Jira's refusal and books the rest", async () => {
    withToken()
    relay((req) => {
      if (JSON.stringify(req.args).includes('MTX-1'))
        throw new RelayError('no permission', 'failed')
      return { data: { id: '43' } }
    })
    const res = await bookWorklogs([entry, { ...entry, issueKey: 'MTX-2' }])
    expect(res.map((r) => [r.ok, r.error])).toEqual([
      [false, 'no permission'],
      [true, undefined]
    ])
    expect(fetched).not.toHaveBeenCalled()
  })
})

describe('booked hours', () => {
  it('reads every page, of tickets and of worklogs, and keeps mine', async () => {
    const today = localDateOf(new Date())
    const log = (id: string, who: string): object => ({
      id,
      author: { accountId: who },
      started: `${today}T09:00:00.000`,
      timeSpentSeconds: 3600,
      comment: 'coding'
    })
    relay((req) => {
      if (req.tool === 'searchJiraIssuesUsingJql') {
        return req.args.nextPageToken
          ? { issues: { nodes: [{ key: 'B-1' }], pageInfo: { hasNextPage: false } } }
          : {
              issues: { nodes: [{ key: 'A-1' }], pageInfo: { hasNextPage: true, endCursor: 'p2' } }
            }
      }
      const { issueIdOrKey, startAt } = req.args.inputs as { issueIdOrKey: string; startAt: number }
      if (issueIdOrKey === 'B-1') return { data: { total: 1, worklogs: [log('3', 'you')] } }
      return { data: { total: 2, worklogs: [startAt ? log('2', 'me') : log('1', 'me')] } }
    })
    const r = await fetchBooked(1)
    expect(r).toMatchObject({
      ok: true,
      booked: [
        { issueKey: 'A-1', worklogId: '1', hours: 1, comment: 'coding' },
        { issueKey: 'A-1', worklogId: '2' }
      ]
    })
    expect(r.ok && r.booked).toHaveLength(2)
  })
})

describe('moving and claiming a ticket', () => {
  it('moves it with the transition that leads to the stage', async () => {
    relay((req) => (req.tool === 'executeRead' ? TRANSITIONS : {}))
    expect(await moveTicket('MTX-1', 'deploy')).toBe('Deploy')
    expect(changes().map((r) => r.args)).toMatchObject([
      { issueIdOrKey: 'MTX-1', transition: { id: '51' } }
    ])
  })

  it('changes nothing when no transition leads there', async () => {
    relay(() => ({ data: { transitions: [] } }))
    await expect(moveTicket('MTX-1', 'deploy')).rejects.toThrow(/^no transition to deploy/)
    expect(changes()).toHaveLength(0)
  })

  it('claims a ticket: my name, then Active', async () => {
    relay((req) => (req.tool === 'executeRead' ? TRANSITIONS : {}))
    expect(await claimTicket({ ...ticket, assigneeId: null, status: 'To Do' })).toEqual([])
    expect(changes().map((r) => r.args)).toMatchObject([
      { assignee: { id: 'me' } },
      { transition: { id: '71' } }
    ])
  })

  it('leaves alone what is already right', async () => {
    relay(() => TRANSITIONS)
    expect(await claimTicket({ ...ticket, assigneeId: 'me', status: 'Active' })).toEqual([])
    expect(changes()).toHaveLength(0)
  })

  it('warns about what failed and still does the rest', async () => {
    relay((req) => {
      if (req.tool === 'editJiraIssue') throw new RelayError('not assignable', 'failed')
      return req.tool === 'executeRead' ? TRANSITIONS : {}
    })
    expect(await claimTicket({ ...ticket, assigneeId: null, status: 'To Do' })).toEqual([
      'assign: not assignable'
    ])
    expect(changes().at(-1)?.tool).toBe('transitionJiraIssue')
  })
})

describe('jiraStatus', () => {
  it('tells the Claude connection and the token apart', () => {
    relay(() => ({}))
    expect(jiraStatus()).toEqual({ connected: false, claude: true })
    state = 'signin'
    expect(jiraStatus()).toEqual({ connected: false, claude: false })
    withToken()
    expect(jiraStatus()).toEqual({ connected: true, email: 'a@b.nl', claude: false })
  })
})
