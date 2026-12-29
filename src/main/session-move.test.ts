import { describe, expect, it } from 'vitest'
import { moveToBackground, type MoveDeps, type MoveState } from './session-move'

const JOB = '26b72922'
const SESSION = '26b72922-1880-4e77-86b9-427aba0556e0'
const free: MoveState = { blocker: null, permission: false, tools: [], agentTools: [] }

/** A fake Claude Code on a fake clock; `onWrite` plays its side. */
function fake(
  state: (now: number) => MoveState,
  onWrite: (data: string, say: (text: string) => void, now: number) => void
): { deps: MoveDeps; written: string[] } {
  let now = 1_000
  let sink: (data: string) => void = () => {}
  const written: string[] = []
  return {
    written,
    deps: {
      state: () => state(now),
      write: (_t, data) => {
        written.push(data)
        onWrite(data, (text) => sink(text), now)
      },
      watch: (_t, onData) => {
        sink = onData
        return () => (sink = () => {})
      },
      jobSession: async (_t, id) => (id === JOB ? SESSION : null),
      now: () => now,
      sleep: async (ms) => void (now += ms)
    }
  }
}

const PASTE = '\x1b[200~/bg\x1b[201~'
const DONE = `\x1b[2mbackgrounded\x1b[1C· ${JOB}\x1b[0m\r\n`

describe('moveToBackground', () => {
  it('sends /bg and reads the new session from the output', async () => {
    const f = fake(
      () => free,
      (d, say) => d === '\r' && say(DONE)
    )
    expect(await moveToBackground('t', f.deps)).toEqual({
      ok: true,
      jobId: JOB,
      sessionId: SESSION
    })
    expect(f.written).toEqual([PASTE, '\r'])
  })

  it('confirms that monitors stop', async () => {
    let enters = 0
    const f = fake(
      () => free,
      (d, say) => {
        if (d !== '\r') return
        say(
          ++enters === 1
            ? 'Background\x1b[1Cthis\x1b[1Csession?\r\n1 monitor will be stopped'
            : DONE
        )
      }
    )
    expect((await moveToBackground('t', f.deps)).ok).toBe(true)
    expect(f.written).toEqual([PASTE, '\r', '\r'])
  })

  it('puts a running command in the background first, so it is not run twice', async () => {
    let running = true
    const f = fake(
      () => ({ ...free, tools: running ? ['Bash'] : [] }),
      (d, say) => {
        if (d === '\x02') running = false
        if (d === '\r') say(DONE)
      }
    )
    expect((await moveToBackground('t', f.deps)).ok).toBe(true)
    expect(f.written).toEqual(['\x02', PASTE, '\r'])
  })

  it('waits for any other tool call to end', async () => {
    const f = fake(
      (now) => ({ ...free, tools: now < 6_000 ? ['mcp__jira__search'] : [] }),
      (d, say, now) => {
        expect(now).toBeGreaterThanOrEqual(6_000)
        if (d === '\r') say(DONE)
      }
    )
    expect((await moveToBackground('t', f.deps)).ok).toBe(true)
  })

  it('waits for its subagents, but not forever', async () => {
    let at = 0
    const f = fake(
      () => ({ ...free, agentTools: ['Bash'] }),
      (d, say, now) => {
        at ||= now
        if (d === '\r') say(DONE)
      }
    )
    expect((await moveToBackground('t', f.deps)).ok).toBe(true)
    expect(at).toBeGreaterThan(20_000)
    expect(f.written).toEqual([PASTE, '\r'])
  })

  it('gives up on a call that does not end, without typing', async () => {
    const f = fake(
      () => ({ ...free, tools: ['WebFetch'] }),
      () => {}
    )
    expect(await moveToBackground('t', f.deps)).toEqual({
      ok: false,
      reason: 'it is in the middle of a WebFetch call'
    })
    expect(f.written).toEqual([])
  })

  it('never types into an open question', async () => {
    const f = fake(
      () => ({ ...free, blocker: 'it waits for your answer' }),
      () => {}
    )
    expect(await moveToBackground('t', f.deps)).toEqual({
      ok: false,
      reason: 'it waits for your answer'
    })
    expect(f.written).toEqual([])
  })

  it('moves a session with a permission prompt open, call in flight and all', async () => {
    const f = fake(
      () => ({ ...free, permission: true, tools: ['Bash'] }),
      (d, say) => d === '\r' && say(DONE)
    )
    expect((await moveToBackground('t', f.deps)).ok).toBe(true)
    expect(f.written).toEqual([PASTE, '\r'])
  })

  it('stays and tries again when a call started behind the confirmation', async () => {
    let tools: string[] = []
    let asked = false
    const f = fake(
      () => ({ ...free, tools }),
      (d, say) => {
        if (d === '\x1b') tools = []
        else if (d === '\r' && !asked) {
          asked = true
          tools = ['Read']
          say('Background this session?')
        } else if (d === '\r') say(DONE)
      }
    )
    expect((await moveToBackground('t', f.deps)).ok).toBe(true)
    expect(f.written).toEqual([PASTE, '\r', '\x1b', PASTE, '\r'])
  })

  it('is not fooled by a conversation that mentions another job', async () => {
    const f = fake(
      () => free,
      (d, say) => d === '\r' && say('backgrounded · deadbeef')
    )
    expect(await moveToBackground('t', f.deps)).toEqual({
      ok: false,
      reason: 'Claude Code did not move it'
    })
  })
})
