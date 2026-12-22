import { BrowserWindow, dialog } from 'electron'
import { execFileSync } from 'child_process'
import { existsSync } from 'fs'
import { basename, dirname, join } from 'path'
import type { ClashChoice, ClashKind, Holder } from './folder-clash'
import { git as gitOrThrow } from './jira-start'
import { remoteOf } from './work-start'
import { appSettings } from './app-settings'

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
    message: `“${holder.name}” already writes in ${basename(holder.folder)}`,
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

const slug = (name: string): string =>
  name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '')
    .slice(0, 40) || 'session'

/** A new worktree of the repo `folder` is in, detached at its HEAD; null with why it failed. */
export async function addSessionWorktree(
  folder: string,
  name: string
): Promise<{ path: string; note: string; setup?: string } | { error: string }> {
  try {
    const top = await gitOrThrow(folder, ['rev-parse', '--show-toplevel'])
    const common = await gitOrThrow(folder, [
      'rev-parse',
      '--path-format=absolute',
      '--git-common-dir'
    ])
    // worktrees of a worktree go beside the main checkout's, not inside the worktree's folder
    const main = basename(common) === '.git' ? dirname(common) : top
    const base = join(dirname(main), '.worktrees', basename(main), slug(name))
    let path = base
    for (let i = 2; existsSync(path); i++) path = `${base}-${i}`
    const head = (await gitOrThrow(top, ['rev-parse', '--abbrev-ref', 'HEAD'])) || 'HEAD'
    await gitOrThrow(top, ['worktree', 'add', '--detach', path, 'HEAD'], 60_000)
    const repo = (await remoteOf(main))?.repo
    const setup = (repo && appSettings().worktreeSetup?.[repo]) || undefined
    const note =
      `claude-term: this session moved to a fresh git worktree, detached at the commit ${head} was on,` +
      ` because another session writes in ${top}. Make a branch before you commit.` +
      (setup
        ? ` \`${setup}\` ran before this session started.`
        : ' Nothing is installed or built yet.')
    return { path, note, setup }
  } catch (e) {
    return { error: e instanceof Error ? e.message : String(e) }
  }
}
