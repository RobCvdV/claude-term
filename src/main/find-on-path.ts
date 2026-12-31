import { accessSync, constants, statSync } from 'fs'
import { delimiter, isAbsolute, join } from 'path'

/**
 * The full path of the program `name` runs, or `name` when it isn't on the PATH.
 * By name, Node on macOS starts a process for every PATH folder it tries (libuv #5558).
 */
export function findOnPath(name: string, path = process.env.PATH): string {
  const files = (path ?? '')
    .split(delimiter)
    .filter((dir) => isAbsolute(dir))
    .map((dir) => join(dir, name))
  return files.find(isProgram) ?? name
}

function isProgram(file: string): boolean {
  try {
    accessSync(file, constants.X_OK)
    return statSync(file).isFile()
  } catch {
    return false
  }
}
