import { englishT } from '../../../shared/i18n'
// PPTX Presentations REQ-007: run the agent's script against a loaded deck.
// Types are stripped, imports are refused, and the code runs in a vm context
// that holds only what the script is given. Not a security boundary (the
// agent already has a shell); it keeps scripts to the deck.
import { stripTypeScriptTypes } from 'node:module'
import vm from 'node:vm'
import { PptxError, libraryCode } from '../pptxErrors'

export const LOG_MAX_LINES = 200
export const LOG_MAX_CHARS = 500

export interface ScriptInputs {
  deck: unknown
  PptxTs: unknown
  Presentation: unknown
  readImage: (path: string) => Promise<Uint8Array>
}

export interface ScriptOutcome {
  log: string[]
  warnings: string[]
  returned?: unknown
}

const IMPORT_PATTERNS: Array<[RegExp, string]> = [
  [/^\s*import\s[^(]/m, 'import statements'],
  [/^\s*import\s*["']/m, 'import statements'],
  [/\bimport\s*\(/, 'dynamic import()'],
  [/^\s*export\s+(?:\*(?:\s+as\s+[\w$]+)?|\{[^}]*\})\s*from\b/m, 'export … from'],
  [/\brequire\s*\(/, 'require()'],
]

/** Strip TypeScript types; a parse failure becomes pptx/script-syntax. */
export function stripTypes(source: string): string {
  try {
    return stripTypeScriptTypes(source, { mode: 'strip' })
  } catch (error) {
    throw new PptxError('pptx/script-syntax', error instanceof Error ? error.message : String(error))
  }
}

/** Refuse anything that loads code from outside the script (REQ-007 AC3). */
export function refuseImports(code: string): void {
  for (const [pattern, what] of IMPORT_PATTERNS) {
    if (pattern.test(code)) throw new PptxError('pptx/script-import', englishT('officeFiles:deckScript.unavailableImport', { module: String(what) }))
  }
}

/** Turn the module's exports into assignments so it runs as a plain script. */
export function toScriptBody(code: string): string {
  let sawDefault = false
  const body = code
    .replace(/^(\s*)export\s+default\s+/m, (_m, indent: string) => { sawDefault = true; return `${indent}__exports.default = ` })
    .replace(/^(\s*)export\s+(?=(?:async\s+)?(?:const|let|var|function|class)\b)/gm, '$1')
  if (!sawDefault) throw new PptxError('pptx/script-shape', englishT('officeFiles:deckScript.defaultExportRequired'))
  return body
}

function formatLogValue(value: unknown): string {
  if (typeof value === 'string') return value
  try { return JSON.stringify(value) ?? String(value) } catch { return String(value) }
}

function makeLog(lines: string[]): (...values: unknown[]) => void {
  return (...values: unknown[]) => {
    if (lines.length >= LOG_MAX_LINES) return
    const line = values.map(formatLogValue).join(' ')
    lines.push(line.length > LOG_MAX_CHARS ? `${line.slice(0, LOG_MAX_CHARS - 1)}…` : line)
  }
}

function jsonValue(value: unknown): { ok: true; value: unknown } | { ok: false } {
  if (value === undefined) return { ok: true, value: undefined }
  try {
    const text = JSON.stringify(value)
    return text === undefined ? { ok: false } : { ok: true, value: JSON.parse(text) }
  } catch {
    return { ok: false }
  }
}

/** Run `source` (the agent's script) with the deck. Throws PptxError on any failure. */
export async function runScript(source: string, inputs: ScriptInputs, options: { timeoutMs?: number } = {}): Promise<ScriptOutcome> {
  const code = stripTypes(source)
  refuseImports(code)
  const body = toScriptBody(code)
  const log: string[] = []
  const warnings: string[] = []
  const logFn = makeLog(log)
  const context = vm.createContext({
    console: { log: logFn, info: logFn, warn: logFn, error: logFn, debug: logFn },
    setTimeout,
    clearTimeout,
  }, { codeGeneration: { strings: false, wasm: false } })
  let script: vm.Script
  try {
    script = new vm.Script(`(() => { const __exports = {}; ${body}\n; return __exports })()`, { filename: 'deck-script.js' })
  } catch (error) {
    throw new PptxError('pptx/script-syntax', error instanceof Error ? error.message : String(error))
  }
  let exportsObject: { default?: unknown }
  try {
    exportsObject = script.runInContext(context, { timeout: options.timeoutMs ?? 60_000 }) as { default?: unknown }
  } catch (error) {
    throw scriptError(error)
  }
  const fn = exportsObject.default
  if (typeof fn !== 'function') throw new PptxError('pptx/script-shape', englishT('officeFiles:deckScript.defaultExportFunction'))
  let returned: unknown
  try {
    returned = await (fn as (args: unknown) => unknown)({ ...inputs, log: logFn })
  } catch (error) {
    throw scriptError(error)
  }
  const json = jsonValue(returned)
  if (!json.ok) warnings.push('The script returned a value that is not JSON, so it was left out.')
  return { log, warnings, ...(json.ok && json.value !== undefined ? { returned: json.value } : {}) }
}

function scriptError(error: unknown): PptxError {
  if (error instanceof PptxError) return error
  const message = error && typeof error === 'object' && 'message' in error ? String((error as { message: unknown }).message) : String(error)
  if (/Script execution timed out/.test(message)) return new PptxError('pptx/timeout', englishT('officeFiles:deckScript.timedOut'))
  const code = libraryCode(error)
  return new PptxError('pptx/script-error', code ? englishT('officeFiles:deckScript.pptxError', { detail: String(message), code: String(code) }) : message)
}
