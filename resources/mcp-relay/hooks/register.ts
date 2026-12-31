import type { EngineInterface as Engine, Register } from 'claude-code'
import { refusal } from './allowed'

/** A call claude-term hands out (`/next`), answered on `/done`. */
interface Job {
  id: string
  service: string
  tool: string
  args: Record<string, unknown>
}

/** Where Claude Code may have Atlassian: the plugin, or a claude.ai connector. */
const SERVERS = ['plugin:atlassian:atlassian', 'claude.ai Atlassian MCP', 'claude.ai Atlassian']
const CONNECT_TRIES = 25
/** claude-term gone for this many tries in a row: it isn't coming back for this session */
const MAX_FAILURES = 30

/** Claude Code's spelling of the connected Atlassian server, as in its tools' names. */
async function connected($: Engine): Promise<string | null> {
  for (const { name } of await $.tool.list()) {
    const server = /^mcp__(.*atlassian.*)__searchJiraIssuesUsingJql$/i.exec(name)?.[1]
    if (server) return server
  }
  return null
}

async function whyNot($: Engine): Promise<{ state: 'signin' | 'error'; message: string }> {
  let message = 'Claude Code has no Atlassian plugin or connector'
  for (const server of SERVERS) {
    const r = await $.mcp.connect(server).catch(() => null)
    if (!r || r.isConnected || r.reason === 'unlisted') continue
    if (r.reason === 'auth') return { state: 'signin', message: r.message }
    message = r.message
  }
  return { state: 'error', message }
}

async function serve($: Engine, base: string): Promise<void> {
  const post = async (path: string, body: object): Promise<Record<string, unknown>> => {
    const r = await $.http.fetch(`${base}${path}`, {
      method: 'POST',
      body: JSON.stringify(body),
      timeoutMs: 60_000
    })
    return JSON.parse(r.text) as Record<string, unknown>
  }
  // a child process: a $.clock wait counts against the hook's time
  const sleep = (s: number): Promise<unknown> => $.process.run(['sleep', String(s)]).catch(() => {})

  let server: string | null = null
  for (let i = 0; i < CONNECT_TRIES && !server; i++) {
    server = await connected($)
    if (!server) await sleep(1)
  }
  if (!server) {
    await post('/state', await whyNot($)).catch(() => {})
    return
  }
  const jira = server
  await post('/state', { state: 'ready', message: jira }).catch(() => {})

  const run = async (job: Job): Promise<void> => {
    let answer: object
    let called = false
    try {
      const no = refusal(job.service, job.tool, job.args)
      if (no) throw new Error(no)
      called = true
      const r = await $.mcp.call(jira, job.tool, job.args)
      answer = { isError: r.isError, data: r.structuredContent ?? null, content: r.content }
    } catch (e) {
      // thrown, not answered: the call may have run all the same
      answer = { isError: true, lost: called, error: e instanceof Error ? e.message : String(e) }
    }
    await post('/done', { id: job.id, ...answer }).catch(() => {})
  }

  for (let failures = 0; failures < MAX_FAILURES;) {
    try {
      const { jobs } = await post('/next', {})
      failures = 0
      for (const job of (jobs ?? []) as Job[]) void run(job)
    } catch {
      failures++
      await sleep(1)
    }
  }
}

export const register: Register = (on) => {
  on('session.start', async ($, e, next) => {
    const started = await next(e)
    const base = await $.env.get('CLAUDE_TERM_RELAY_URL')
    // not awaited: the MCP servers connect once the session has started
    if (base) void serve($, base)
    return started
  })
}
