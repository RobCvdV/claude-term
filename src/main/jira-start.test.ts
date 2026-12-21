import { describe, expect, it } from 'vitest'
import { gitError } from './jira-start'

const LFS =
  'the repository uses Git LFS, but git-lfs was not found (install it with "brew install git-lfs")'

describe('gitError', () => {
  it('names a missing git-lfs, from its filter or from its hook', () => {
    const filter =
      'Preparing worktree (detached HEAD 262d376ac1)\ngit-lfs filter-process: git-lfs: command not found\nfatal: the remote end hung up unexpectedly'
    const hook =
      "This repository is configured for Git LFS but 'git-lfs' was not found on your path. If you no longer wish to use Git LFS, remove this hook by deleting the 'post-checkout' file in the hooks directory (set by 'core.hookspath'; usually '.git/hooks')."
    expect(gitError(['worktree'], filter)).toBe(LFS)
    expect(gitError(['worktree'], hook)).toBe(LFS)
    // dash, Ubuntu's /bin/sh
    expect(gitError(['worktree'], 'git-lfs filter-process: 1: git-lfs: not found')).toBe(LFS)
  })

  it('says a stopped git took too long, and keeps other errors as git wrote them', () => {
    expect(
      gitError(['worktree', 'add'], 'Preparing worktree (detached HEAD 262d376ac1)', true)
    ).toBe(
      'git worktree took too long and was stopped: Preparing worktree (detached HEAD 262d376ac1)'
    )
    expect(gitError(['fetch'], "fatal: 'origin' does not appear to be a git repository")).toBe(
      "fatal: 'origin' does not appear to be a git repository"
    )
  })
})
