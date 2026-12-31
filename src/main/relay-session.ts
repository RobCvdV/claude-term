import { spawn } from 'child_process'
import { mkdirSync, readFileSync } from 'fs'
import { join } from 'path'
import { app } from 'electron'
import { claudeConfigDir } from './claude-dir'
import type { RelayProcess } from './mcp-relay'
import { installMod } from './settings-overlay'
import { loginShellEnv, resolveClaudePath } from './shell-env'

/** The enabled Atlassian plugins in Claude Code's settings (`name@marketplace`). */
export function atlassianPlugins(settings: string): string[] {
  try {
    const { enabledPlugins = {} } = JSON.parse(settings) as {
      enabledPlugins?: Record<string, unknown>
    }
    return Object.keys(enabledPlugins).filter((k) => /^atlassian/i.test(k) && enabledPlugins[k])
  } catch {
    return []
  }
}

/** No tools, hooks, project or other plugins: only the relay mod and the Atlassian connection. */
export function relayArgs(mod: string, plugins: string[]): string[] {
  return [
    '-p',
    '--input-format',
    'stream-json',
    '--output-format',
    'stream-json',
    '--verbose',
    '--no-session-persistence',
    '--disable-slash-commands',
    '--tools',
    '',
    '--setting-sources',
    '',
    '--settings',
    JSON.stringify({ enabledPlugins: Object.fromEntries(plugins.map((p) => [p, true])) }),
    '--plugin-dir',
    mod
  ]
}

/** Whether a line of the session's output comes from the model, which nobody here asks anything. */
export function modelSpoke(line: string): boolean {
  try {
    return (JSON.parse(line) as { type?: unknown }).type === 'assistant'
  } catch {
    return false
  }
}

/** Start the hidden session on the Claude account the login shell uses. */
export async function launchRelaySession(
  url: string,
  onExit: (why: string | null) => void
): Promise<RelayProcess> {
  let settings = ''
  try {
    settings = readFileSync(join(claudeConfigDir(), 'settings.json'), 'utf8')
  } catch {
    // no settings: Atlassian can still be a claude.ai connector
  }
  const plugins = atlassianPlugins(settings)
  const cwd = join(app.getPath('userData'), 'relay')
  mkdirSync(cwd, { recursive: true })
  const child = spawn(await resolveClaudePath(), relayArgs(installMod('mcp-relay'), plugins), {
    cwd,
    env: {
      ...(await loginShellEnv()),
      CLAUDE_TERM_RELAY_URL: url,
      // the plugin has its own sign-in; without it Atlassian comes from the connectors
      ...(plugins.length ? { ENABLE_CLAUDEAI_MCP_SERVERS: 'false' } : {})
    },
    stdio: ['pipe', 'pipe', 'pipe']
  })
  let why: string | null = null
  let ended = false
  const exit = (): void => {
    if (ended) return
    ended = true
    onExit(why)
  }
  let buf = ''
  child.stdout.on('data', (d: Buffer) => {
    const lines = (buf + d.toString()).split('\n')
    buf = lines.pop() ?? ''
    if (!lines.some(modelSpoke)) return
    why = 'stopped: the hidden session started a model turn'
    child.kill()
  })
  child.stderr.on('data', (d: Buffer) => {
    why ??= d.toString().trim().split('\n').at(-1)?.slice(0, 200) || null
  })
  child.stdin.on('error', () => {})
  child.on('error', (e) => {
    why = e.message
    exit()
  })
  child.on('close', exit)
  return { stop: () => void child.kill() }
}
