import { randomBytes, timingSafeEqual } from 'crypto'
import { createServer, type Server, type ServerResponse } from 'http'
import type { AddressInfo } from 'net'
import { isChange, operation, refusal } from '../../resources/mcp-relay/hooks/allowed'
import type { RelayCall, RelayState, RelayStatus, RelayView } from '../shared/relay'

const CALL_TIMEOUT_MS = 30_000
/** answered empty after this, so the mod's own request never times out */
const POLL_MS = 25_000
const START_TIMEOUT_MS = 45_000
/** a failed start isn't tried again sooner, unless asked for */
const RETRY_MS = 5 * 60_000
const KEEP_CALLS = 100
const KEEP_ANSWER_CHARS = 4_000

export interface RelayRequest {
  service: string
  tool: string
  args: Record<string, unknown>
  who: string
  detail: string
  /** the answer in a few words, for the log */
  sum?: (data: unknown) => string
}

type Loggable = Pick<RelayCall, 'who' | 'service' | 'what' | 'detail' | 'change' | 'via'>

export interface RelayProcess {
  /** ends the session; it may already be gone */
  stop(): void
}

export interface RelayDeps {
  /** start the hidden session; `onExit` once, with why when it is known */
  launch(url: string, onExit: (why: string | null) => void): Promise<RelayProcess>
  onChange(view: RelayView): void
  timings?: { call?: number; poll?: number; start?: number }
}

/** `unsent`: nothing ran. `unknown`: it was handed out, but no answer came. `failed`: it was answered. */
export type RelayOutcome = 'unsent' | 'unknown' | 'failed'

export class RelayError extends Error {
  constructor(
    message: string,
    readonly outcome: RelayOutcome
  ) {
    super(message)
  }
}

interface Pending {
  job: { id: string; service: string; tool: string; args: Record<string, unknown> }
  sent: boolean
  settle: (answer: Answer) => void
}

interface Answer {
  isError?: boolean
  error?: string
  /** there was no answer: the call may still have run */
  lost?: boolean
  data?: unknown
  content?: { type?: string; text?: string }[]
}

/** A tool's answer as data: its structured result, else the JSON in its last text block. */
export function answerData(a: Answer): unknown {
  if (a.data !== null && a.data !== undefined) return a.data
  const text = a.content?.filter((b) => b.type === 'text').at(-1)?.text ?? ''
  try {
    return JSON.parse(text)
  } catch {
    return text
  }
}

/** Why a tool said no, in the service's own words; not `certain` when its server broke down. */
export function refusalOf(data: unknown): { why: string; certain: boolean } {
  if (typeof data === 'string') return { why: data, certain: true }
  const { message, statusCode = 0 } = (data ?? {}) as { message?: unknown; statusCode?: number }
  const certain = statusCode < 500
  if (typeof message !== 'string') return { why: JSON.stringify(data), certain }
  try {
    const { errorMessages = [], errors = {} } = JSON.parse(message) as {
      errorMessages?: string[]
      errors?: Record<string, string>
    }
    return { why: [...errorMessages, ...Object.values(errors)].join(' ') || message, certain }
  } catch {
    return { why: message, certain }
  }
}

/**
 * Runs Jira calls on Claude Code's own MCP connections, so claude-term needs no
 * token of its own. A hidden `claude` session holds the connections; the
 * mcp-relay mod inside it polls here for work and posts the answers back. The
 * model is never asked anything.
 */
export class McpRelay {
  private state: RelayState = 'idle'
  private message: string | null = null
  private process: RelayProcess | null = null
  /** tells a session's late exit or answers from those of the one after it */
  private run = 0
  private server: Server | null = null
  private readonly secret = randomBytes(24).toString('hex')
  private pending = new Map<string, Pending>()
  private poll: { res: ServerResponse; timer: NodeJS.Timeout } | null = null
  private startTimer: NodeJS.Timeout | null = null
  private failedAt = 0
  private calls: RelayCall[] = []
  private answers = new Map<number, string>()
  private lastId = 0

  constructor(private readonly deps: RelayDeps) {}

  status(): RelayStatus {
    return { state: this.state, message: this.message }
  }

  view(): RelayView {
    return { ...this.status(), calls: this.calls }
  }

  /** The start of a call's answer, for the Connections window. */
  answer(id: number): string | null {
    return this.answers.get(id) ?? null
  }

  setEnabled(on: boolean): void {
    if (on === (this.state !== 'off')) return
    this.end(on ? 'idle' : 'off', null, on ? 'restarted' : 'paused')
  }

  /** End the session and start a new one, also right after a failure. */
  restart(): void {
    if (this.state === 'off') return
    this.end('idle', null, 'restarted')
    void this.start()
  }

  /** The app quits. */
  stop(): void {
    this.end('off', null, 'claude-term quits')
    this.server?.close()
    this.server = null
  }

  /** Run one allowed call; rejects with a RelayError when it is refused, fails or takes too long. */
  async call(req: RelayRequest): Promise<unknown> {
    const no = refusal(req.service, req.tool, req.args)
    const entry = {
      ...req,
      what: operation(req.tool, req.args),
      change: isChange(req.tool),
      via: 'claude' as const
    }
    if (no) {
      this.settle(this.begin(entry), 'refused', no)
      throw new RelayError(no, 'unsent')
    }
    if (this.state === 'off') throw new RelayError('the Claude connection is paused', 'unsent')
    if (this.failed() && Date.now() - this.failedAt < RETRY_MS) {
      throw new RelayError(this.message ?? 'the Claude connection failed', 'unsent')
    }
    return this.record(entry, async () => {
      const id = randomBytes(8).toString('hex')
      let outcome: RelayOutcome = 'unsent'
      const answer = await new Promise<Answer>((resolve) => {
        const timer = setTimeout(
          () => this.timedOut(id),
          this.deps.timings?.call ?? CALL_TIMEOUT_MS
        )
        const pending: Pending = {
          job: { id, service: req.service, tool: req.tool, args: req.args },
          sent: false,
          settle: (a) => {
            clearTimeout(timer)
            this.pending.delete(id)
            if (pending.sent) outcome = a.lost ? 'unknown' : 'failed'
            resolve(a)
          }
        }
        this.pending.set(id, pending)
        if (this.state === 'idle' || this.failed()) void this.start()
        this.handOut()
      })
      const data = answerData(answer)
      if (answer.isError) {
        if (answer.error) throw new RelayError(answer.error, outcome)
        const { why, certain } = refusalOf(data)
        throw new RelayError(why, certain ? outcome : 'unknown')
      }
      return data
    })
  }

  /** Log a call while it runs: one of ours, or one made with our own token. */
  async record<T>(
    req: Loggable & {
      sum?: (data: unknown) => string
    },
    run: () => Promise<T>
  ): Promise<T> {
    const call = this.begin(req)
    try {
      const data = await run()
      const text = typeof data === 'string' ? data : JSON.stringify(data, null, 2)
      if (text) this.answers.set(call.id, text.slice(0, KEEP_ANSWER_CHARS))
      this.settle(call, 'ok', req.sum?.(data) ?? null)
      return data
    } catch (e) {
      this.settle(call, 'failed', e instanceof Error ? e.message : String(e))
      throw e
    }
  }

  private begin(req: Loggable): Readonly<RelayCall> {
    const call: RelayCall = {
      id: ++this.lastId,
      at: Date.now(),
      who: req.who,
      service: req.service,
      what: req.what,
      detail: req.detail,
      change: req.change,
      via: req.via,
      state: 'running',
      ms: null,
      result: null
    }
    this.calls = [call, ...this.calls]
    for (const old of this.calls.splice(KEEP_CALLS)) this.answers.delete(old.id)
    this.changed()
    return call
  }

  private settle(call: RelayCall, state: RelayCall['state'], result: string | null): void {
    const done = { ...call, state, ms: Date.now() - call.at, result: result?.slice(0, 300) ?? null }
    this.calls = this.calls.map((c) => (c.id === call.id ? done : c))
    this.changed()
  }

  private changed(): void {
    this.deps.onChange(this.view())
  }

  private failed(): boolean {
    return this.state === 'error' || this.state === 'signin'
  }

  private async start(): Promise<void> {
    const run = ++this.run
    this.state = 'starting'
    this.message = null
    this.startTimer = setTimeout(
      () => this.end('error', 'Claude Code did not connect in time'),
      this.deps.timings?.start ?? START_TIMEOUT_MS
    )
    this.changed()
    try {
      const url = await this.listen(run)
      const process = await this.deps.launch(url, (why) => {
        if (run !== this.run) return
        this.process = null
        const worked = this.state === 'ready'
        this.end('error', why ?? 'the Claude session stopped')
        // it can connect, so the next call may try again at once
        if (worked) this.failedAt = 0
      })
      // paused or restarted while it was being launched
      if (run !== this.run) process.stop()
      else this.process = process
    } catch (e) {
      if (run === this.run) this.end('error', e instanceof Error ? e.message : String(e))
    }
  }

  /** Stop the session, answer who still waits, and rest in `state`. */
  private end(state: RelayState, message: string | null, why = message): void {
    this.run++
    if (this.startTimer) clearTimeout(this.startTimer)
    this.startTimer = null
    this.process?.stop()
    this.process = null
    this.dropPoll()
    this.state = state
    this.message = message
    if (this.failed()) this.failedAt = Date.now()
    for (const p of [...this.pending.values()]) {
      p.settle({ isError: true, lost: true, error: why ?? 'the Claude session stopped' })
    }
    this.changed()
  }

  private timedOut(id: string): void {
    const p = this.pending.get(id)
    if (!p) return
    p.settle({ isError: true, lost: true, error: 'no answer in time' })
    // connected, but its mod no longer picks up work: the next call starts a new session
    if (this.state === 'ready' && !p.sent) this.end('idle', null, 'the Claude session hangs')
  }

  private dropPoll(): void {
    if (!this.poll) return
    clearTimeout(this.poll.timer)
    reply(this.poll.res, { jobs: [] })
    this.poll = null
  }

  private handOut(): void {
    const jobs = [...this.pending.values()].filter((p) => !p.sent)
    if (!this.poll || !jobs.length) return
    for (const p of jobs) p.sent = true
    clearTimeout(this.poll.timer)
    reply(this.poll.res, { jobs: jobs.map((p) => p.job) })
    this.poll = null
  }

  /** The base URL for one session: the secret and its run number are part of the path. */
  private async listen(run: number): Promise<string> {
    if (!this.server) {
      const server = createServer((req, res) => {
        const [, secret = '', from, action] = (req.url ?? '').split('/')
        if (req.method !== 'POST' || !same(secret, this.secret)) {
          res.writeHead(403).end()
          return
        }
        const chunks: Buffer[] = []
        req.on('data', (c: Buffer) => chunks.push(c))
        req.on('end', () => {
          // a session we already ended
          if (Number(from) !== this.run) return void res.writeHead(410).end()
          let body: Record<string, unknown>
          try {
            body = JSON.parse(Buffer.concat(chunks).toString('utf8')) as Record<string, unknown>
          } catch {
            return void res.writeHead(400).end()
          }
          this.onRequest(action, body, res)
        })
      })
      await new Promise<void>((resolve, reject) => {
        server.once('error', reject)
        server.listen(0, '127.0.0.1', () => {
          server.off('error', reject)
          resolve()
        })
      })
      this.server = server
    }
    const { port } = this.server.address() as AddressInfo
    return `http://127.0.0.1:${port}/${this.secret}/${run}`
  }

  private onRequest(
    action: string | undefined,
    body: Record<string, unknown>,
    res: ServerResponse
  ): void {
    if (action === 'next') {
      this.dropPoll()
      const timer = setTimeout(() => this.dropPoll(), this.deps.timings?.poll ?? POLL_MS)
      this.poll = { res, timer }
      res.on('close', () => {
        if (this.poll?.res !== res) return
        clearTimeout(timer)
        this.poll = null
      })
      this.handOut()
      return
    }
    reply(res, {})
    if (action === 'done') {
      this.pending.get(String(body.id))?.settle(body as Answer)
    } else if (action === 'state') {
      const message = typeof body.message === 'string' ? body.message : null
      if (body.state !== 'ready') {
        this.end(body.state === 'signin' ? 'signin' : 'error', message)
        return
      }
      if (this.startTimer) clearTimeout(this.startTimer)
      this.startTimer = null
      this.state = 'ready'
      this.message = message
      this.changed()
    }
  }
}

function same(a: string, b: string): boolean {
  const [x, y] = [Buffer.from(a), Buffer.from(b)]
  return x.length === y.length && timingSafeEqual(x, y)
}

function reply(res: ServerResponse, body: object): void {
  if (res.writableEnded) return
  res.writeHead(200, { 'Content-Type': 'application/json' })
  res.end(JSON.stringify(body))
}
