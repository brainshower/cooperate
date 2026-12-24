import { execFileSync } from 'node:child_process'
import { mkdirSync, renameSync, rmSync, statSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = fileURLToPath(new URL('../', import.meta.url))
const source = join(root, 'src/native/source-file.m')
export const sourceFileHelper = join(root, 'dist/native/source-file')

function compile(sourcePath, output, flags) {
  if ((statSync(output, { throwIfNoEntry: false })?.mtimeMs ?? 0) >= statSync(sourcePath).mtimeMs) return
  mkdirSync(dirname(output), { recursive: true })
  const temporary = output + '.' + process.pid
  try {
    execFileSync('xcrun', ['clang', '-Wall', '-Werror', '-O2', '-arch', 'arm64', '-arch', 'x86_64',
      ...flags, sourcePath, '-o', temporary], { stdio: 'inherit' })
    renameSync(temporary, output)
  } finally {
    rmSync(temporary, { force: true })
  }
}

export default function buildSourceFile() {
  if (process.platform === 'darwin') compile(source, sourceFileHelper, ['-fobjc-arc', '-framework', 'Foundation'])
}

export function buildCanvasCursor() {
  if (process.platform !== 'darwin') return
  const { include_dir } = createRequire(import.meta.url)('node-api-headers')
  compile(join(root, 'src/native/canvas-cursor.c'), join(root, 'dist/native/canvas-cursor.node'),
    ['-bundle', '-undefined', 'dynamic_lookup', '-I', include_dir, '-framework', 'CoreGraphics'])
}
