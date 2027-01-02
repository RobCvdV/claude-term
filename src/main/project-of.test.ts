import { mkdirSync, mkdtempSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { expect, it } from 'vitest'
import { projectOf } from './project-of'

it('finds the main checkout from a subfolder and from a worktree', () => {
  const root = mkdtempSync(join(tmpdir(), 'project-of-'))
  const app = join(root, 'app')
  const tree = join(root, '.worktrees', 'next-1', 'app')
  mkdirSync(join(app, '.git'), { recursive: true })
  mkdirSync(join(app, 'src'))
  mkdirSync(tree, { recursive: true })
  writeFileSync(join(tree, '.git'), `gitdir: ${app}/.git/worktrees/app\n`)
  expect(projectOf(join(app, 'src'))).toBe(app)
  expect(projectOf(tree)).toBe(app)
  expect(projectOf(root)).toBeNull()
})
