import { describe, expect, it, vi } from 'vitest'
import { mkdtempSync, readFileSync, rmSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { NO_AWAKE_SCHEDULE, type AwakeState, type ServerFrame } from 'claude-term-protocol'
import type { PushNotice } from './notifier'
import type { TabStatus } from '../../shared/types'
import { ConversationFeed } from './conversation-feed'
import { Notifier } from './notifier'
import { PromptQueue } from './prompt-queue'
import { PushSender } from './push-sender'
import { CompanionHub, toSession } from './hub'
import { ParkedPrompts, type ParkedResponse } from './parked-prompts'
import { CompanionServer } from './server'
import { DeviceRegistry } from './devices'
import { Pairing } from './pairing'

const SCREEN_ROWS = ['> ready', '  waiting for input']

function tabStatus(over: Partial<TabStatus> = {}): TabStatus {
  return {
    tabId: 't1',
    claudeActive: true,
    activity: 'busy',
    busySince: 1000,
    sessionId: 's1',
    exitCode: null,
    cwd: '/Users/rob/Dev/thing',
    addedDirs: [],
    removedDirs: [],
    payload: null,
    git: null,
    ci: null,
    extraRepos: [],
    ...over
  }
}

function fakeRes(): ParkedResponse {
  return {
    writableEnded: false,
    writeHead() {
      return this
    },
    end() {
      ;(this as { writableEnded: boolean }).writableEnded = true
    },
    on() {
      return this
    }
  }
}

/** A stand-in transport that records what would go out. */
function fakeServer(): CompanionServer & {
  sent: { deviceId: string; frame: ServerFrame }[]
  broadcasts: ServerFrame[]
  authed: number
  paired: number
  attentive: string[]
} {
  const api = {
    authed: 1,
    paired: 1,
    sent: [] as { deviceId: string; frame: ServerFrame }[],
    broadcasts: [] as ServerFrame[],
    authenticatedCount() {
      return api.authed
    },
    broadcast(frame: ServerFrame) {
      api.broadcasts.push(frame)
    },
    sendTo(deviceId: string, frame: ServerFrame) {
      api.sent.push({ deviceId, frame })
    },
    attentive: [] as string[],
    attentiveDevices() {
      return new Set(api.attentive)
    },
    onPresence: (() => {}) as (count: number) => void,
    onReady: (() => {}) as (deviceId: string, name: string) => void,
    onGone: (() => {}) as (deviceId: string) => void,
    onFrame: (() => {}) as (deviceId: string, frame: never) => void
  }
  return api as unknown as ReturnType<typeof fakeServer>
}

function setup(statuses: TabStatus[] = [tabStatus()]): {
  hub: CompanionHub
  server: ReturnType<typeof fakeServer>
  parked: ParkedPrompts
  feed: ConversationFeed
  injectPrompt: ReturnType<typeof vi.fn>
  screen: ReturnType<typeof vi.fn>
  addRule: ReturnType<typeof vi.fn>
  focusTab: ReturnType<typeof vi.fn>
  closeTab: ReturnType<typeof vi.fn>
  queue: PromptQueue
  pushed: PushNotice[]
  setPushToken: (token: string | null) => void
  awake: () => AwakeState
} {
  let awake: AwakeState = { until: null, scheduled: false, schedule: NO_AWAKE_SCHEDULE }
  const server = fakeServer()
  const parked = new ParkedPrompts()
  const injectPrompt = vi.fn(() => true)
  const screen = vi.fn(async () => SCREEN_ROWS as string[] | null)
  const addRule = vi.fn(() => true)
  const focusTab = vi.fn()
  const closeTab = vi.fn()
  let pushToken: string | null = 'ExponentPushToken[test]'
  const pushed: PushNotice[] = []
  const notifier = new Notifier({ hostFocused: () => false })
  const push = {
    send: async (_targets: unknown, notice: PushNotice) => {
      pushed.push(notice)
      return 1
    }
  } as unknown as PushSender
  const queue = new PromptQueue({
    deliver: injectPrompt,
    ready: (tabId) => {
      const s = statuses.find((x) => x.tabId === tabId)
      return Boolean(s?.claudeActive) && s?.activity !== 'needs-attention'
    }
  })
  const feed = new ConversationFeed({
    turnsFor: () => [{ role: 'claude', time: null, text: 'hello there' }],
    sessionOf: (tabId) => statuses.find((s) => s.tabId === tabId)?.sessionId ?? null
  })
  const hub = new CompanionHub({
    server,
    parked,
    feed,
    snapshots: () => statuses,
    snapshot: (tabId) => statuses.find((s) => s.tabId === tabId) ?? null,
    queue,
    notifier,
    push,
    pairedCount: () => server.paired,
    pushTargets: () => (pushToken ? [{ deviceId: 'd1', token: pushToken }] : []),
    screen,
    addRule,
    focusTab,
    closeTab,
    tabTitle: (tabId) => (tabId === 't1' ? 'feat/claudia' : null),
    findSessions: (query) =>
      query === 'login'
        ? [
            {
              sessionId: 's9',
              name: 'Login token storage',
              aliases: [],
              ticket: null,
              branch: null,
              folders: ['/src/app'],
              lastActive: 1,
              tabId: null
            }
          ]
        : [],
    awake: {
      state: () => awake,
      set: (until) => (awake = { ...awake, until, scheduled: false }),
      setSchedule: (schedule) => (awake = { ...awake, schedule })
    }
  })
  hub.start()
  return {
    hub,
    server,
    parked,
    feed,
    injectPrompt,
    screen,
    addRule,
    focusTab,
    closeTab,
    queue,
    pushed,
    setPushToken: (token) => (pushToken = token),
    awake: () => awake
  }
}

/** Park a prompt and return its id. */
function park(parked: ParkedPrompts, tabId = 't1', tool = 'Bash'): string {
  if (tool === 'AskUserQuestion') {
    const input = { questions: [{ question: 'Tabs or spaces?', options: [{ label: 'Spaces' }] }] }
    return parked.parkForMod(tabId, { sessionId: null, toolName: tool, input })!.id
  }
  parked.tryPark(
    tabId,
    {
      hook_event_name: tool === 'AskUserQuestion' ? 'PreToolUse' : 'PermissionRequest',
      tool_name: tool,
      tool_input: tool === 'AskUserQuestion' ? { questions: [] } : { command: 'ls' }
    },
    fakeRes()
  )
  return parked.pending().at(-1)!.id
}

describe('toSession', () => {
  it('says what a busy session is doing, and nothing once it stops', () => {
    const doing = {
      word: 'Tinkering',
      mode: 'tool-use',
      tool: 'Bash',
      detail: 'npm test',
      steps: 2
    }
    expect(toSession(tabStatus({ activity: 'busy', doing }), []).doing).toEqual(doing)
    expect(toSession(tabStatus({ activity: 'idle', doing }), []).doing).toBeNull()
  })

  it('names the row after the folder the session is in', () => {
    expect(toSession(tabStatus(), []).folder).toBe('thing')
  })

  it('prefers the current directory the session reports, when it has moved', () => {
    const status = tabStatus({
      payload: { workspace: { current_dir: '/Users/rob/Dev/elsewhere' } }
    })
    expect(toSession(status, []).folder).toBe('elsewhere')
  })

  it('carries branch and model when known, null when not', () => {
    const bare = toSession(tabStatus(), [])
    expect(bare.branch).toBeNull()
    expect(bare.model).toBeNull()

    const rich = toSession(
      tabStatus({
        git: {
          branch: 'feature/x',
          changed: 0,
          unpushed: 0,
          behind: 0,
          remoteUrl: '',
          prUrl: null
        } as TabStatus['git'],
        payload: { model: { display_name: 'Opus 5' } }
      }),
      ['p1']
    )
    expect(rich.branch).toBe('feature/x')
    expect(rich.model).toBe('Opus 5')
    expect(rich.pendingPromptIds).toEqual(['p1'])
  })
})

describe('CompanionHub', () => {
  it('parks prompts while any device is paired, connected or not', () => {
    const { server, parked } = setup()
    server.authed = 0
    expect(parked.canPark('t1')).toBe(true)
    server.paired = 0
    expect(parked.canPark('t1')).toBe(false)
  })

  it('announces a parked prompt and its resolution', () => {
    const { server, parked } = setup()
    const id = park(parked)
    expect(server.broadcasts[0]).toMatchObject({ type: 'prompt' })

    parked.decide(id, { kind: 'allow' })
    expect(server.broadcasts[1]).toEqual({
      type: 'promptResolved',
      promptId: id,
      tabId: 't1',
      outcome: 'answered'
    })
  })

  it('keeps holding prompts when the last device disconnects', () => {
    const { server, parked } = setup()
    park(parked)
    server.onPresence(0)
    expect(parked.pending()).toHaveLength(1)
  })

  it('hands a device that connects everything still waiting', () => {
    const { server, parked } = setup()
    const id = park(parked)
    server.onReady('d2', 'phone')
    expect(server.sent).toContainEqual({
      deviceId: 'd2',
      frame: expect.objectContaining({ type: 'prompt', prompt: expect.objectContaining({ id }) })
    })
  })

  it('tells every device until when the Mac stays awake, and lets it set or cancel that', () => {
    const { hub, server, awake } = setup()
    server.onReady('d2', 'phone')
    expect(server.sent).toContainEqual({ deviceId: 'd2', frame: { type: 'awake', awake: awake() } })

    server.onFrame('d2', { type: 'setAwake', until: 1_000 } as never)
    expect(awake().until).toBe(1_000)
    const schedule = NO_AWAKE_SCHEDULE.map((_, d) => (d === 1 ? { from: 540, to: 1080 } : null))
    server.onFrame('d2', { type: 'setAwakeSchedule', schedule } as never)
    expect(awake().schedule).toEqual(schedule)

    hub.awakeChanged()
    expect(server.broadcasts.at(-1)).toEqual({ type: 'awake', awake: awake() })
  })

  it('tells every device that signs in which assistants are here', () => {
    const { server } = setup()
    server.onReady('d2', 'phone')
    expect(server.sent).toContainEqual({
      deviceId: 'd2',
      frame: { type: 'assistants', assistants: [] }
    })
  })

  it('passes on where Claudia listens, once per change, until her socket goes', () => {
    const { hub, server } = setup()
    const seen: unknown[] = []
    hub.onAssistants = (a) => seen.push(a)
    const claudia = { app: 'claudia', port: 7438, version: '0.1.0', channel: 'dev' as const }
    server.onFrame('claudia', { type: 'assistant', assistant: claudia } as never)
    server.onFrame('claudia', { type: 'assistant', assistant: claudia } as never)
    expect(server.broadcasts).toEqual([{ type: 'assistants', assistants: [claudia] }])
    expect(hub.assistantList()).toEqual([claudia])

    server.onGone('phone')
    expect(server.broadcasts).toHaveLength(1)
    server.onGone('claudia')
    expect(server.broadcasts.at(-1)).toEqual({ type: 'assistants', assistants: [] })
    expect(seen).toEqual([[claudia], []])
  })

  it('tells only assistants where you are: when one signs in, and on every change', () => {
    const { hub, server } = setup()
    hub.setPresence({ tabId: 't1', typing: false })
    expect(server.sent).toEqual([])
    const claudia = { app: 'claudia', port: 7438, version: '0.1.0', channel: 'dev' as const }
    server.onFrame('claudia', { type: 'assistant', assistant: claudia } as never)
    server.onFrame('claudia', { type: 'assistant', assistant: { ...claudia, port: 1 } } as never)
    hub.setPresence({ tabId: 't1', typing: true })
    expect(server.sent.filter((s) => s.frame.type === 'presence')).toEqual([
      { deviceId: 'claudia', frame: { type: 'presence', tabId: 't1', typing: false } },
      { deviceId: 'claudia', frame: { type: 'presence', tabId: 't1', typing: true } }
    ])
    expect(server.broadcasts.some((f) => f.type === 'presence')).toBe(false)
  })

  it('tells only assistants to keep quiet, and how many heard it', () => {
    const { hub, server } = setup()
    expect(hub.quiet(true)).toBe(0)
    const claudia = { app: 'claudia', port: 7438, version: '0.1.0', channel: 'dev' as const }
    server.onFrame('claudia', { type: 'assistant', assistant: claudia } as never)
    expect(hub.quiet(false)).toBe(1)
    expect(server.sent.filter((s) => s.frame.type === 'quiet')).toEqual([
      { deviceId: 'claudia', frame: { type: 'quiet', quiet: false } }
    ])
  })

  it('answers a session list request', () => {
    const { server } = setup()
    server.onFrame('d1', { type: 'sessions' } as never)
    expect(server.sent[0].frame).toMatchObject({
      type: 'sessions',
      sessions: [{ tabId: 't1', folder: 'thing', title: 'feat/claudia' }]
    })
  })

  it('asks the connected devices to look into something', () => {
    const { hub, server } = setup()
    expect(hub.ask('waiting', 't1')).toBe(1)
    expect(server.broadcasts).toContainEqual({ type: 'ask', ask: 'waiting', tabId: 't1' })
  })

  it('sends what on the board needs the user with a board ask', async () => {
    const { hub, server } = setup()
    const item = {
      id: 'MTX-1',
      title: 'MTX-1 x',
      reasons: ['ready to merge'],
      url: 'u',
      tabId: null
    }
    hub.boardDigest = async () => [item]
    expect(hub.ask('board', 't1')).toBe(1)
    await new Promise((r) => setTimeout(r, 0))
    expect(server.broadcasts).toContainEqual({
      type: 'ask',
      ask: 'board',
      tabId: 't1',
      board: [item]
    })
  })

  it("pushes a device's notice to the other phones, unread, and not back to the sender", () => {
    const { server, pushed } = setup()
    const notify = {
      type: 'notify',
      topic: 'claudia',
      id: 'n1',
      title: 'Claudia',
      body: 'ai-face may be stuck'
    }
    server.onFrame('claudia', notify as never)
    expect(pushed).toEqual([
      {
        kind: 'device',
        title: 'Claudia',
        body: 'ai-face may be stuck',
        data: { kind: 'device', topic: 'claudia', id: 'n1' }
      }
    ])
    // d1 is the only phone with a token, so its own notice has nowhere to go
    server.onFrame('d1', { ...notify, id: 'n2' } as never)
    expect(pushed).toHaveLength(1)
  })

  it('brings a tab to the front on request, and says so for one that is gone', () => {
    const { server, focusTab } = setup()
    server.onFrame('d1', { type: 'focus', tabId: 't1' } as never)
    expect(focusTab).toHaveBeenCalledWith('t1')
    server.onFrame('d1', { type: 'focus', tabId: 'nope' } as never)
    expect(focusTab).toHaveBeenCalledTimes(1)
    expect(server.sent[0].frame).toMatchObject({ type: 'error', code: 'no-such-session' })
  })

  it('closes a tab on request, and says so for one that is gone', () => {
    const { server, closeTab } = setup()
    server.onFrame('d1', { type: 'close', tabId: 't1' } as never)
    expect(closeTab).toHaveBeenCalledWith('t1')
    server.onFrame('d1', { type: 'close', tabId: 'nope' } as never)
    expect(closeTab).toHaveBeenCalledTimes(1)
    expect(server.sent[0].frame).toMatchObject({ type: 'error', code: 'no-such-session' })
  })

  it('answers board and projects requests, and starts sessions only where it may', async () => {
    const { hub, server } = setup()
    const open = vi.fn(async (req: { folder?: string }) =>
      req.folder === '/src/app'
        ? { ok: true as const, folder: req.folder }
        : { ok: false as const, error: 'not a known project folder' }
    )
    hub.assistant = {
      board: async () => [],
      projects: async () => [{ folder: '/src/app', repo: 'ws/app', worktree: false }],
      open
    }
    server.onFrame('d1', { type: 'projects' } as never)
    server.onFrame('d1', { type: 'openSession', requestId: 'r1', folder: '/src/app' } as never)
    server.onFrame('d1', { type: 'openSession', folder: '/etc' } as never)
    server.onFrame('d1', { type: 'openSession', folder: '/src/app', itemId: 'MTX-1' } as never)
    await new Promise((r) => setTimeout(r, 0))
    const frames = server.sent.map((s) => s.frame)
    expect(frames).toContainEqual({
      type: 'projects',
      projects: [{ folder: '/src/app', repo: 'ws/app', worktree: false }]
    })
    expect(frames).toContainEqual({ type: 'sessionOpened', requestId: 'r1', folder: '/src/app' })
    expect(frames).toContainEqual({
      type: 'error',
      code: 'not-started',
      message: 'not a known project folder'
    })
    expect(frames).toContainEqual({
      type: 'error',
      code: 'not-started',
      message: 'give one of a folder, a board item, a session or a tab to reuse'
    })
    expect(open).toHaveBeenCalledTimes(2)
  })

  it('starts a repeated request once, and answers each with a reason when it fails', async () => {
    const { hub, server } = setup()
    let fail: (r: { ok: false; error: string }) => void = () => {}
    const open = vi.fn(() => new Promise<{ ok: false; error: string }>((r) => (fail = r)))
    hub.assistant = { board: async () => [], projects: async () => [], open }
    const req = { type: 'openSession', folder: '/src/tms', prompt: 'Look around' }
    server.onFrame('d1', { ...req, requestId: 'r1' } as never)
    server.onFrame('d1', { ...req, requestId: 'r2' } as never)
    expect(open).toHaveBeenCalledTimes(1)
    fail({ ok: false, error: 'it has uncommitted changes; no worktree: git-lfs was not found' })
    await new Promise((r) => setTimeout(r, 0))
    const refusal = {
      type: 'error',
      code: 'not-started',
      message: 'it has uncommitted changes; no worktree: git-lfs was not found'
    }
    expect(server.sent.map((s) => s.frame)).toEqual([refusal, refusal])

    open.mockImplementation(async () => ({ ok: false, error: '' }))
    server.onFrame('d1', req as never)
    await new Promise((r) => setTimeout(r, 0))
    expect(open).toHaveBeenCalledTimes(2)
    expect(server.sent.at(-1)?.frame).toMatchObject({ message: 'claude-term gave no reason' })
  })

  it('finds sessions for a device, and opens one by its id', async () => {
    const { hub, server } = setup()
    const open = vi.fn(async () => ({ ok: true as const, folder: '/src/app' }))
    hub.assistant = { board: async () => [], projects: async () => [], open }
    server.onFrame('d1', { type: 'findSessions', requestId: 'q1', query: 'login' } as never)
    server.onFrame('d1', { type: 'findSessions', query: 'nothing' } as never)
    server.onFrame('d1', { type: 'openSession', sessionId: 's9' } as never)
    await new Promise((r) => setTimeout(r, 0))
    const frames = server.sent.map((s) => s.frame)
    expect(frames[0]).toMatchObject({
      type: 'foundSessions',
      requestId: 'q1',
      sessions: [{ sessionId: 's9', name: 'Login token storage', tabId: null }]
    })
    expect(frames[1]).toMatchObject({ type: 'foundSessions', sessions: [] })
    expect(open).toHaveBeenCalledWith(expect.objectContaining({ sessionId: 's9' }))
    expect(frames).toContainEqual({ type: 'sessionOpened', folder: '/src/app' })
  })

  it('lists a prompt against the session that is blocked on it', () => {
    const { hub, parked } = setup()
    const id = park(parked)
    expect(hub.sessionList()[0].pendingPromptIds).toEqual([id])
  })

  it('applies a decision from a device', () => {
    const { server, parked } = setup()
    const id = park(parked)
    server.onFrame('d1', { type: 'decide', promptId: id, decision: { kind: 'allow' } } as never)
    expect(parked.pending()).toHaveLength(0)
    expect(server.sent).toHaveLength(0)
  })

  it('says so when a prompt has already gone — the usual race with the terminal', () => {
    const { server } = setup()
    server.onFrame('d1', {
      type: 'decide',
      promptId: 'stale',
      decision: { kind: 'allow' }
    } as never)
    expect(server.sent[0].frame).toMatchObject({ type: 'error', code: 'no-such-prompt' })
  })

  it('distinguishes an answer this prompt cannot carry', () => {
    const { server, parked } = setup()
    const id = park(parked) // a PermissionRequest cannot deliver text
    server.onFrame('d1', {
      type: 'decide',
      promptId: id,
      decision: { kind: 'respond', text: 'Spaces' }
    } as never)
    expect(server.sent[0].frame).toMatchObject({ type: 'error', code: 'undeliverable' })
    // and it is still held, so it can still be answered properly
    expect(parked.pending()).toHaveLength(1)
  })

  it('delivers text to a question, which can carry it', () => {
    const { server, parked } = setup()
    const id = park(parked, 't1', 'AskUserQuestion')
    server.onFrame('d1', {
      type: 'decide',
      promptId: id,
      decision: { kind: 'respond', text: 'Spaces' }
    } as never)
    expect(server.sent).toHaveLength(0)
    expect(parked.pending()).toHaveLength(0)
  })

  it('submits a prompt through the injection path the app itself uses', () => {
    const { server, injectPrompt } = setup()
    server.onFrame('d1', { type: 'submit', tabId: 't1', text: 'do the thing' } as never)
    expect(injectPrompt).toHaveBeenCalledWith('t1', 'do the thing', 0)
  })

  it('puts the pictures sent with a prompt under it, as files Claude Code can read', () => {
    const { server, injectPrompt } = setup()
    const data = Buffer.from('a screenshot').toString('base64')
    const images = [{ type: 'image/jpeg', data }]
    server.onFrame('d1', { type: 'submit', tabId: 't1', text: 'look', images } as never)
    const [, text, count] = injectPrompt.mock.calls[0] as unknown as [string, string, number]
    const [said, path] = text.split('\n')
    expect(said).toBe('look')
    expect(readFileSync(path, 'utf8')).toBe('a screenshot')
    expect(count).toBe(1)
    rmSync(path)
  })

  it('refuses to submit into a tab with no live session', () => {
    const { server, injectPrompt } = setup([tabStatus({ claudeActive: false })])
    server.onFrame('d1', { type: 'submit', tabId: 't1', text: 'hi' } as never)
    expect(injectPrompt).not.toHaveBeenCalled()
    expect(server.sent[0].frame).toMatchObject({ type: 'error', code: 'no-such-session' })
  })

  it('refuses to submit into a tab that does not exist', () => {
    const { server, injectPrompt } = setup()
    server.onFrame('d1', { type: 'submit', tabId: 'nope', text: 'hi' } as never)
    expect(injectPrompt).not.toHaveBeenCalled()
    expect(server.sent[0].frame).toMatchObject({ type: 'error', code: 'no-such-session' })
  })

  it('says so when the tab turns out to have no terminal', () => {
    const { server, injectPrompt } = setup()
    injectPrompt.mockReturnValue(false)
    server.onFrame('d1', { type: 'submit', tabId: 't1', text: 'hi' } as never)
    expect(server.sent[0].frame).toMatchObject({ type: 'error', code: 'no-such-session' })
  })

  it('hands a subscriber the conversation so far', () => {
    const { server } = setup()
    server.onFrame('d1', { type: 'subscribe', tabId: 't1' } as never)
    expect(server.sent[0].frame).toMatchObject({
      type: 'conversation',
      tabId: 't1',
      turns: [{ role: 'claude', text: 'hello there' }],
      before: 0
    })
  })

  it('refuses to follow a tab that does not exist', () => {
    const { server, feed } = setup()
    server.onFrame('d1', { type: 'subscribe', tabId: 'nope' } as never)
    expect(server.sent[0].frame).toMatchObject({ type: 'error', code: 'no-such-session' })
    expect(feed.active()).toBe(0)
  })

  it('says so when a followed session has written nothing yet', () => {
    const server = fakeServer()
    const statuses = [tabStatus()]
    const hub = new CompanionHub({
      server,
      parked: new ParkedPrompts(),
      feed: new ConversationFeed({ turnsFor: () => null, sessionOf: () => 's1' }),
      snapshots: () => statuses,
      snapshot: () => statuses[0],
      queue: new PromptQueue({ deliver: () => true, ready: () => true }),
      notifier: new Notifier({ hostFocused: () => false }),
      push: new PushSender({
        fetch: (async () => new Response('{}')) as never,
        onTokenRejected: () => {}
      }),
      pairedCount: () => server.paired,
      pushTargets: () => [],
      screen: async () => SCREEN_ROWS
    })
    hub.start()
    server.onFrame('d1', { type: 'subscribe', tabId: 't1' } as never)
    expect(server.sent[0].frame).toMatchObject({ type: 'error', code: 'no-transcript' })
    hub.stop()
  })

  it('stops following on unsubscribe', () => {
    const { server, feed } = setup()
    server.onFrame('d1', { type: 'subscribe', tabId: 't1' } as never)
    expect(feed.active()).toBe(1)
    server.onFrame('d1', { type: 'unsubscribe' } as never)
    expect(feed.active()).toBe(0)
  })

  it('stops following a device whose socket went away', () => {
    const { server, feed } = setup()
    server.onFrame('d1', { type: 'subscribe', tabId: 't1' } as never)
    server.onGone('d1')
    expect(feed.active()).toBe(0)
  })

  it('sends appended turns as a delta, not the whole conversation again', () => {
    const turns = [{ role: 'claude' as const, time: null, text: 'first' }]
    const server = fakeServer()
    const statuses = [tabStatus()]
    const hub = new CompanionHub({
      server,
      parked: new ParkedPrompts(),
      feed: new ConversationFeed({ turnsFor: () => turns, sessionOf: () => 's1' }),
      snapshots: () => statuses,
      snapshot: () => statuses[0],
      queue: new PromptQueue({ deliver: () => true, ready: () => true }),
      notifier: new Notifier({ hostFocused: () => false }),
      push: new PushSender({
        fetch: (async () => new Response('{}')) as never,
        onTokenRejected: () => {}
      }),
      pairedCount: () => server.paired,
      pushTargets: () => [],
      screen: async () => SCREEN_ROWS
    })
    hub.start()
    server.onFrame('d1', { type: 'subscribe', tabId: 't1' } as never)
    turns.push({ role: 'claude', time: null, text: 'second' })
    hub.pushDeltas()
    expect(server.sent[1].frame).toMatchObject({
      type: 'conversationDelta',
      turns: [{ text: 'second' }]
    })
    hub.stop()
  })

  it('hands over a screen snapshot on request', async () => {
    const { server, screen } = setup()
    server.onFrame('d1', { type: 'screen', tabId: 't1' } as never)
    await Promise.resolve()
    expect(screen).toHaveBeenCalledWith('t1')
    expect(server.sent[0].frame).toMatchObject({
      type: 'screen',
      tabId: 't1',
      rows: ['> ready', '  waiting for input']
    })
  })

  it('says so when the app cannot produce a screen', async () => {
    const { server, screen } = setup()
    screen.mockResolvedValueOnce(null)
    server.onFrame('d1', { type: 'screen', tabId: 't1' } as never)
    await Promise.resolve()
    expect(server.sent[0].frame).toMatchObject({ type: 'error', code: 'no-screen' })
  })

  it('refuses a screen for a tab that does not exist', async () => {
    const { server, screen } = setup()
    server.onFrame('d1', { type: 'screen', tabId: 'nope' } as never)
    await Promise.resolve()
    expect(screen).not.toHaveBeenCalled()
    expect(server.sent[0].frame).toMatchObject({ type: 'error', code: 'no-such-session' })
  })

  it('writes the suggested rule when asked to remember, then approves', () => {
    const { server, parked, addRule } = setup()
    const id = park(parked) // Bash(ls) → suggests a rule
    server.onFrame('d1', {
      type: 'decide',
      promptId: id,
      decision: { kind: 'allow', remember: true }
    } as never)
    expect(addRule).toHaveBeenCalledWith('/Users/rob/Dev/thing', 'Bash(ls)')
    expect(server.sent[0].frame).toMatchObject({ type: 'ruleAdded', rule: 'Bash(ls)', added: true })
    expect(parked.pending()).toHaveLength(0)
  })

  it('approves without a rule when there is none worth offering', () => {
    const { server, parked, addRule } = setup()
    // only Bash gets a rule, so a Read approval has none to write
    const id = park(parked, 't1', 'Read')
    server.onFrame('d1', {
      type: 'decide',
      promptId: id,
      decision: { kind: 'allow', remember: true }
    } as never)
    expect(addRule).not.toHaveBeenCalled()
    expect(server.sent).toHaveLength(0)
  })

  it('still approves when the rule could not be written', () => {
    const { server, parked, addRule } = setup()
    addRule.mockReturnValueOnce(false)
    const id = park(parked)
    server.onFrame('d1', {
      type: 'decide',
      promptId: id,
      decision: { kind: 'allow', remember: true }
    } as never)
    expect(server.sent[0].frame).toMatchObject({ type: 'ruleAdded', added: false })
    expect(parked.pending()).toHaveLength(0)
  })

  it('holds a submitted prompt while a dialog owns the keyboard', () => {
    const { server, injectPrompt } = setup([tabStatus({ activity: 'needs-attention' })])
    server.onFrame('d1', { type: 'submit', tabId: 't1', text: 'later please' } as never)
    expect(injectPrompt).not.toHaveBeenCalled()
    expect(server.broadcasts[0]).toEqual({ type: 'submitQueued', tabId: 't1', position: 1 })
  })

  it('delivers what was held once the dialog is gone', () => {
    const statuses = [tabStatus({ activity: 'needs-attention' })]
    const server = fakeServer()
    const injectPrompt = vi.fn(() => true)
    const queue = new PromptQueue({
      deliver: injectPrompt,
      ready: (tabId) => statuses.find((s) => s.tabId === tabId)?.activity !== 'needs-attention'
    })
    const hub = new CompanionHub({
      server,
      parked: new ParkedPrompts(),
      feed: new ConversationFeed({ turnsFor: () => null, sessionOf: () => null }),
      queue,
      notifier: new Notifier({ hostFocused: () => false }),
      push: new PushSender({
        fetch: (async () => new Response('{}')) as never,
        onTokenRejected: () => {}
      }),
      pairedCount: () => server.paired,
      pushTargets: () => [],
      snapshots: () => statuses,
      snapshot: (tabId) => statuses.find((s) => s.tabId === tabId) ?? null,
      screen: async () => null
    })
    hub.start()
    server.onFrame('d1', { type: 'submit', tabId: 't1', text: 'later please' } as never)
    expect(injectPrompt).not.toHaveBeenCalled()

    statuses[0] = tabStatus({ activity: 'idle' })
    hub.publishStatus(statuses[0])
    expect(injectPrompt).toHaveBeenCalledWith('t1', 'later please', 0)
    expect(server.broadcasts.some((f) => f.type === 'submitDelivered')).toBe(true)
    hub.stop()
  })

  it('notifies a phone that is not already watching that tab', () => {
    const { hub, pushed } = setup()
    hub.publishStatus(tabStatus({ activity: 'busy' }))
    hub.publishStatus(tabStatus({ activity: 'needs-attention' }))
    expect(pushed).toHaveLength(1)
    expect(pushed[0]).toMatchObject({ kind: 'needs-attention', body: 'thing' })
  })

  it('says nothing to a phone with the session already on screen', () => {
    const { hub, server, pushed } = setup()
    server.attentive = ['d1']
    hub.publishStatus(tabStatus({ activity: 'busy' }))
    hub.publishStatus(tabStatus({ activity: 'needs-attention' }))
    expect(pushed).toHaveLength(0)
  })

  it('does not push to a device that never gave a token', () => {
    const { hub, pushed, setPushToken } = setup()
    setPushToken(null)
    hub.publishStatus(tabStatus({ activity: 'busy' }))
    hub.publishStatus(tabStatus({ activity: 'needs-attention' }))
    expect(pushed).toHaveLength(0)
  })

  it('pushes a single session on a status change', () => {
    const { hub, server } = setup()
    hub.publishStatus(tabStatus({ activity: 'idle' }))
    expect(server.broadcasts[0]).toMatchObject({
      type: 'session',
      session: { tabId: 't1', activity: 'idle' }
    })
  })
})

/**
 * The regression, against the REAL server and device registry — a fake server
 * cannot catch it, because the bug was the hub asking the wrong component.
 *
 * Push targets used to be read off the live sockets, so the only device ever
 * notified was one with the app open but looking at another tab. A phone whose
 * app is shut holds no socket — and that is the entire reason a push exists.
 */
describe('who a push is aimed at', () => {
  const withRealServer = (): {
    hub: CompanionHub
    pushed: PushNotice[]
    devices: DeviceRegistry
  } => {
    const dir = mkdtempSync(join(tmpdir(), 'ct-push-'))
    const devices = new DeviceRegistry(() => join(dir, 'devices.json'))
    const server = new CompanionServer({
      devices,
      pairing: new Pairing(),
      hostName: 'test-host',
      sessions: () => []
    })
    const statuses = [tabStatus()]
    const pushed: PushNotice[] = []
    const hub = new CompanionHub({
      server,
      parked: new ParkedPrompts(),
      feed: new ConversationFeed({ turnsFor: () => [], sessionOf: () => null }),
      snapshots: () => statuses,
      snapshot: () => statuses[0],
      queue: new PromptQueue({ deliver: () => true, ready: () => true }),
      notifier: new Notifier({ hostFocused: () => false }),
      push: {
        send: async (_t: unknown, notice: PushNotice) => {
          pushed.push(notice)
          return 1
        }
      } as unknown as PushSender,
      pairedCount: () => devices.list().length,
      pushTargets: () =>
        devices
          .list()
          .filter((d) => d.pushToken)
          .map((d) => ({ deviceId: d.deviceId, token: d.pushToken as string })),
      screen: async () => SCREEN_ROWS
    })
    hub.start()
    return { hub, pushed, devices }
  }

  it('reaches a paired phone that holds no socket at all', () => {
    const { hub, pushed, devices } = withRealServer()
    devices.add({
      deviceId: 'sleeping-phone',
      name: 'iPhone',
      publicKey: 'k',
      pushToken: 'ExponentPushToken[offline]'
    })
    // no connection is ever made — the app is shut, which is the whole point
    hub.publishStatus(tabStatus({ activity: 'busy' }))
    hub.publishStatus(tabStatus({ activity: 'needs-attention' }))
    expect(pushed).toHaveLength(1)
    expect(pushed[0]).toMatchObject({ kind: 'needs-attention' })
    hub.stop()
  })

  it('still says nothing to a device that never gave a token', () => {
    const { hub, pushed, devices } = withRealServer()
    devices.add({ deviceId: 'no-notifications', name: 'iPad', publicKey: 'k' })
    hub.publishStatus(tabStatus({ activity: 'busy' }))
    hub.publishStatus(tabStatus({ activity: 'needs-attention' }))
    expect(pushed).toHaveLength(0)
    hub.stop()
  })
})
