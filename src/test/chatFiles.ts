// Runtime fixture for tests that own a temporary local workspace.
import { promises as fs } from 'node:fs'
import path from 'node:path'

export const chatFiles = {
  readFile: (file: string) => fs.readFile(file, 'utf8'),
  async writeFile(file: string, content: string) {
    await fs.mkdir(path.dirname(file), { recursive: true })
    await fs.writeFile(file, content)
  },
  stat: (file: string) => fs.stat(file),
  rename: (from: string, to: string) => fs.rename(from, to),
}
