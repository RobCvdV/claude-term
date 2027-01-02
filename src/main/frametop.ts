import { execFile } from 'child_process'
import { copyFileSync } from 'fs'
import { join } from 'path'
import { app } from 'electron'
import { VrRoom, type Ask } from './vr-room'

/** Frametop's desktop session, by the config folder it gives its apps and the folder it lives in. */
export const inFrametop = (env: NodeJS.ProcessEnv): boolean =>
  env['CLAUDE_TERM_FRAMETOP'] === '1' || (env['XDG_RUNTIME_DIR'] ?? '').includes('/frametop')

export function frametopRoom(): VrRoom | null {
  if (process.platform !== 'linux' || !inFrametop(process.env)) return null
  let script: string | null = null
  const ask: Ask = (socket, text) =>
    new Promise((resolve, reject) => {
      if (!script) {
        // python can't read inside app.asar
        script = join(app.getPath('userData'), 'frametop-ask.py')
        copyFileSync(join(__dirname, '../../resources/frametop-ask.py'), script)
      }
      execFile('/usr/bin/python3', ['-I', script, socket, text], (err, stdout, stderr) =>
        err ? reject(new Error(stderr.trim() || err.message)) : resolve(stdout)
      )
    })
  return new VrRoom({
    ask,
    pid: process.pid,
    sleep: (ms) => new Promise((r) => setTimeout(r, ms))
  })
}
