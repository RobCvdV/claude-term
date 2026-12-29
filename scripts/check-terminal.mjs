// Starts a terminal with a packaged app's own node-pty:
//   ELECTRON_RUN_AS_NODE=1 <app>/Contents/MacOS/claude-term scripts/check-terminal.mjs <app>
import { existsSync } from 'node:fs'
import { createRequire } from 'node:module'
import { join, resolve } from 'node:path'

const resources = join(resolve(process.argv[2]), 'Contents', 'Resources')
const { spawn } = createRequire(import.meta.url)(
  join(resources, 'app.asar', 'node_modules', 'node-pty')
)

let out = ''
await new Promise((done, fail) => {
  setTimeout(() => fail(new Error('the terminal did not end within 10 seconds')), 10_000)
  const term = spawn('/bin/sh', ['-c', 'echo terminal-$((40 + 2))'], {})
  term.onData((data) => (out += data))
  term.onExit(done)
})
if (!out.includes('terminal-42')) throw new Error(`the terminal said "${out.trim()}"`)
if (!existsSync(join(resources, 'app.asar.unpacked', 'resources', 'harper-grammar.wasm'))) {
  throw new Error('the grammar checker is missing')
}
console.log('The packaged app starts terminals.')
process.exit(0)
