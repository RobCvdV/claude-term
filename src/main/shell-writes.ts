import { join, resolve } from 'path'

/** Git commands that change no files of the checkout. */
const GIT_READS = new Set(
  (
    'status log diff show fetch push branch tag remote config grep blame describe reflog ' +
    'rev-parse rev-list ls-files ls-tree ls-remote cat-file merge-base for-each-ref shortlog ' +
    'name-rev check-ignore show-ref diff-tree diff-index var help version'
  ).split(' ')
)
const ALL_ARGS = new Set('rm rmdir mv touch mkdir tee truncate chmod chown patch unlink'.split(' '))
const LAST_ARG = new Set('cp ln rsync install ditto'.split(' '))
const PACKAGE_WRITES = new Set(
  'ci i install add remove rm uninstall update upgrade dedupe link version'.split(' ')
)
const PREFIXES = new Set(
  'sudo env time nohup command exec builtin then do else if while until ! {'.split(' ')
)
const INTERPRETER = /^(python[\d.]*|node|bun|deno|ruby|perl|osascript)$/
const CODE_WRITES =
  /\bwrite|\bappend_?file|\.unlink|\brmtree|\brm(Sync)?\(|\brename|\bcopy|\bmkdir|\bos\.remove|open\([^)]*,\s*(mode=)?['"][wax+]/i
const PATHS = /(?:~|\$HOME)?(?:\/[\w@%+=.,-]+)+/g

interface Word {
  text: string
  /** the operator it is, unquoted */
  op?: 'end' | 'to' | 'open' | 'close'
}

/** Words and operators; quotes are taken off, comments left out. */
function words(line: string): Word[] {
  const out: Word[] = []
  let cur: string | null = null
  const flush = (): void => {
    if (cur !== null) out.push({ text: cur })
    cur = null
  }
  for (let i = 0; i < line.length; i++) {
    const c = line[i]
    if (c === "'" || c === '"') {
      cur ??= ''
      for (i++; i < line.length && line[i] !== c; i++) {
        if (c === '"' && line[i] === '\\' && i + 1 < line.length) i++
        cur += line[i]
      }
    } else if (c === '\\') {
      if (line[++i] !== '\n') cur = (cur ?? '') + (line[i] ?? '')
    } else if (c === '#' && cur === null) {
      while (i + 1 < line.length && line[i + 1] !== '\n') i++
    } else if (c === '>') {
      // the descriptor before it (`2>`) is no word
      if (cur !== null && /^[\d&]*$/.test(cur)) cur = null
      flush()
      while (line[i + 1] === '>' || line[i + 1] === '|') i++
      if (line[i + 1] === '&') {
        for (i++; /[\d-]/.test(line[i + 1] ?? '');) i++
      } else out.push({ text: '>', op: 'to' })
    } else if (c === '&' && line[i + 1] === '>') {
      flush()
    } else if (';&|\n'.includes(c)) {
      flush()
      out.push({ text: c, op: 'end' })
    } else if (c === '(' && cur === null) {
      out.push({ text: '(', op: 'open' })
    } else if (c === ')' && !cur?.includes('(')) {
      flush()
      out.push({ text: ')', op: 'close' })
    } else if (/\s/.test(c)) {
      flush()
    } else cur = (cur ?? '') + c
  }
  flush()
  return out
}

/**
 * The paths a shell command writes to, as far as its text tells: a script it
 * runs can still write unseen.
 */
export function shellWrites(command: string, cwd: string, home: string): string[] {
  const out = new Set<string>()
  const vars = new Map([['HOME', home]])
  const bodies: string[] = []
  // a here-document is text for its command, not commands
  const text = command.replace(
    /<<-?[ \t]*(['"]?)([\w-]+)\1([^\n]*)\n([\s\S]*?)(?:\n[ \t]*\2(?=[ \t]*(?:\n|\)|$))|$)/g,
    (_all, _q, _tag, rest: string, body: string) => ` <<${bodies.push(body) - 1}${rest}`
  )
  // a loop over plain names is its body once per name
  const line = text.replace(
    /\bfor (\w+) in ([^;\n$`(]+)[;\n]\s*do\b([\s\S]*?)\bdone\b/g,
    (_all, name: string, list: string, body: string) =>
      list
        .trim()
        .split(/\s+/)
        .slice(0, 20)
        .map((value) => `${name}=${value}\n${body}\n`)
        .join('')
  )
  let dir = cwd
  const expand = (w: string): string =>
    w
      .replace(/^~(?=\/|$)/, home)
      .replace(/\$(?:\{(\w+)\}|(\w+))/g, (all, a, b) =>
        (a ?? b) === 'PWD' ? dir : (vars.get(a ?? b) ?? all)
      )
  const at = (w: string): string => resolve(dir, expand(w))
  /** a `$` left over is unknown until it runs: no path to go by */
  const write = (w: string): void => {
    if (!/[$`]/.test(at(w))) out.add(at(w))
  }

  const simple = (all: string[]): void => {
    let args = all
    let assigned = 0
    for (; args.length; args = args.slice(1)) {
      const set = /^(\w+)=([\s\S]*)$/.exec(args[0])
      if (set) {
        assigned++
        vars.set(set[1], expand(set[2]))
      } else if (!PREFIXES.has(args[0]) && !(assigned && args[0] === '-u')) break
    }
    const [program, ...rest] = args
    if (!program) return
    const name = program.split('/').at(-1)!
    if (name === 'export') return simple(rest)
    if (name === 'xargs') {
      const from = rest.findIndex((a) => /^[a-z]/.test(a))
      // it writes to names it reads: somewhere here
      if (from >= 0) simple([...rest.slice(from), '.'])
      return
    }
    if (name === 'npx' || name === 'bunx') {
      const from = rest.findIndex((a) => !a.startsWith('-'))
      if (from >= 0) simple(rest.slice(from))
      return
    }
    if (/^(ba|z|da)?sh$/.test(name)) {
      const c = rest.findIndex((a) => /^-\w*c$/.test(a))
      if (c >= 0 && rest[c + 1])
        for (const p of shellWrites(expand(rest[c + 1]), dir, home)) out.add(p)
      return
    }
    const plain = rest.filter((a) => !a.startsWith('-') && !a.startsWith('<<'))
    if (name === 'cd' || name === 'pushd') {
      if (plain[0]) dir = at(plain[0])
    } else if (name === 'git') git(rest)
    else if (ALL_ARGS.has(name)) plain.forEach(write)
    else if (LAST_ARG.has(name)) {
      if (plain.length > 1) write(plain.at(-1)!)
    } else if (name === 'sed' || (name === 'perl' && rest.some((a) => /^-\w*i/.test(a)))) {
      // the script itself comes along as a path that holds nothing
      if (rest.some((a) => /^(-[a-zA-Z]*i|--in-place)/.test(a))) plain.forEach(write)
    } else if (name === 'dd') {
      for (const a of rest) if (a.startsWith('of=')) write(a.slice(3))
    } else if (name === 'find') {
      const from = rest.findIndex((a) => a === '-exec' || a === '-execdir')
      const to = rest.slice(0, rest.findIndex((a) => /^[-(!]/.test(a)) >>> 0)
      const writes =
        rest.includes('-delete') ||
        (from >= 0 && ['rm', 'mv', 'sed', 'touch', 'chmod', 'perl'].includes(rest[from + 1]))
      if (writes) (to.length ? to : ['.']).forEach(write)
    } else if (['npm', 'pnpm', 'yarn', 'bun'].includes(name)) {
      const flag = rest.findIndex((a) => /^(--prefix|--cwd|-C|--dir)$/.test(a))
      const where =
        flag >= 0 ? rest[flag + 1] : /^--(?:prefix|cwd|dir)=(.+)/.exec(rest.join('\n'))?.[1]
      const verb = plain.find((a) => a !== where)
      if (verb ? PACKAGE_WRITES.has(verb) : name === 'yarn') write(where ?? '.')
    } else if (name === 'prettier' || name === 'eslint') {
      if (rest.some((a) => /^(--write|-w|--fix)$/.test(a)))
        (plain.length ? plain : ['.']).forEach((p) => write(p.replace(/[*{].*$/, '') || '.'))
    } else if (INTERPRETER.test(name)) {
      const code = rest.map((a) => (/^<<\d+$/.test(a) ? bodies[Number(a.slice(2))] : a)).join('\n')
      // which of its paths it writes to can't be told, so each counts
      if (CODE_WRITES.test(code)) {
        write('.')
        for (const [p] of expand(code).matchAll(PATHS)) write(p)
      }
    }
  }

  const git = (args: string[]): void => {
    let where = dir
    let i = 0
    for (; i < args.length && args[i].startsWith('-'); i++) {
      if (args[i] === '-C') where = resolve(where, expand(args[++i] ?? '.'))
      else if (args[i] === '-c') i++
    }
    const [verb, sub] = args.slice(i)
    if (!verb || GIT_READS.has(verb) || /[$`]/.test(where)) return
    if (verb === 'stash' && (sub === 'list' || sub === 'show')) return
    if (args.includes('--dry-run')) return
    if (verb === 'worktree') {
      if (sub === 'remove' || sub === 'move')
        for (const a of args.slice(i + 2)) if (!a.startsWith('-')) write(resolve(where, expand(a)))
      return
    }
    out.add(where)
    // `git mv`, `git rm` and the like name files inside it
  }

  // a substitution runs on its own, and what it prints is unknown
  let rest = line
  for (let before = ''; before !== rest;) {
    before = rest
    rest = rest.replace(/\$\(([^()]*)\)/g, (_all, inner: string) => {
      for (const p of shellWrites(inner, cwd, home)) out.add(p)
      return '$_'
    })
  }

  let args: string[] = []
  // `cd` in a subshell ends with it
  const outer: string[] = []
  const list = words(rest)
  for (let i = 0; i < list.length; i++) {
    const w = list[i]
    if (w.op === 'to') {
      const to = list[i + 1]
      if (to && !to.op) {
        i++
        if (!to.text.startsWith('/dev/')) write(to.text)
      }
    } else if (w.op) {
      simple(args)
      args = []
      if (w.op === 'open') outer.push(dir)
      else if (w.op === 'close') dir = outer.pop() ?? dir
    } else args.push(w.text)
  }
  simple(args)
  return [...out]
}

/** Where a tool call writes: an edit's file, or what a shell command changes. */
export function writtenPaths(
  tool: unknown,
  input: unknown,
  cwd: string | undefined,
  home: string
): string[] {
  const o = (input ?? {}) as Record<string, unknown>
  if (tool === 'Bash')
    return typeof o.command === 'string' ? shellWrites(o.command, cwd ?? home, home) : []
  const p = o.file_path ?? o.notebook_path
  return typeof p === 'string' && p ? [p.startsWith('/') ? p : join(cwd ?? home, p)] : []
}
