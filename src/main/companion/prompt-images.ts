import { randomUUID } from 'crypto'
import { mkdirSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import type { PromptImage } from 'claude-term-protocol'

/** No space in this path: Claude Code wouldn't see a pasted one as a picture. macOS clears it out. */
const IMAGE_DIR = join(tmpdir(), 'claude-term-images')

/**
 * Saves a phone's pictures and puts their paths under its prompt: Claude Code
 * attaches a pasted image path as the picture itself.
 */
export function promptWithImages(text: string, images: PromptImage[], dir = IMAGE_DIR): string {
  mkdirSync(dir, { recursive: true, mode: 0o700 })
  const paths = images.map(({ type, data }) => {
    const path = join(dir, `phone-${randomUUID()}.${type === 'image/png' ? 'png' : 'jpg'}`)
    writeFileSync(path, Buffer.from(data, 'base64'), { mode: 0o600, flag: 'wx' })
    return path
  })
  return [text, ...paths].join('\n')
}
