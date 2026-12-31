import { execFile } from 'child_process'
import { existsSync, readFileSync, readdirSync } from 'fs'
import { homedir } from 'os'
import { basename, join, resolve } from 'path'
import { claudeConfigDir } from './claude-dir'

import type { BranchRef, SlashCommand } from '../shared/types'
import { findOnPath } from './find-on-path'

const CACHE_TTL_MS = 30_000
const FILE_CACHE_TTL_MS = 15_000
const MAX_FILES = 20_000

/** Best-effort list of Claude Code built-ins (no API exists to query them). */
const BUILTINS: Array<[string, string, string?]> = [
  ['add-dir', 'Add an additional working directory to the session'],
  ['agents', 'Manage agent configurations'],
  ['bashes', 'List and manage background bash shells'],
  ['bug', 'Report a bug to Anthropic'],
  ['clear', 'Clear conversation history'],
  ['compact', 'Compact the conversation, keeping a summary', '[instructions]'],
  ['config', 'Open the settings panel'],
  ['context', 'Show current context usage breakdown'],
  ['cost', 'Show token/cost usage for this session'],
  ['doctor', 'Check the health of the Claude Code installation'],
  ['effort', 'Set reasoning effort level'],
  ['exit', 'Exit Claude Code'],
  ['export', 'Export the conversation'],
  ['fork', 'Copy the conversation into a new background session'],
  ['help', 'Show help and available commands'],
  ['hooks', 'Manage hook configurations'],
  ['ide', 'Manage IDE integration'],
  ['init', 'Create a CLAUDE.md file for this project'],
  ['install-github-app', 'Set up the Claude GitHub App'],
  ['login', 'Sign in to your Anthropic account'],
  ['logout', 'Sign out'],
  ['mcp', 'Manage MCP server connections'],
  ['memory', 'Edit memory files'],
  ['model', 'Change the model for this session'],
  ['output-style', 'Change the output style'],
  ['permissions', 'View or update tool permissions'],
  ['plugins', 'Manage plugins and marketplaces'],
  ['pr-comments', 'Get comments from a GitHub pull request'],
  ['release-notes', 'Show release notes'],
  ['rename', 'Rename the current session'],
  ['resume', 'Resume a previous session'],
  ['review', 'Review a pull request'],
  ['rewind', 'Rewind the conversation to an earlier point'],
  ['security-review', 'Security review of pending changes'],
  ['skills', 'List available skills'],
  ['status', 'Show session status (account, model, connectivity)'],
  ['statusline', 'Configure the status line'],
  ['terminal-setup', 'Configure terminal keybindings (Shift+Enter)'],
  ['todos', 'List current todo items'],
  ['usage', 'Show plan usage limits'],
  ['vim', 'Toggle vim editing mode']
]

const cmdCache = new Map<string, { at: number; items: SlashCommand[] }>()

export function listCommands(cwd: string): SlashCommand[] {
  const cached = cmdCache.get(cwd)
  if (cached && Date.now() - cached.at < CACHE_TTL_MS) return cached.items

  const byName = new Map<string, SlashCommand>()
  const add = (cmd: SlashCommand): void => {
    if (!byName.has(cmd.name)) byName.set(cmd.name, cmd)
  }

  for (const [name, description, hint] of BUILTINS) {
    add({ name, description, hint: hint ?? '', source: 'built-in' })
  }
  scanCommandsDir(join(cwd, '.claude', 'commands'), 'project', '', add)
  scanSkillsDir(join(cwd, '.claude', 'skills'), 'project', '', add)
  const config = claudeConfigDir()
  scanCommandsDir(join(config, 'commands'), 'user', '', add)
  scanSkillsDir(join(config, 'skills'), 'user', '', add)
  scanPlugins(config, add)

  const items = [...byName.values()].sort((a, b) => a.name.localeCompare(b.name))
  cmdCache.set(cwd, { at: Date.now(), items })
  return items
}

function parseFrontmatter(file: string): { description: string; hint: string } {
  try {
    const text = readFileSync(file, 'utf8').slice(0, 4000)
    const match = /^---\n([\s\S]*?)\n---/.exec(text)
    const fm = match?.[1] ?? ''
    const description = /^description:\s*(.+)$/m.exec(fm)?.[1]?.trim() ?? ''
    const hint = /^argument-hint:\s*(.+)$/m.exec(fm)?.[1]?.trim() ?? ''
    return { description: truncate(description), hint }
  } catch {
    return { description: '', hint: '' }
  }
}

function truncate(s: string): string {
  return s.length > 120 ? s.slice(0, 117) + '…' : s
}

function scanCommandsDir(
  dir: string,
  source: SlashCommand['source'],
  prefix: string,
  add: (c: SlashCommand) => void
): void {
  if (!existsSync(dir)) return
  try {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      if (entry.isDirectory()) {
        scanCommandsDir(join(dir, entry.name), source, `${prefix}${entry.name}:`, add)
      } else if (entry.name.endsWith('.md')) {
        const { description, hint } = parseFrontmatter(join(dir, entry.name))
        add({ name: prefix + basename(entry.name, '.md'), description, hint, source })
      }
    }
  } catch {
    /* unreadable dir — skip */
  }
}

function scanSkillsDir(
  dir: string,
  source: SlashCommand['source'],
  prefix: string,
  add: (c: SlashCommand) => void
): void {
  if (!existsSync(dir)) return
  try {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      if (!entry.isDirectory()) continue
      const skillFile = join(dir, entry.name, 'SKILL.md')
      if (!existsSync(skillFile)) continue
      const { description, hint } = parseFrontmatter(skillFile)
      add({ name: prefix + entry.name, description, hint, source })
    }
  } catch {
    /* skip */
  }
}

function scanPlugins(config: string, add: (c: SlashCommand) => void): void {
  try {
    const manifest = JSON.parse(
      readFileSync(join(config, 'plugins', 'installed_plugins.json'), 'utf8')
    ) as { plugins?: Record<string, Array<{ installPath?: string }>> }
    const settings = JSON.parse(readFileSync(join(config, 'settings.json'), 'utf8')) as {
      enabledPlugins?: Record<string, boolean>
    }
    const enabled = settings.enabledPlugins ?? {}
    for (const [key, installs] of Object.entries(manifest.plugins ?? {})) {
      if (!enabled[key]) continue
      const shortName = key.split('@')[0]
      const installPath = installs[installs.length - 1]?.installPath
      if (!installPath) continue
      scanCommandsDir(join(installPath, 'commands'), 'plugin', `${shortName}:`, add)
      scanSkillsDir(join(installPath, 'skills'), 'plugin', `${shortName}:`, add)
    }
  } catch {
    /* no plugins */
  }
}

// ---- @file completions ----

const fileCache = new Map<string, { at: number; files: string[] }>()

/** Every file under `cwd`, relative — git's list where there is a repo, a
 *  bounded walk otherwise. Cached briefly; shared with the file window's find. */
export async function listFiles(cwd: string): Promise<string[]> {
  const cached = fileCache.get(cwd)
  if (cached && Date.now() - cached.at < FILE_CACHE_TTL_MS) return cached.files

  let files = await gitListFiles(cwd)
  if (files === null) files = walkFiles(cwd)
  if (files.length > MAX_FILES) files = files.slice(0, MAX_FILES)
  fileCache.set(cwd, { at: Date.now(), files })
  return files
}

function gitListFiles(cwd: string): Promise<string[] | null> {
  return new Promise((resolve) => {
    execFile(
      findOnPath('git'),
      ['-C', cwd, 'ls-files', '--cached', '--others', '--exclude-standard'],
      { timeout: 5_000, maxBuffer: 64 * 1024 * 1024, encoding: 'utf8' },
      (err, stdout) => resolve(err ? null : stdout.split('\n').filter(Boolean))
    )
  })
}

const WALK_SKIP = new Set(['node_modules', '.git', 'dist', 'out', 'build', '.cache', 'DerivedData'])

function walkFiles(root: string): string[] {
  const results: string[] = []
  const stack = ['']
  while (stack.length > 0 && results.length < MAX_FILES) {
    const rel = stack.pop()!
    let entries: import('fs').Dirent[]
    try {
      entries = readdirSync(join(root, rel), { withFileTypes: true })
    } catch {
      continue
    }
    for (const entry of entries) {
      if (entry.name.startsWith('.') && entry.name !== '.claude') continue
      const relPath = rel ? `${rel}/${entry.name}` : entry.name
      if (entry.isDirectory()) {
        if (!WALK_SKIP.has(entry.name)) stack.push(relPath)
      } else {
        results.push(relPath)
      }
    }
  }
  return results
}

/**
 * Queries containing ".." switch to shell-tab-style navigation: list ONE
 * directory level (no recursion, so climbing parents can never explode).
 * Directories come back with a trailing "/" — the renderer re-triggers the
 * suggest popup on accept so the user descends level by level.
 */
function navigateDir(cwd: string, query: string, limit: number, dirsOnly = false): string[] {
  const lastSlash = query.lastIndexOf('/')
  const lastSeg = query.slice(lastSlash + 1)
  let dirPart: string
  let filter: string
  if (lastSeg === '..' || lastSeg === '.') {
    dirPart = query + '/'
    filter = ''
  } else {
    dirPart = query.slice(0, lastSlash + 1)
    filter = lastSeg
  }
  let entries: import('fs').Dirent[]
  try {
    entries = readdirSync(resolve(cwd, dirPart), { withFileTypes: true })
  } catch {
    return []
  }
  const q = filter.toLowerCase()
  const scored: Array<{ name: string; isDir: boolean; score: number }> = []
  for (const entry of entries) {
    const isDir = entry.isDirectory()
    if (dirsOnly && !isDir) continue
    if (entry.name.startsWith('.') && !filter.startsWith('.')) continue
    const lower = entry.name.toLowerCase()
    const score = !q ? 0 : lower.startsWith(q) ? 0 : lower.includes(q) ? 1 : -1
    if (score >= 0) scored.push({ name: entry.name, isDir, score })
  }
  scored.sort(
    (a, b) => a.score - b.score || Number(b.isDir) - Number(a.isDir) || a.name.localeCompare(b.name)
  )
  return scored.slice(0, limit).map((e) => dirPart + e.name + (e.isDir ? '/' : ''))
}

/** Expand a leading `~` to the home dir. Suggestions built from the result
 *  are absolute — `@/abs` mentions are what Claude Code verifiably parses,
 *  `@~/…` is not. Null when the query isn't home-relative. */
export function expandHome(query: string, home = homedir()): string | null {
  if (query === '~') return home + '/'
  if (query.startsWith('~/')) return home + query.slice(1)
  return null
}

/**
 * Directory-only navigation for the `/add-dir` picker: single level, from cwd
 * (relative, absolute, "~"-home or ".."-climbing), each dir with a trailing
 * "/" so the renderer can descend level by level. Empty query lists cwd's
 * directories.
 */
export function listDirs(cwd: string, query: string, limit = 30): string[] {
  return navigateDir(cwd, expandHome(query) ?? query, limit, true)
}

export async function searchFiles(cwd: string, query: string, limit = 30): Promise<string[]> {
  // `~`, `/` and `..` leave the project: shell-style one-level navigation
  const home = expandHome(query)
  if (home !== null) return navigateDir(cwd, home, limit)
  if (query.startsWith('/') || /^\.\.(\/|$)/.test(query)) return navigateDir(cwd, query, limit)
  const files = await listFiles(cwd)
  const q = query.toLowerCase()
  if (!q) return files.slice(0, limit)

  const scored: Array<{ path: string; score: number }> = []
  for (const path of files) {
    const lower = path.toLowerCase()
    const base = basename(lower)
    let score = -1
    if (base.startsWith(q)) score = 0
    else if (base.includes(q)) score = 1
    else if (lower.includes(q)) score = 2
    else if (isSubsequence(q, lower)) score = 3
    if (score >= 0) scored.push({ path, score })
    if (scored.length > 2000) break
  }
  scored.sort((a, b) => a.score - b.score || a.path.length - b.path.length)
  return scored.slice(0, limit).map((s) => s.path)
}

function isSubsequence(needle: string, haystack: string): boolean {
  let i = 0
  for (let j = 0; j < haystack.length && i < needle.length; j++) {
    if (haystack[j] === needle[i]) i++
  }
  return i === needle.length
}

// ---- /ct-switch branch completions ----

const BRANCH_CACHE_TTL_MS = 10_000
const branchCache = new Map<string, { at: number; branches: BranchRef[] }>()

/** `git branch` rows: current-marker, name, and the tip commit's author. */
function runGitBranches(cwd: string): Promise<BranchRef[]> {
  return Promise.all([gitBranchRows(cwd), gitUserEmail(cwd)]).then(([rows, me]) =>
    parseBranchRefs(rows, me)
  )
}

function gitBranchRows(cwd: string): Promise<string> {
  return new Promise((resolve) => {
    // local branches, most-recently-committed first, each with the email of
    // whoever wrote its newest commit
    execFile(
      findOnPath('git'),
      [
        '-C',
        cwd,
        'branch',
        '--format=%(HEAD)\t%(refname:short)\t%(authoremail)',
        '--sort=-committerdate'
      ],
      { timeout: 5_000, maxBuffer: 8 * 1024 * 1024, encoding: 'utf8' },
      (err, stdout) => resolve(err ? '' : stdout)
    )
  })
}

function gitUserEmail(cwd: string): Promise<string> {
  return new Promise((resolve) => {
    execFile(
      findOnPath('git'),
      ['-C', cwd, 'config', 'user.email'],
      { timeout: 5_000, encoding: 'utf8' },
      (err, stdout) => resolve(err ? '' : stdout.trim())
    )
  })
}

/**
 * Parse `git branch --format=%(HEAD)\t%(refname:short)\t%(authoremail)`.
 * The checked-out branch (the `*` row) is dropped — switching to it is a no-op —
 * and a branch counts as the user's own when its newest commit carries the
 * repo's configured email. Without an email configured, nothing is claimed.
 */
export function parseBranchRefs(stdout: string, myEmail: string): BranchRef[] {
  const me = myEmail.trim().toLowerCase()
  const refs: BranchRef[] = []
  for (const line of stdout.split('\n')) {
    if (!line.trim() || line.startsWith('*')) continue
    const [head, name, email] = line.split('\t')
    const branch = (name ?? head).trim()
    if (!branch) continue
    // %(authoremail) comes wrapped: <someone@example.com>
    const author = (email ?? '').trim().replace(/^<|>$/g, '').toLowerCase()
    refs.push({ name: branch, mine: !!me && author === me })
  }
  return refs
}

/** Local branches with authorship, for the status bar's branch menu. */
export async function listBranchRefs(cwd: string): Promise<BranchRef[]> {
  const cached = branchCache.get(cwd)
  if (cached && Date.now() - cached.at < BRANCH_CACHE_TTL_MS) return cached.branches
  const branches = await runGitBranches(cwd)
  branchCache.set(cwd, { at: Date.now(), branches })
  return branches
}

/** Just the names, for the `/ct-switch` picker. */
export async function listAllBranches(cwd: string): Promise<string[]> {
  return (await listBranchRefs(cwd)).map((b) => b.name)
}

/**
 * Branches for the `/ct-switch` picker. Matches the query as a SUBSTRING (not just
 * a prefix) so a bare ticket number like "10302" finds "feature/MTX-10302-foo".
 */
export async function listBranches(cwd: string, query: string, limit = 30): Promise<string[]> {
  return rankByQuery(await listAllBranches(cwd), (b) => b, query, limit)
}

/** Prefix matches first, then substring, then subsequence; stable otherwise. */
export function rankByQuery<T>(
  items: T[],
  key: (item: T) => string,
  query: string,
  limit = 30
): T[] {
  const q = query.trim().toLowerCase()
  if (!q) return items.slice(0, limit)
  const scored: Array<{ item: T; score: number }> = []
  for (const item of items) {
    const lower = key(item).toLowerCase()
    let score = -1
    if (lower.startsWith(q)) score = 0
    else if (lower.includes(q)) score = 1
    else if (isSubsequence(q, lower)) score = 2
    if (score >= 0) scored.push({ item, score })
  }
  scored.sort((a, b) => a.score - b.score)
  return scored.slice(0, limit).map((s) => s.item)
}
