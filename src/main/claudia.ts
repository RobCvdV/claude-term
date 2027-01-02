import { execFile, spawn } from 'child_process'
import { Notification } from 'electron'
import { existsSync } from 'fs'
import { homedir } from 'os'
import { join } from 'path'
import { CLAUDIA_APP_ID } from 'claude-term-protocol'
import { loginShellEnv } from './shell-env'

export type ClaudiaSource = { kind: 'app' } | { kind: 'source'; script: string } | null

/**
 * Where Claudia starts from: the checkout CLAUDIA_DIR names, else her installed
 * app, else a checkout in ~/Dev/ai-face.
 */
export function claudiaSource(opts: {
  env: Record<string, string | undefined>
  home: string
  installed: boolean
  exists: (path: string) => boolean
}): ClaudiaSource {
  const script = (dir: string): string => join(dir, 'scripts', 'summon.sh')
  const named = opts.env['CLAUDIA_DIR']
  if (named) return opts.exists(script(named)) ? { kind: 'source', script: script(named) } : null
  if (opts.installed) return { kind: 'app' }
  const checkout = script(join(opts.home, 'Dev', 'ai-face'))
  return opts.exists(checkout) ? { kind: 'source', script: checkout } : null
}

const run = (file: string, args: string[], env?: NodeJS.ProcessEnv): Promise<string> =>
  new Promise((resolve, reject) =>
    execFile(file, args, { env, timeout: 30_000 }, (err, stdout) =>
      err ? reject(err) : resolve(stdout.trim())
    )
  )

async function installed(): Promise<boolean> {
  const found = await run('mdfind', [`kMDItemCFBundleIdentifier == "${CLAUDIA_APP_ID}"`]).catch(
    () => ''
  )
  return found.length > 0
}

/** On Linux her installer leaves a launcher in ~/.local/bin, and her program is called `claudia`. */
async function summonOnLinux(away: boolean): Promise<string> {
  if (away)
    return run('pkill', ['-TERM', '-x', 'claudia']).then(
      () => 'Claudia is gone.',
      () => "Claudia wasn't here."
    )
  const launcher = join(homedir(), '.local', 'bin', 'claudia')
  if (!existsSync(launcher)) return "Claudia isn't installed here"
  spawn(launcher, [], { detached: true, stdio: 'ignore' }).unref()
  return 'Claudia is on her way.'
}

/** Starts Claudia, or sends her away. Resolves to what happened. */
export async function summonClaudia(away = false): Promise<string> {
  if (process.platform === 'linux') return summonOnLinux(away)
  if (process.platform !== 'darwin') return 'Claudia runs on a Mac or Linux only'
  const source = claudiaSource({
    env: process.env,
    home: homedir(),
    installed: await installed(),
    exists: existsSync
  })
  if (!source) return "Claudia isn't installed on this Mac"
  try {
    if (source.kind === 'app') {
      if (away) await run('osascript', ['-e', `tell application id "${CLAUDIA_APP_ID}" to quit`])
      else await run('open', ['-b', CLAUDIA_APP_ID])
      return away ? 'Claudia is gone.' : 'Claudia is on her way.'
    }
    // from source she runs as a child of this app, so she has the microphone it was given
    return await run(source.script, away ? ['stop'] : [], await loginShellEnv())
  } catch (err) {
    return `Claudia didn't ${away ? 'go' : 'come'}: ${(err as Error).message}`
  }
}

/** For the menu: summon or send her away, and say how it went. */
export async function tellClaudia(away: boolean): Promise<void> {
  new Notification({ title: 'Claudia', body: await summonClaudia(away) }).show()
}
