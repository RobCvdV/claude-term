import type { Engine, Register } from 'claude-code'

// Transcript rows redraw constantly and say nothing about who owns the keys.
const RENDERS = new Set(['AbovePrompt', 'PromptHint', 'SessionMode', 'AskUserQuestion'])
const PROBE_MS = 400
/** Re-send an unchanged keyboard state this often, so a missed change heals. */
const HEARTBEAT_MS = 5000

let endpoint: string | null = null
let requests: { base: string; query: string } | null = null
let sessionId = ''
/** the id a /clear or /resume ended: reports re-read the id until it moves on */
let endedId: string | null = null
let loopGen = 0
const lastRender: Record<string, number> = {}
/** Background tasks whose end has been reported (their rows redraw). */
const endedTasks = new Set<string>()
/** claude-term's prompt-box commands this session serves, and which of them
 *  the mod registered (a name Claude Code has built in is only hooked) */
const appCommands = new Set<string>()
const registered = new Set<string>()

interface AppCommandSpec {
  name: string
  description: string
  hint?: string
}

/** Serve claude-term's prompt-box commands as slash commands of this session. */
async function registerAppCommands($: Engine): Promise<void> {
  const r = await call($, 'commands', {})
  const list = Array.isArray(r.commands) ? (r.commands as AppCommandSpec[]) : []
  for (const c of list) {
    appCommands.add(c.name)
    try {
      await $.command.register({
        name: c.name,
        description: `${c.description} (claude-term)`,
        ...(c.hint ? { argumentHint: c.hint } : {})
      })
      registered.add(c.name)
    } catch {
      // a built-in of the same name: its run is still hooked below
    }
  }
}

/** The session id after a /clear or /resume has moved the process on to a new one. */
async function currentId($: Engine): Promise<string> {
  if (endedId !== null) {
    const ended = endedId
    sessionId = String(await $.session.id())
    if (sessionId !== ended) {
      endedId = null
      await report($, 'session.switch', { from: ended })
    }
  }
  return sessionId
}

async function report($: Engine, kind: string, data: object = {}): Promise<void> {
  if (!endpoint) return
  await currentId($)
  const body = JSON.stringify({ kind, session_id: sessionId, ...data })
  try {
    const r = await within($, 500, $.http.fetch(endpoint, { method: 'POST', body }))
    if (r === 'timeout') return
    const { prompt } = JSON.parse(r.text) as { prompt?: unknown }
    // not awaited: it only starts once the session is idle
    if (typeof prompt === 'string') void $.prompt.submit({ text: prompt }).catch(() => {})
  } catch {
    // claude-term gone or restarting: drop the event
  }
}

/** Kept in step with EXPIRED_REASON in src/main/companion/parked-prompts.ts. */
const EXPIRED_REASON = 'claude-term: nobody answered this permission prompt in time'

interface Question {
  question: string
  options?: { label: string }[]
}
type Decision =
  | { kind: 'allow' }
  | { kind: 'deny'; reason?: string }
  | { kind: 'respond'; text: string }
  | { kind: 'release' }

/** A permission being asked again, keyed by the question that asks it. */
const reasks = new Map<
  string,
  { toolName: string; input: Record<string, unknown>; reason?: string }
>()

/** A request claude-term answers (`/mod/<action>`); `{}` when it can't be reached. */
async function call($: Engine, action: string, data: object): Promise<Record<string, unknown>> {
  if (!requests) return {}
  await currentId($)
  try {
    const r = await $.http.fetch(`${requests.base}/mod/${action}?${requests.query}`, {
      method: 'POST',
      body: JSON.stringify({ session_id: sessionId, ...data })
    })
    return JSON.parse(r.text) as Record<string, unknown>
  } catch {
    return {}
  }
}

/** Long-poll for a phone's answer; null once claude-term stops holding it for one. */
/**
 * Long-poll for a phone's answer until one comes, the user sends it back to
 * the terminal, or `stop` aborts. claude-term being out of reach for a while
 * (restarting, the Mac asleep) is waited out, and a card it dropped meanwhile
 * is parked again, so a phone never shows a card nobody is listening to.
 */
async function phoneDecision(
  $: Engine,
  first: string,
  stop: () => boolean,
  repark: () => Promise<string | null>,
  onId: (id: string) => void
): Promise<Decision | null> {
  let id = first
  let failures = 0
  while (!stop()) {
    const r = await call($, 'wait', { id })
    if (r.decision) return r.decision as Decision
    if (r.pending) {
      failures = 0
      continue
    }
    if (r.gone) {
      if (r.released || stop()) return null
      const again = await repark()
      if (!again) return null
      id = again
      onId(id)
      continue
    }
    failures++
    // a $.clock wait would count against this hook's time; a child process doesn't
    await $.process.run(['sleep', String(Math.min(30, 2 ** Math.min(failures, 5)))]).catch(() => {})
  }
  return null
}

/**
 * Spread one reply over the questions: a line that is one of a question's
 * options answers that question, other lines fill the rest in order.
 */
export function answersFor(questions: Question[], text: string): Record<string, string> {
  const lines = text
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean)
  const byOption = (line: string, open: (q: Question) => boolean): Question | undefined =>
    questions.find((q) => open(q) && q.options?.some((o) => o.label === line))
  if (questions.length < 2 || lines.length < 2) {
    const q = byOption(text.trim(), () => true) ?? questions[0]
    return q ? { [q.question]: text } : {}
  }
  const answers: Record<string, string> = {}
  const rest: string[] = []
  for (const line of lines) {
    const q = byOption(line, (x) => !(x.question in answers))
    if (q) answers[q.question] = line
    else rest.push(line)
  }
  const open = questions.filter((q) => !(q.question in answers))
  rest.forEach((line, i) => {
    // more lines than open questions: the extras stay with the last one
    const q = open[Math.min(i, open.length - 1)] ?? questions[questions.length - 1]
    answers[q.question] = q.question in answers ? `${answers[q.question]}\n${line}` : line
  })
  return answers
}

function isExpired(r: unknown): boolean {
  const { isError, text } = (r ?? {}) as { isError?: boolean; text?: unknown }
  return isError === true && typeof text === 'string' && text.includes(EXPIRED_REASON)
}

/** What a call works on — the command, the file, the URL — when it says. */
function callDetail(input: Record<string, unknown>): string | null {
  const what = ['command', 'file_path', 'path', 'url', 'pattern', 'description']
    .map((k) => input[k])
    .find((v): v is string => typeof v === 'string')
  return what ? what.slice(0, 200) : null
}

function describeCall(toolName: string, input: Record<string, unknown>): string {
  return `${toolName}: ${callDetail(input) ?? JSON.stringify(input).slice(0, 200)}`
}

/** The last spinner state reported, so a redraw of the same one sends nothing. */
let spinner = { word: '', mode: '' }

async function within<T>($: Engine, ms: number, p: Promise<T>): Promise<T | 'timeout'> {
  return Promise.race([p, $.clock.sleep(ms).then(() => 'timeout' as const)])
}

// An empty append is refused with `dialog` while a dialog holds the keys and
// `no_composer` while no prompt box is drawn: the one generic signal for both.
async function probeLoop($: Engine, gen: number): Promise<void> {
  let prev = ''
  let sentAt = 0
  while (gen === loopGen) {
    await $.clock.sleep(PROBE_MS)
    let state: string
    let text = ''
    try {
      const box = await within($, 1000, $.prompt.read())
      if (box === 'timeout') state = 'timeout'
      else if (box.text !== '') {
        state = 'typing'
        text = box.text
      } else {
        const f = await within($, 1000, $.prompt.fill({ text: '', mode: 'append' }))
        state = f === 'timeout' ? 'timeout' : (f.refusal ?? (f.isFilled ? 'prompt' : 'refused'))
      }
    } catch (err) {
      state = `error: ${String(err)}`
    }
    // a dialog answered between two probes is never seen: the heartbeat still
    // tells claude-term the prompt box is back
    const beat = state === prev && Date.now() - sentAt > HEARTBEAT_MS
    if (state !== prev || beat) {
      prev = state
      sentAt = Date.now()
      // the TUI's own draft: what a history-search pick landed there
      await report($, 'keys', { state, ...(text ? { text } : {}), ...(beat ? { beat: true } : {}) })
    }
  }
}

/** Run a claude-term command: print its answer and leave the model a note. */
async function runAppCommand(
  $: Engine,
  e: { command: string; args: string },
  next: () => Promise<{ text?: string }>
): Promise<{ text?: string; context?: readonly string[] }> {
  const r = await call($, 'command', { name: e.command, args: e.args })
  // Claude Code's own command of this name still runs
  if (!registered.has(e.command)) return next()
  if (typeof r.text !== 'string') return { text: 'claude-term did not answer' }
  return {
    ...(r.text ? { text: r.text } : {}),
    ...(typeof r.context === 'string' && r.context ? { context: [r.context] } : {})
  }
}

const NAME_TOOL = 'SetSessionName'
const NAME_TOOL_FULL = `mcp__term-bridge__${NAME_TOOL}`

/** The session names its own work; claude-term hands the name to Claude Code. */
async function registerNameTool($: Engine): Promise<void> {
  if (!requests) return
  try {
    await $.tool.register({
      name: NAME_TOOL,
      description:
        'Name this session after its work, as claude-term asks you to: 2 or 3 plain English words ' +
        '(for example "Planning race"), no ticket key, branch or folder. Every app shows this name.',
      inputSchema: {
        type: 'object',
        properties: { name: { type: 'string', description: '2 or 3 plain English words' } },
        required: ['name']
      },
      isDeferred: false
    })
  } catch {
    // an older Claude Code without tools for mods: sessions stay unnamed
  }
}

export const register: Register = (on) => {
  on('session.start', async ($, e, next) => {
    const r = await next(e)
    const [port, tab, token, job] = await Promise.all([
      $.env.get('CLAUDE_TERM_PORT'),
      $.env.get('CLAUDE_TERM_TAB_ID'),
      $.env.get('CLAUDE_TERM_TOKEN'),
      $.env.get('CLAUDE_JOB_DIR')
    ])
    if (port && tab && token) {
      const query = `tab=${tab}&token=${token}${job ? '&bg=1' : ''}`
      endpoint = `http://127.0.0.1:${port}/mod?${query}`
      requests = { base: `http://127.0.0.1:${port}`, query }
    }
    sessionId = String(await $.session.id())
    await report($, 'session.start')
    void probeLoop($, ++loopGen)
    void registerAppCommands($)
    void registerNameTool($)
    return r
  })

  // naming the session changes nothing on disk: never worth a permission prompt
  on('tool.check', { tool: NAME_TOOL_FULL }, () => ({ decision: 'allow' }) as never)

  on('tool.call', { tool: NAME_TOOL_FULL }, async ($, e) => {
    const arg = (e as unknown as { name?: unknown }).name
    const name = typeof arg === 'string' ? arg : ''
    const r = await call($, 'name', { name })
    return { result: typeof r.text === 'string' ? r.text : 'claude-term did not answer' } as never
  })

  on('session.end', async ($, e, next) => {
    // the process goes on under a new id, and no session.start follows
    if (e.reason === 'clear' || e.reason === 'resume') {
      endedId = e.sessionId
      return next(e)
    }
    loopGen++
    await report($, 'session.end')
    return next(e)
  })

  on('command.run', async ($, e, next) => {
    const started = Date.now()
    await report($, 'command.start', { command: e.command, args: e.args })
    const r = appCommands.has(e.command) ? await runAppCommand($, e, () => next(e)) : await next(e)
    await report($, 'command.end', { command: e.command, ms: Date.now() - started })
    return r
  })

  // argument completion for the app commands: `/ct-switch fea` lists branches
  on('prompt.autocomplete', async ($, e, next) => {
    const m = /^\/(\S+)\s/.exec(e.text)
    const name = m?.[1]
    if (!m || !name || !appCommands.has(name) || e.start < m[0].length) return next(e)
    const r = await call($, 'complete', { name, query: e.token })
    const mine = Array.isArray(r.suggestions) ? (r.suggestions as { text: string }[]) : []
    const theirs = await next(e)
    return { suggestions: [...theirs.suggestions, ...mine.filter((s) => s.text)] }
  })

  on('prompt.submit', async ($, e, next) => {
    await report($, 'prompt.submit')
    return next(e)
  })

  on('turn.start', async ($, e, next) => {
    spinner = { word: '', mode: '' }
    await report($, 'turn.start')
    return next(e)
  })

  on('turn.complete', async ($, e, next) => {
    await report($, 'turn.complete')
    return next(e)
  })

  on('ui.render', async ($, e, next) => {
    const c = e.component
    if (c === 'Spinner') {
      const p = e.props as { word: string; message: string | null; mode: string }
      const word = p.message ?? p.word
      if (word !== spinner.word || p.mode !== spinner.mode) {
        spinner = { word, mode: p.mode }
        // never hold a frame up for it
        void report($, 'spinner', spinner)
      }
    }
    if (c === 'UserMessage') {
      const task = (e.props as { task?: { id?: string; status?: string } }).task
      if (
        task?.id &&
        /^(completed|failed|killed)$/.test(task.status ?? '') &&
        !endedTasks.has(task.id)
      ) {
        endedTasks.add(task.id)
        void report($, 'task.end', { id: task.id, status: task.status })
      }
    }
    const now = Date.now()
    if (RENDERS.has(c) && now - (lastRender[c] ?? 0) > 1000)
      await report($, 'render', { component: c })
    lastRender[c] = now
    return next(e)
  })

  // A question is answered at the terminal or on a phone, whichever is first;
  // returning with next() pending closes the terminal's dialog.
  on('tool.call', { tool: 'AskUserQuestion' }, async ($, e, next) => {
    const questions = (e as unknown as { questions?: Question[] }).questions ?? []
    const reask = reasks.get(questions[0]?.question ?? '')
    const park = async (): Promise<string | null> => {
      const r = reask
        ? await call($, 'park', { toolName: reask.toolName, input: reask.input, reasked: true })
        : await call($, 'park', { toolName: 'AskUserQuestion', input: { questions } })
      return typeof r.id === 'string' ? r.id : null
    }
    let id = await park()
    if (!id) return next(e)

    let settled = false
    const stop = (): boolean => settled || next.signal.aborted
    const native = next(e).then((r) => ({ from: 'terminal' as const, r }))
    native.catch(() => {})
    const phone = phoneDecision($, id, stop, park, (newId) => (id = newId)).then((d) => ({
      from: 'phone' as const,
      d
    }))
    let first: Awaited<typeof native> | Awaited<typeof phone> = await Promise.race([native, phone])
    // handed back to the terminal: wait for it there
    if (first.from === 'phone' && (!first.d || first.d.kind === 'release')) first = await native
    settled = true
    if (first.from === 'terminal') {
      await call($, 'close', { id })
      return first.r
    }
    const d = first.d as Decision
    let answers: Record<string, string>
    if (reask) {
      if (d.kind === 'deny' && d.reason) reask.reason = d.reason
      answers = { [questions[0].question]: d.kind === 'allow' ? 'Allow' : 'Deny' }
    } else {
      answers = answersFor(questions, d.kind === 'respond' ? d.text : '')
    }
    return { result: { questions, answers } } as never
  })

  // A permission nobody answered before its hook ran out comes back denied with
  // EXPIRED_REASON. Ask again as a question, which has no time limit, and on
  // Allow send the call through its permission check again: claude-term answers
  // that one. ($.tool.call would skip the check, so Claude Code refuses it.)
  on('tool.call', async ($, e, next) => {
    if (e.tool === 'AskUserQuestion') return next(e)
    const input = { ...(e as unknown as Record<string, unknown>) }
    for (const reserved of ['tool', 'tool_use_id', 'agentId', 'requestMeta']) delete input[reserved]
    const toolName = e.tool
    const { tool_use_id: callId, agentId } = e as unknown as Record<string, unknown>
    await report($, 'tool.start', {
      tool: toolName,
      detail: callDetail(input),
      id: callId,
      agent: Boolean(agentId)
    })
    let r: Awaited<ReturnType<typeof next>>
    try {
      r = await next(e)
    } finally {
      await report($, 'tool.end', { id: callId })
    }
    if (!isExpired(r)) return r
    const question = `Allow ${describeCall(toolName, input)}?`
    const reask: { toolName: string; input: Record<string, unknown>; reason?: string } = {
      toolName,
      input
    }
    reasks.set(question, reask)
    let answer = 'Deny'
    try {
      answer = await $.ui.ask(question, { options: ['Allow', 'Deny'], header: 'Permission' })
    } catch {
      // dismissed
    } finally {
      reasks.delete(question)
    }
    if (answer !== 'Allow') return { deny: reask.reason ?? 'The user denied this.' }
    await call($, 'approve', { toolName, input })
    return next(e)
  })
}
