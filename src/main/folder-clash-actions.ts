import { BrowserWindow, dialog } from 'electron'
import { execFileSync } from 'child_process'
import type { ClashChoice, ClashKind, Holder } from './folder-clash'
import { nameOf } from '../shared/status-folders'
import { createSet, mainClone, mainRef } from './worktree-set'
import { setupFor } from './worktree-setup'

/** Ask what a second session in a folder should do; `open` when its tab already runs. */
export async function askClash(
  win: BrowserWindow | null,
  holder: Holder,
  kind: ClashKind,
  open: boolean
): Promise<ClashChoice> {
  const choices: [ClashChoice, string][] =
    kind === 'start'
      ? [
          ['goto', `Go to “${holder.name}”`],
          ['worktree', 'New worktree'],
          ['readOnly', 'Start read-only'],
          ['later', open ? 'Decide later' : 'Cancel']
        ]
      : [
          ['readOnly', 'Use it read-only'],
          ['later', 'Decide later']
        ]
  const opts: Electron.MessageBoxOptions = {
    type: 'warning',
    message: `“${holder.name}” already writes in ${nameOf(holder.folder)}`,
    detail:
      `${holder.folder}\n\nTwo sessions writing in one folder trip over each other.` +
      (kind === 'start'
        ? ' A read-only session may share it: it runs in Manual mode only, and every file edit asks you.'
        : ' This session may use it read-only (every edit there asks you), or drop it again with /ct-remove-dir.') +
      (open ? ' Its prompts wait until you choose.' : ''),
    buttons: choices.map(([, label]) => label),
    defaultId: 0,
    cancelId: choices.length - 1
  }
  const { response } = win
    ? await dialog.showMessageBox(win, opts)
    : await dialog.showMessageBox(opts)
  return choices[response]?.[0] ?? 'later'
}

/** Nothing uncommitted there; false when git can't say in time. Waited for: a hook's answer needs it. */
export function isClean(dir: string): boolean {
  try {
    const env = { ...process.env, GIT_OPTIONAL_LOCKS: '0' }
    const opts = { cwd: dir, env, timeout: 2_000, encoding: 'utf8' as const }
    return execFileSync('git', ['status', '--porcelain'], { ...opts, stdio: 'pipe' }) === ''
  } catch {
    return false
  }
}

/** A new worktree of the repo `folder` is in, on its main branch; or why it failed. */
export async function addSessionWorktree(
  folder: string
): Promise<{ path: string; note: string; setup?: string } | { error: string }> {
  try {
    const root = await mainClone(folder)
    const base = await mainRef(root).catch(() => 'HEAD')
    const set = await createSet(root, (path) => ['--detach', path, base])
    const setup = await setupFor(set)
    const note =
      `claude-term: this session moved to a fresh git worktree at ${base},` +
      ` because another session writes in ${folder}. Make a branch before you commit.` +
      (setup
        ? ` \`${setup}\` ran before this session started.`
        : ' Nothing is installed or built yet.')
    return { path: set.main, note, setup }
  } catch (e) {
    return { error: e instanceof Error ? e.message : String(e) }
  }
}
