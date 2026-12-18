import { describe, expect, it } from 'vitest'
import { mkdtempSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { StatusServer } from './status-server'
import type { StatuslinePayload, TabStatus } from '../shared/types'

/** A server with a registered tab hosting a live Claude session, plus the
 *  updates it pushed. No HTTP listener: the hook/statusline entry points are
 *  driven straight through the private handlers, as the real requests do. */
function withLiveTab(): { server: StatusServer; updates: TabStatus[]; tabId: string } {
  const server = new StatusServer()
  const updates: TabStatus[] = []
  server.onUpdate = (s) => updates.push({ ...s })
  const tabId = 'tab-1'
  // homeUnclaimed off: the session's launch folder is already settled, as it is
  // for every tab past its first statusline (see "a tab's launch folder").
  server.registerTab(tabId, '/repo', [], false)
  server.markClaudeActive(tabId, 'sess-1')
  updates.length = 0
  return { server, updates, tabId }
}

/** What the renderer would persist for the tab right now. */
const persisted = (server: StatusServer, tabId: string): [boolean, string | null] => {
  const s = server.snapshot(tabId)
  return [!!s?.claudeActive, s?.sessionId ?? null]
}

/** Drive a hook the way an HTTP POST to /hook does. */
const hook = (server: StatusServer, tabId: string, name: string, extra: object = {}): void =>
  (
    server as unknown as { handleHook: (t: string, e: { hook_event_name: string }) => void }
  ).handleHook(tabId, { hook_event_name: name, ...extra })

/** Drive a statusline the way an HTTP POST to /statusline does. */
const statusline = (server: StatusServer, tabId: string, payload: StatuslinePayload): void =>
  (
    server as unknown as { handleStatusline: (t: string, p: StatuslinePayload) => void }
  ).handleStatusline(tabId, payload)

describe('StatusServer', () => {
  it('tracks a live session', () => {
    const { server, tabId } = withLiveTab()
    expect(persisted(server, tabId)).toEqual([true, 'sess-1'])
  })

  it('clears the session when it ends while running', () => {
    const { server, tabId } = withLiveTab()
    hook(server, tabId, 'SessionEnd')
    expect(persisted(server, tabId)).toEqual([false, 'sess-1'])
  })

  it('keeps the Claude UI through /clear, even when the old end arrives after the new start', () => {
    const { server, tabId } = withLiveTab()
    hook(server, tabId, 'SessionStart', { source: 'clear', session_id: 'sess-2' })
    hook(server, tabId, 'SessionEnd', { reason: 'clear', session_id: 'sess-1' })
    expect(server.snapshot(tabId)?.claudeActive).toBe(true)
    hook(server, tabId, 'SessionEnd', { reason: 'resume' })
    expect(server.snapshot(tabId)?.claudeActive).toBe(true)
    hook(server, tabId, 'SessionEnd', { reason: 'prompt_input_exit' })
    expect(server.snapshot(tabId)?.claudeActive).toBe(false)
  })

  it('moves the foreground session on after /clear, but only from the current one', () => {
    const { server, tabId } = withLiveTab()
    server.switchSession(tabId, 'bg-agent', 'sess-x')
    expect(persisted(server, tabId)).toEqual([true, 'sess-1'])
    server.switchSession(tabId, 'sess-1', 'sess-2')
    expect(persisted(server, tabId)).toEqual([true, 'sess-2'])
  })

  // The regression. Quitting kills every PTY, and each dying session reports
  // itself gone — via the PTY exit and its own SessionEnd hook. Those updates
  // used to reach the renderer before its final save, so a tab mid-conversation
  // persisted as "no session was running" and the next launch revived nothing.
  // The regression: the tab's cwd is its identity (persisted, respawned), and
  // NO payload field is safe to adopt. current_dir follows the Bash tool's
  // persistent cwd, and even project_dir moves mid-session (/cd + set_cwd
  // relocate the session and rewrite originalCwd; a resumed session chdirs
  // back to its recorded home by itself). Adopting either drifted the tab
  // into another repo and corrupted the restore.
  describe('statusline workspace', () => {
    it('ignores current_dir drift (mid-session cd into another repo)', () => {
      const { server, tabId } = withLiveTab()
      statusline(server, tabId, {
        session_id: 'sess-1',
        workspace: { current_dir: '/other-repo', project_dir: '/repo' }
      })
      expect(server.getCwd(tabId)).toBe('/repo')
      expect(server.snapshot(tabId)?.cwd).toBe('/repo')
    })

    it('ignores the top-level cwd field too (same drifting value)', () => {
      const { server, tabId } = withLiveTab()
      statusline(server, tabId, { session_id: 'sess-1', cwd: '/other-repo' })
      expect(server.getCwd(tabId)).toBe('/repo')
    })

    it('ignores a project_dir move too (/cd, or a resumed session going home)', () => {
      const { server, tabId } = withLiveTab()
      statusline(server, tabId, {
        session_id: 'sess-1',
        workspace: { current_dir: '/elsewhere', project_dir: '/elsewhere' }
      })
      expect(server.getCwd(tabId)).toBe('/repo')
      expect(server.snapshot(tabId)?.cwd).toBe('/repo')
    })

    it('still records the session id and payload', () => {
      const { server, tabId } = withLiveTab()
      statusline(server, tabId, {
        session_id: 'sess-2',
        workspace: { current_dir: '/other-repo', project_dir: '/repo' }
      })
      const s = server.snapshot(tabId)
      expect(s?.sessionId).toBe('sess-2')
      expect(s?.payload?.workspace?.current_dir).toBe('/other-repo')
    })
  })

  // A tab is a plain terminal first, and the folder its shell opens in is only
  // where that shell starts: `cd`ing anywhere and running `claude` there is the
  // ordinary way to start a session, and THAT folder is the session's root for
  // its whole life — so it is the tab's home too. It used to keep the folder the
  // tab opened in (⌘T's home dir, or the picked one), demoting the project the
  // session actually ran in to a secondary folder chip.
  describe("a tab's launch folder", () => {
    const real = (): string => mkdtempSync(join(tmpdir(), 'ct-home-'))

    /** A freshly opened tab sitting at `opened`, with a live session. */
    function withTab(opened: string): {
      server: StatusServer
      tabId: string
      homes: string[]
    } {
      const server = new StatusServer()
      const tabId = 'tab-1'
      const homes: string[] = []
      server.onHomeChanged = (_id, cwd) => homes.push(cwd)
      server.registerTab(tabId, opened)
      server.markClaudeActive(tabId, 'sess-1')
      return { server, tabId, homes }
    }

    it('adopts the project the first session actually runs in', () => {
      const home = real()
      const project = real()
      const { server, tabId, homes } = withTab(home)
      statusline(server, tabId, {
        session_id: 'sess-1',
        workspace: { current_dir: project, project_dir: project }
      })
      expect(server.getCwd(tabId)).toBe(project)
      expect(server.snapshot(tabId)?.cwd).toBe(project)
      // the PTY has to respawn there too
      expect(homes).toEqual([project])
    })

    // The point of the change: the tab was opened ON a folder, the user cd'd
    // out of it and ran claude in another repo. The session's repo wins.
    it('adopts it over the folder the tab was opened in', () => {
      const opened = real()
      const project = real()
      const { server, tabId } = withTab(opened)
      statusline(server, tabId, { session_id: 'sess-1', workspace: { project_dir: project } })
      expect(server.getCwd(tabId)).toBe(project)
    })

    it('adopts once — a later /cd does not re-home it again', () => {
      const home = real()
      const project = real()
      const elsewhere = real()
      const { server, tabId, homes } = withTab(home)
      statusline(server, tabId, { session_id: 'sess-1', workspace: { project_dir: project } })
      statusline(server, tabId, { session_id: 'sess-1', workspace: { project_dir: elsewhere } })
      expect(server.getCwd(tabId)).toBe(project)
      expect(homes).toEqual([project])
    })

    // Launching in the tab's own folder settles it just as much: the /cd after
    // it must not be mistaken for a launch dir.
    it("is settled by a launch in the tab's own folder too", () => {
      const opened = real()
      const elsewhere = real()
      const { server, tabId } = withTab(opened)
      statusline(server, tabId, { session_id: 'sess-1', workspace: { project_dir: opened } })
      statusline(server, tabId, { session_id: 'sess-1', workspace: { project_dir: elsewhere } })
      expect(server.getCwd(tabId)).toBe(opened)
    })

    it('stays put when the project_dir does not exist', () => {
      const home = real()
      const { server, tabId } = withTab(home)
      statusline(server, tabId, { session_id: 'sess-1', workspace: { project_dir: '/nope/gone' } })
      expect(server.getCwd(tabId)).toBe(home)
    })

    it('never adopts current_dir — only project_dir', () => {
      const home = real()
      const bashCwd = real()
      const { server, tabId } = withTab(home)
      statusline(server, tabId, { session_id: 'sess-1', workspace: { current_dir: bashCwd } })
      expect(server.getCwd(tabId)).toBe(home)
    })

    // Ending the session hands the tab back to the shell, which can cd anywhere
    // before the next `claude` — so the next launch dir wins again.
    it('re-homes on the next session after the first one ends', () => {
      const first = real()
      const second = real()
      const { server, tabId } = withTab(real())
      statusline(server, tabId, { session_id: 'sess-1', workspace: { project_dir: first } })
      hook(server, tabId, 'SessionEnd')
      statusline(server, tabId, { session_id: 'sess-2', workspace: { project_dir: second } })
      expect(server.getCwd(tabId)).toBe(second)
    })

    // A /clear starts a fresh session id in the SAME session's directory — no
    // shell in between, so a /cd made before it must not become the tab's home.
    it('does not re-home on a /clear mid-session', () => {
      const project = real()
      const elsewhere = real()
      const { server, tabId } = withTab(project)
      statusline(server, tabId, { session_id: 'sess-1', workspace: { project_dir: project } })
      hook(server, tabId, 'SessionStart')
      statusline(server, tabId, { session_id: 'sess-2', workspace: { project_dir: elsewhere } })
      expect(server.getCwd(tabId)).toBe(project)
    })

    // A plain terminal is wherever its shell has cd'd to: its branch, file
    // window, restart and restore used to stay on the folder it opened in.
    it("follows a plain terminal's shell", () => {
      const opened = real()
      const moved = real()
      const server = new StatusServer()
      const homes: string[] = []
      server.onHomeChanged = (_id, cwd) => homes.push(cwd)
      server.registerTab('tab-1', opened)
      server.followShell('tab-1', moved)
      expect(server.snapshot('tab-1')?.cwd).toBe(moved)
      expect(homes).toEqual([moved])
    })

    it('ignores the shell while a session runs, and follows it again after', () => {
      const project = real()
      const moved = real()
      const { server, tabId } = withTab(real())
      statusline(server, tabId, { session_id: 'sess-1', workspace: { project_dir: project } })
      server.followShell(tabId, moved)
      expect(server.getCwd(tabId)).toBe(project)
      hook(server, tabId, 'SessionEnd')
      server.followShell(tabId, moved)
      expect(server.getCwd(tabId)).toBe(moved)
    })

    it('never follows the shell of a revived conversation', () => {
      const home = real()
      const server = new StatusServer()
      server.registerTab('tab-1', home, [], false)
      server.followShell('tab-1', real())
      expect(server.getCwd('tab-1')).toBe(home)
    })

    it('ignores a shell folder that does not exist', () => {
      const opened = real()
      const server = new StatusServer()
      server.registerTab('tab-1', opened)
      server.followShell('tab-1', '/nope/gone')
      expect(server.getCwd('tab-1')).toBe(opened)
    })

    // The restore invariant (PR #33/#35): a revived conversation is registered
    // in its own home and nothing a payload says may drag it elsewhere.
    it('never re-homes a revived conversation', () => {
      const home = real()
      const server = new StatusServer()
      const tabId = 'tab-1'
      server.registerTab(tabId, home, [], false) // homeUnclaimed off = revived
      server.markClaudeActive(tabId, 'sess-1')
      statusline(server, tabId, { session_id: 'sess-1', workspace: { project_dir: real() } })
      expect(server.getCwd(tabId)).toBe(home)
    })
  })

  describe('extra directories', () => {
    it('records an /add-dir and drops it again on removal', () => {
      const { server, tabId } = withLiveTab()
      server.addDirectory(tabId, '/lib')
      expect(server.getAddedDirs(tabId)).toEqual(['/lib'])
      expect(server.removeDirectory(tabId, '/lib')).toBe(true)
      expect(server.getAddedDirs(tabId)).toEqual([])
      // suppressed, or the payload / settings chain would hand it straight back
      expect(server.getRemovedDirs(tabId)).toEqual(['/lib'])
    })

    it('lifts the suppression when the folder is added again', () => {
      const { server, tabId } = withLiveTab()
      server.addDirectory(tabId, '/lib')
      server.removeDirectory(tabId, '/lib')
      server.addDirectory(tabId, '/lib')
      expect(server.getAddedDirs(tabId)).toEqual(['/lib'])
      expect(server.getRemovedDirs(tabId)).toEqual([])
    })

    it('never seeds a removed folder at register time', () => {
      const server = new StatusServer()
      server.registerTab('tab-2', '/repo', ['/lib', '/other'], false, ['/lib'])
      expect(server.getAddedDirs('tab-2')).toEqual(['/other'])
    })
  })

  describe('freeze', () => {
    it('keeps a live session live when the PTY is killed on quit', () => {
      const { server, tabId } = withLiveTab()
      server.freeze()
      server.markExited(tabId, 0)
      expect(persisted(server, tabId)).toEqual([true, 'sess-1'])
    })

    it('ignores the SessionEnd the session fires on its way out', () => {
      const { server, tabId } = withLiveTab()
      server.freeze()
      hook(server, tabId, 'SessionEnd')
      expect(persisted(server, tabId)).toEqual([true, 'sess-1'])
    })

    it('pushes no further updates to the renderer', () => {
      const { server, updates, tabId } = withLiveTab()
      server.freeze()
      server.markExited(tabId, 0)
      hook(server, tabId, 'SessionEnd')
      hook(server, tabId, 'Stop')
      server.markRestarted(tabId)
      server.markClaudeActive(tabId, 'sess-2')
      expect(updates).toEqual([])
    })

    it('still reports the live session to the quit dialog', () => {
      const { server } = withLiveTab()
      server.freeze()
      expect(server.activeClaudeCount()).toBe(1)
    })
  })
})

describe('firstRemoteUrl (real git)', () => {
  it('prefers origin, falls back to any-named remote, null with none', async () => {
    const { mkdtempSync } = await import('fs')
    const { tmpdir } = await import('os')
    const { join } = await import('path')
    const { execFileSync } = await import('child_process')
    const { firstRemoteUrl } = await import('./status-server')

    const base = mkdtempSync(join(tmpdir(), 'ct-remote-'))
    const make = (name: string, remotes: [string, string][]): string => {
      const dir = join(base, name)
      execFileSync('git', ['init', '-q', dir])
      for (const [rname, url] of remotes) {
        execFileSync('git', ['-C', dir, 'remote', 'add', rname, url])
      }
      return dir
    }

    const withOrigin = make('a', [
      ['BitBucket', 'git@example.com:x/other.git'],
      ['origin', 'git@example.com:x/a.git']
    ])
    const namedOnly = make('b', [['BitBucket', 'git@example.com:x/b.git']])
    const bare = make('c', [])

    expect(await firstRemoteUrl(withOrigin)).toBe('git@example.com:x/a.git')
    expect(await firstRemoteUrl(namedOnly)).toBe('git@example.com:x/b.git')
    expect(await firstRemoteUrl(bare)).toBeNull()
  })
})

describe('stale-tab routing (attached agents after an app restart)', () => {
  const route = (server: StatusServer, tabId: string, sessionId?: string): string =>
    (server as unknown as { resolveTab: (t: string, s?: string) => string }).resolveTab(
      tabId,
      sessionId
    )

  it('re-routes an unknown tab id to the tab hosting that session', () => {
    const { server, tabId } = withLiveTab()
    expect(route(server, 'stale-tab-from-old-run', 'sess-1')).toBe(tabId)
  })

  it('keeps known tab ids and unknown sessions as-is', () => {
    const { server, tabId } = withLiveTab()
    expect(route(server, tabId, 'sess-1')).toBe(tabId)
    expect(route(server, 'stale-tab', 'sess-nobody')).toBe('stale-tab')
    expect(route(server, 'stale-tab')).toBe('stale-tab')
  })
})

describe('attached-agent synthetic activity', () => {
  const poll = (server: StatusServer): void =>
    (server as unknown as { pollAttached: () => void }).pollAttached()
  const feedOf = (
    server: StatusServer,
    tabId: string
  ): { transcriptPath: string | null; live: boolean } =>
    (
      server as unknown as {
        attached: Map<string, { transcriptPath: string | null; live: boolean }>
      }
    ).attached.get(tabId)!

  it('derives busy from a fresh transcript write and idle from silence', async () => {
    const { mkdtempSync, writeFileSync, utimesSync } = await import('fs')
    const { tmpdir } = await import('os')
    const { join } = await import('path')
    const { server, updates, tabId } = withLiveTab()
    server.markAttached(tabId, 'sess-1', null)
    const transcript = join(mkdtempSync(join(tmpdir(), 'ct-attach-')), 'sess-1.jsonl')
    writeFileSync(transcript, '{}\n')
    feedOf(server, tabId).transcriptPath = transcript

    poll(server)
    expect(server.snapshot(tabId)?.activity).toBe('busy')
    expect(updates.at(-1)?.busySince).not.toBeNull()

    const old = (Date.now() - 60_000) / 1000
    utimesSync(transcript, old, old)
    poll(server)
    expect(server.snapshot(tabId)?.activity).toBe('idle')
  })

  it('stands down once a real feed reaches the tab', async () => {
    const { mkdtempSync, writeFileSync } = await import('fs')
    const { tmpdir } = await import('os')
    const { join } = await import('path')
    const { server, tabId } = withLiveTab()
    server.markAttached(tabId, 'sess-1', null)
    const transcript = join(mkdtempSync(join(tmpdir(), 'ct-attach2-')), 'sess-1.jsonl')
    writeFileSync(transcript, '{}\n')
    feedOf(server, tabId).transcriptPath = transcript

    hook(server, tabId, 'UserPromptSubmit')
    expect(feedOf(server, tabId).live).toBe(true)
    hook(server, tabId, 'Stop')
    poll(server) // fresh transcript would say busy — but the live feed said idle
    expect(server.snapshot(tabId)?.activity).toBe('idle')
  })
})

describe('endpoint persistence', () => {
  it('keeps port and token across restarts; falls back when the port is taken', async () => {
    const { mkdtempSync } = await import('fs')
    const { tmpdir } = await import('os')
    const { join } = await import('path')
    const file = join(mkdtempSync(join(tmpdir(), 'ct-endpoint-')), 'status-endpoint.json')

    const first = new StatusServer(() => file)
    await first.start()
    const { port, token } = first
    expect(port).toBeGreaterThan(0)
    first.stop()
    // same file → same endpoint on the next run
    const second = new StatusServer(() => file)
    await second.start()
    expect(second.port).toBe(port)
    expect(second.token).toBe(token)
    // port already held by `second` → a third instance falls back to a new one
    const third = new StatusServer(() => file)
    await third.start()
    expect(third.port).not.toBe(port)
    expect(third.port).toBeGreaterThan(0)
    second.stop()
    third.stop()
  })
})

describe('StatusServer dialogs', () => {
  it('stays on needs input while a dialog is up, whatever else finishes', () => {
    const server = new StatusServer()
    server.registerTab('t1', '/repo', [], false)
    hook(server, 't1', 'UserPromptSubmit')
    hook(server, 't1', 'PermissionRequest')
    server.noteDialogKeys('t1')
    // a parallel Read, or a subagent's tool call
    hook(server, 't1', 'PostToolUse')
    expect(server.snapshot('t1')?.activity).toBe('needs-attention')
    server.markTurn('t1', true)
    ;(server as unknown as { tabs: Map<string, { attentionSince?: number }> }).tabs.get(
      't1'
    )!.attentionSince = 0
    server.dialogClosed('t1')
    expect(server.snapshot('t1')?.activity).toBe('busy')
    hook(server, 't1', 'PermissionRequest')
    hook(server, 't1', 'PostToolUse')
    expect(server.snapshot('t1')?.activity).toBe('busy')
  })
})

describe('StatusServer turn activity', () => {
  function tab(): { server: StatusServer; doing: () => TabStatus['doing'] } {
    const server = new StatusServer()
    server.registerTab('t1', '/repo', [], false)
    return { server, doing: () => server.snapshot('t1')?.doing }
  }

  it('starts a turn with nothing done yet', () => {
    const { server, doing } = tab()
    server.markTurn('t1', true)
    expect(doing()).toEqual({ word: '', mode: 'requesting', tool: null, detail: null, steps: 0 })
  })

  it('follows the spinner and the running tool, counting finished calls', () => {
    const { server, doing } = tab()
    server.markTurn('t1', true)
    server.markSpinner('t1', 'Tinkering', 'tool-use')
    server.markTool('t1', 'Bash', 'npm test')
    expect(doing()).toMatchObject({ word: 'Tinkering', tool: 'Bash', detail: 'npm test', steps: 0 })
    server.markTool('t1', null)
    expect(doing()).toMatchObject({ tool: null, detail: null, steps: 1 })
  })

  it('reports nothing outside a turn, and clears at its end', () => {
    const { server, doing } = tab()
    server.markSpinner('t1', 'Tinkering', 'thinking')
    expect(doing()).toBeUndefined()
    server.markTurn('t1', true)
    server.markTurn('t1', false)
    expect(doing()).toBeNull()
  })

  it('does not wake the renderer for a redraw of the same spinner', () => {
    const { server } = tab()
    server.markTurn('t1', true)
    server.markSpinner('t1', 'Tinkering', 'thinking')
    let updates = 0
    server.onUpdate = () => updates++
    server.markSpinner('t1', 'Tinkering', 'thinking')
    expect(updates).toBe(0)
  })
})
