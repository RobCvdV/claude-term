import { mkdirSync, mkdtempSync, rmSync, truncateSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { MAX_OPEN_BYTES, looksLikeText, planEdit, shellQuote, type EditPlan } from './edit-file'

let dir: string
let extra: string
let home: string

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'ct-edit-'))
  extra = join(dir, 'lib')
  home = join(dir, 'home')
  mkdirSync(join(dir, 'src'))
  mkdirSync(extra)
  mkdirSync(home)
  writeFileSync(join(dir, 'src', 'a.ts'), 'export const a = 1\n')
  writeFileSync(join(extra, 'b.ts'), 'b\n')
  writeFileSync(join(home, '.zshrc'), 'export X=1\n')
  writeFileSync(join(dir, 'with space.md'), '# hi\n')
  writeFileSync(join(dir, 'app.log'), 'line\n')
  writeFileSync(join(dir, 'blob.bin'), Buffer.from([1, 2, 0, 3]))
  writeFileSync(join(dir, 'latin1.txt'), Buffer.from([0x63, 0x61, 0x66, 0xe9, 0x0a]))
  writeFileSync(join(dir, 'pic.png'), Buffer.from([0x89, 0x50, 0x4e, 0x47, 0, 0]))
})

afterEach(() => rmSync(dir, { recursive: true, force: true }))

const plan = (arg: string, loggy = true): EditPlan =>
  planEdit({ arg, roots: [dir, extra], loggy, home })

describe('planEdit', () => {
  it('finds a file relative to the tab, an added folder, home or absolute', () => {
    expect(plan('src/a.ts')).toEqual({
      kind: 'edit',
      path: join(dir, 'src', 'a.ts'),
      line: 1,
      text: true
    })
    expect(plan('b.ts')).toMatchObject({ kind: 'edit', path: join(extra, 'b.ts') })
    expect(plan('~/.zshrc')).toMatchObject({ kind: 'edit', path: join(home, '.zshrc') })
    expect(plan(join(home, '.zshrc'))).toMatchObject({ kind: 'edit', path: join(home, '.zshrc') })
  })

  it('takes spaces, quotes and a :line[:col] at the end', () => {
    expect(plan('with space.md')).toMatchObject({ kind: 'edit' })
    expect(plan('"with space.md"')).toMatchObject({ kind: 'edit' })
    expect(plan('src/a.ts:12:3')).toMatchObject({ kind: 'edit', line: 12, column: 3 })
  })

  it('says what is wrong: no argument, no such file, a folder', () => {
    expect(plan('  ')).toEqual({ kind: 'usage' })
    expect(plan('nope.ts')).toEqual({ kind: 'missing', path: 'nope.ts' })
    expect(plan('src')).toEqual({ kind: 'dir', path: join(dir, 'src') })
  })

  it('opens a file that is not text, but says so; an image is not a warning', () => {
    expect(plan('blob.bin')).toMatchObject({ kind: 'edit', text: false })
    expect(plan('latin1.txt')).toMatchObject({ kind: 'edit', text: false })
    expect(plan('pic.png')).toMatchObject({ kind: 'edit', text: true })
  })

  it('sends a .log to Loggy, unless --editor or Loggy is missing', () => {
    expect(plan('app.log')).toEqual({ kind: 'loggy', path: join(dir, 'app.log') })
    expect(plan('--editor app.log')).toMatchObject({ kind: 'edit', path: join(dir, 'app.log') })
    expect(plan('app.log', false)).toMatchObject({ kind: 'edit' })
  })

  it('refuses a file too big for the editor', () => {
    const big = join(dir, 'huge.txt')
    writeFileSync(big, '')
    truncateSync(big, MAX_OPEN_BYTES + 1)
    expect(plan('huge.txt')).toEqual({ kind: 'tooBig', path: big, size: MAX_OPEN_BYTES + 1 })
  })
})

describe('looksLikeText', () => {
  it('accepts UTF-8 cut mid-character at the end of the sniff', () => {
    const p = join(dir, 'cut.txt')
    writeFileSync(p, Buffer.concat([Buffer.alloc(8 * 1024 - 1, 0x61), Buffer.from('é')]))
    expect(looksLikeText(p)).toBe(true)
  })
})

describe('shellQuote', () => {
  it('quotes a path with a single quote in it', () => {
    expect(shellQuote("it's.log")).toBe(`'it'\\''s.log'`)
  })
})
