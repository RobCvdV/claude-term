import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { StatusServer } from './status-server'

/** Moving a tab's session to the background, over the real HTTP endpoints. */
let server: StatusServer

async function post(path: string, body: object, tab = 't1', bg = false): Promise<string> {
  const query = `tab=${tab}&token=${server.token}${bg ? '&bg=1' : ''}`
  const res = await fetch(`http://127.0.0.1:${server.port}${path}?${query}`, {
    method: 'POST',
    body: JSON.stringify(body)
  })
  return res.text()
}
const hook = (name: string, extra: object = {}): Promise<string> =>
  post('/hook', { hook_event_name: name, session_id: 'old', ...extra })

const monitorCall = {
  tool_name: 'Monitor',
  tool_input: { description: 'ci', command: 'watch ci' },
  tool_response: { taskId: 'm1', timeoutMs: 600_000 }
}
const monitorTask = { id: 'm1', type: 'monitor', status: 'running', description: 'ci' }

beforeEach(async () => {
  server = new StatusServer()
  await server.start()
  server.registerTab('t1', '/tmp', [], false)
  server.markClaudeActive('t1', 'old')
})
afterEach(() => server.stop())

describe('which sessions a restart would interrupt', () => {
  it('leaves an idle session with nothing running alone', async () => {
    await hook('Stop', { background_tasks: [] })
    expect(server.workingTabs()).toEqual([])
  })

  it('knows the command and the limit of a running monitor', async () => {
    await hook('PostToolUse', monitorCall)
    await hook('Stop', { background_tasks: [monitorTask] })
    const [tab] = server.workingTabs()
    expect(tab).toMatchObject({ tabId: 't1', sessionId: 'old', busy: false })
    expect(tab.monitors).toMatchObject([{ id: 'm1', command: 'watch ci', limitMs: 600_000 }])
  })

  it('forgets a monitor that ended', async () => {
    await hook('PostToolUse', monitorCall)
    await hook('Stop', { background_tasks: [] })
    expect(server.workingTabs()).toEqual([])
  })

  it('does not count a tab that already shows a background session', async () => {
    await hook('UserPromptSubmit')
    expect(server.workingTabs()).toHaveLength(1)
    server.markAttached('t1', 'old', 'old')
    expect(server.workingTabs()).toEqual([])
  })
})

describe('when a session may be typed into', () => {
  it('moves with a permission prompt open, but not with a question', async () => {
    await hook('PermissionRequest', { tool_name: 'Bash', tool_input: { command: 'x' } })
    expect(server.moveState('t1')).toMatchObject({ blocker: null, permission: true })
    await hook('PermissionRequest', { tool_name: 'AskUserQuestion', tool_input: {} })
    expect(server.moveState('t1').blocker).toBe('it waits for your answer')
  })

  it('sees calls in flight until each has ended', () => {
    server.markTool('t1', 'Bash', null, { id: 'a', agent: false })
    server.markTool('t1', 'Read', null, { id: 'b', agent: false })
    server.markTool('t1', 'Grep', null, { id: 'c', agent: true })
    server.markTool('t1', null, null, { id: 'a', agent: false })
    expect(server.moveState('t1')).toMatchObject({ tools: ['Read'], agentTools: ['Grep'] })
  })

  it('forgets a call whose end was never reported once the turn is over', async () => {
    server.markTool('t1', 'Read', null, { id: 'a', agent: false })
    await hook('Stop', { background_tasks: [] })
    expect(server.moveState('t1').tools).toEqual([])
  })

  it('leaves unsent text in the prompt box alone', () => {
    server.noteTyping('t1', true)
    expect(server.moveState('t1').blocker).toMatch(/unsent text/)
  })
})

describe('the move itself', () => {
  it('keeps the tab on its session, under the new id', async () => {
    await hook('UserPromptSubmit')
    server.beginMove('t1')
    await hook('SessionEnd', { reason: 'prompt_input_exit' })
    server.endMove('t1', { sessionId: 'new', jobId: 'job' })
    expect(server.snapshot('t1')).toMatchObject({ claudeActive: true, sessionId: 'new' })
    expect(server.jobOf('t1')).toBe('job')
  })

  it('lets the session end normally after a move that failed', async () => {
    server.beginMove('t1')
    server.endMove('t1', null)
    await hook('SessionEnd', { reason: 'prompt_input_exit' })
    expect(server.snapshot('t1')?.claudeActive).toBe(false)
  })

  it('is over once the tab is back at its shell', () => {
    server.markAttached('t1', 'old', 'job')
    ;(server as unknown as { attached: Map<string, { since: number }> }).attached.get('t1')!.since =
      0
    server.setShellCommand('t1', null)
    expect(server.snapshot('t1')?.claudeActive).toBe(false)
    expect(server.jobOf('t1')).toBeNull()
  })
})

describe('what a moved session has running', () => {
  const shellTask = { id: 'b1', type: 'shell', status: 'running', command: 'npm run build' }

  it('is kept through its start in the background, and shown by the next run', async () => {
    await hook('PostToolUse', monitorCall)
    await hook('Stop', { background_tasks: [shellTask, monitorTask] })
    server.beginMove('t1')
    server.endMove('t1', { sessionId: 'new', jobId: 'job' })
    await hook('SessionStart', { session_id: 'new', source: 'resume' })
    const [{ sessionId, saved }] = server.attachedWork()
    expect(sessionId).toBe('new')

    server.registerTab('t2', '/tmp', [], false)
    server.markClaudeActive('t2', 'new')
    server.markAttached('t2', 'new', 'job')
    server.restoreWork('t2', saved)
    expect(server.snapshot('t2')?.running).toMatchObject([{ label: 'npm run build' }])
    server.markTaskEnded('t2', 'b1')
    expect(server.snapshot('t2')?.running).toEqual([])
  })

  it('is gone after a /clear', async () => {
    await hook('Stop', { background_tasks: [shellTask] })
    server.endMove('t1', { sessionId: 'new', jobId: 'job' })
    await hook('SessionStart', { session_id: 'new', source: 'clear' })
    expect(server.attachedWork()[0].saved.work).toEqual([])
  })
})

describe('reports of background sessions', () => {
  const line = (session_id: string): object => ({ session_id, session_name: `name ${session_id}` })

  it('go to the tab that shows the session, whatever tab it started in', async () => {
    server.registerTab('t2', '/tmp', [], false)
    server.markClaudeActive('t2', 'other')
    await post('/statusline', line('other'), 't1', true)
    expect(server.snapshot('t2')?.payload).toMatchObject({ session_name: 'name other' })
    expect(server.snapshot('t1')?.payload).toBeNull()
  })

  it('still reach their tab after a /clear gave the session a new id', async () => {
    const seen: string[] = []
    server.onModEvent = (tabId, e) => seen.push(`${tabId} ${e.kind}`)
    await post('/mod', { kind: 'session.switch', session_id: 'new', from: 'old' }, 't9', true)
    expect(seen).toEqual(['t1 session.switch'])
  })

  it('do not take over the tab they were started from', async () => {
    await post('/statusline', line('agent'), 't1', true)
    expect(server.snapshot('t1')).toMatchObject({ sessionId: 'old', payload: null })
  })
})

it('hands the mod a prompt to submit', async () => {
  server.promptFor = (tabId, e) => (tabId === 't1' && e.kind === 'keys' ? 'start it again' : null)
  const keys = { kind: 'keys', session_id: 'old', state: 'prompt' }
  expect(JSON.parse(await post('/mod', keys))).toEqual({ prompt: 'start it again' })
  expect(await post('/mod', { kind: 'other' })).toBe('{}')
})
