import { mkdtempSync, readFileSync, statSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { describe, expect, it } from 'vitest'
import { promptWithImages } from './prompt-images'

describe('promptWithImages', () => {
  it('puts each saved picture on a line of its own under the prompt', () => {
    const dir = join(mkdtempSync(join(tmpdir(), 'ct-images-')), 'new')
    const data = (s: string): string => Buffer.from(s).toString('base64')
    const [text, png, jpg] = promptWithImages(
      'what is wrong here?',
      [
        { type: 'image/png', data: data('one') },
        { type: 'image/jpeg', data: data('two') }
      ],
      dir
    ).split('\n')
    expect(text).toBe('what is wrong here?')
    expect(png).toMatch(/^\/\S+\.png$/)
    expect(jpg).toMatch(/^\/\S+\.jpg$/)
    expect(readFileSync(png, 'utf8')).toBe('one')
    expect(readFileSync(jpg, 'utf8')).toBe('two')
    expect(statSync(png).mode & 0o777).toBe(0o600)
  })
})
