// Compiles a .jsx artifact to CommonJS the frame can evaluate with its own
// sandboxed `require` (Requirements REQ-003.2). Pure: unit-tested in node.
import { transform } from 'sucrase'

export type CompileResult =
  | { ok: true; code: string; requires: string[] }
  | { ok: false; message: string; line?: number }

export function compileArtifact(source: string): CompileResult {
  let code: string
  try {
    code = transform(source, {
      transforms: ['jsx', 'imports', 'typescript'],
      jsxRuntime: 'automatic',
      production: true,
    }).code
  } catch (error) {
    const err = error as Error & { loc?: { line?: number } }
    const line = typeof err.loc?.line === 'number' ? err.loc.line : undefined
    const message = String(err.message ?? error).replace(/\s*\(\d+:\d+\)\s*$/, '')
    return { ok: false, message, ...(line !== undefined ? { line } : {}) }
  }
  const requires = requiredModules(code)
  // The frame's module loader is not visible to the artifact as `require`
  // (REQ-002.3): imports call it under its own name, and `require` reads as
  // undefined. Same line, so runtime line numbers still match the file.
  const rewritten = code.replace(/\brequire\((\s*['"])/g, `${ARTIFACT_REQUIRE}($1`)
  const strict = rewritten.startsWith('"use strict";') ? '"use strict";' : ''
  return { ok: true, code: `${strict}var require = void 0; ${rewritten.slice(strict.length)}`, requires }
}

/** The name compiled imports use for the frame's module loader. */
export const ARTIFACT_REQUIRE = '__artifactRequire__'

/** Module ids the compiled code requires, in first-use order. */
export function requiredModules(code: string): string[] {
  const found = new Set<string>()
  for (const match of code.matchAll(/\brequire\(\s*(['"])([^'"]+)\1\s*\)/g)) found.add(match[2])
  return [...found]
}
