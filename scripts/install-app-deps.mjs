// Rebuilds native modules against Electron's headers (`electron-builder
// install-app-deps`), except on Windows. node-pty is our only native module and
// it's N-API, so the binaries it ships in `prebuilds/win32-*` load in any
// Electron. Rebuilding it on Windows needs Visual Studio with the
// Spectre-mitigated libraries, so a plain `npm install` would fail on a machine
// without them. macOS and Linux still rebuild (Linux has no prebuild).
// If you add a native module that has no N-API prebuild for Windows, take
// this skip out again.
import { spawnSync } from 'node:child_process'

if (process.platform === 'win32') {
  console.log('install-app-deps: skipped on Windows (node-pty uses its N-API prebuilds)')
} else {
  const result = spawnSync('electron-builder', ['install-app-deps'], {
    stdio: 'inherit',
    shell: true
  })
  process.exit(result.status ?? 1)
}
