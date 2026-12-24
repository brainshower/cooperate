// =============================================================================
// Running an extension's `upgrade(fromVersion, item)` (§7.3 "Upgrade contract",
// REQ-034.4). The code is the extension's, so it runs where it can reach
// nothing: in the extension sandbox (actions/extensionSandbox.ts), a process with
// no filesystem, network or child processes, inside a `vm` context made from an
// empty object. The item goes in as JSON text and the result comes out as JSON
// text, so no object of the host ever enters the context. The sandbox is
// stopped at the time bound.
// =============================================================================

import { createHash } from 'node:crypto'
import { runInSandbox } from '../actions/extensionSandbox'
import { UPGRADE_STEP_TIMEOUT_MS } from '../../shared/extensionData'
import { englishT } from '../../shared/i18n'

/** What an upgrade is given and returns (§7.3). */
export interface UpgradeItem {
  settings: Record<string, unknown>
  name: string
  description: string
  records: Array<{ id: string; kind: string; fields: Record<string, unknown>; body: string; attachments: string[] }>
}

export type UpgradeStepResult = { ok: true; item: unknown } | { ok: false; error: string }

/** Module text as a function body: `export` words go, since the code is evaluated as a script. */
export function upgradeModuleBody(source: string): string {
  return source
    .replace(/^(\s*)export\s+(?=(?:async\s+)?function\b|const\b|let\b|var\b|class\b)/gm, '$1')
    .replace(/^\s*export\s*\{([^}]*)\}\s*;?/gm, (_all, names: string) => names.split(',').map(name => {
      const [local, , exported] = name.trim().split(/\s+/)
      return local ? `module.exports[${JSON.stringify(exported ?? local)}] = ${local};` : ''
    }).join(' '))
}

const REASON = '\u0000'
type UpgradeTextKey = 'failedToLoad' | 'noFunction' | 'returnedPromise' | 'moduleReturnedNothing' | 'threw'

// The program the sandbox runs. Everything the extension's code touches is made
// inside the context; only strings cross its edge.
function upgradeProgram(body: string, mode: 'run' | 'probe', fromVersion: number, itemJson: string): string {
  // The sandbox can't read the resources: its text is filled here and passed in as JSON literals.
  const text = (key: UpgradeTextKey) => JSON.stringify(englishT(`extensions:upgrades.${key}`))
  const withReason = (key: UpgradeTextKey, reason: string) =>
    JSON.stringify(englishT(`extensions:upgrades.${key}`, { reason: REASON })) + '.split(' + JSON.stringify(REASON) + ').join(' + reason + ')'
  return [
    '(function () {',
    'var module = { exports: {} }; var exports = module.exports; var __upgrade;',
    'try {',
    '  __upgrade = (function () {',
    body,
    '  ;return (typeof upgrade === "function" ? upgrade : undefined) || (module.exports && module.exports.upgrade) || exports.upgrade;',
    '  })();',
    '} catch (error) {',
    '  var __why = "";',
    '  try { __why = String(error && error.message || error) } catch (again) {}',
    '  return JSON.stringify({ ok: false, error: ' + withReason('failedToLoad', '__why') + ' });',
    '}',
    mode === 'probe'
      ? 'return JSON.stringify({ ok: true, exports: typeof __upgrade === "function" });'
      : [
        'if (typeof __upgrade !== "function") return JSON.stringify({ ok: false, error: ' + text('noFunction') + ' });',
        'try {',
        '  var __result = __upgrade(' + Number(fromVersion) + ', JSON.parse(' + JSON.stringify(String(itemJson)) + '));',
        '  if (__result && typeof __result.then === "function") return JSON.stringify({ ok: false, error: ' + text('returnedPromise') + ' });',
        '  var __json = JSON.stringify(__result);',
        '  if (typeof __json !== "string") return JSON.stringify({ ok: false, error: ' + text('moduleReturnedNothing') + ' });',
        '  return JSON.stringify({ ok: true, item: __json });',
        '} catch (error) {',
        '  var __message = "";',
        '  try { __message = String(error && error.message || error) } catch (again) {}',
        '  return JSON.stringify({ ok: false, error: ' + withReason('threw', '__message') + ' });',
        '}',
      ].join('\n'),
    '})()',
  ].join('\n')
}

type UpgradeReply = { ok: true; item?: string; exports?: boolean } | { ok: false; error: string }

class Ended extends Error {}

async function runIsolated(data: { body: string; mode: 'run' | 'probe'; fromVersion: number; itemJson: string; timeoutMs: number }): Promise<UpgradeReply> {
  const tooLong = englishT('extensions:upgrades.tooLong', { seconds: Math.max(1, Math.round(data.timeoutMs / 1000)) })
  const program = upgradeProgram(data.body, data.mode, data.fromVersion, data.itemJson)
  let result
  try {
    result = await runInSandbox({
      key: 'upgrade:' + createHash('sha256').update(data.body).digest('hex'),
      // The context's own bound stops a loop; this one stops a sandbox that doesn't answer at all.
      timeoutMs: data.timeoutMs + 2000,
      label: `upgrade:${data.fromVersion}`,
      job: { kind: 'script', program, filename: 'upgrade.js', timeout: data.timeoutMs },
      errors: { timeout: () => new Ended(tooLong), stopped: () => new Ended(englishT('extensions:upgrades.stopped')), outOfMemory: () => new Ended(englishT('extensions:upgrades.outOfMemory')) },
    })
  } catch (error) {
    return { ok: false, error: error instanceof Ended ? error.message : englishT('extensions:upgrades.couldNotStart', { reason: error instanceof Error ? error.message : String(error) }) }
  }
  if (!result.ok) return { ok: false, error: englishT('extensions:upgrades.failed', { reason: result.message }) }
  try {
    const parsed: unknown = typeof result.value === 'string' ? JSON.parse(result.value) : null
    if (parsed && typeof parsed === 'object' && typeof (parsed as { ok?: unknown }).ok === 'boolean') {
      const reply = parsed as UpgradeReply
      return reply.ok === false && reply.error === 'timed-out' ? { ok: false, error: tooLong } : reply
    }
  } catch { /* falls through */ }
  return { ok: false, error: englishT('extensions:upgrades.returnedNothing') }
}

/** One format step: `upgrade(fromVersion, item)` → the item for `fromVersion + 1`, as plain JSON data. */
export async function runUpgradeStep(source: string, fromVersion: number, item: UpgradeItem, timeoutMs: number = UPGRADE_STEP_TIMEOUT_MS): Promise<UpgradeStepResult> {
  const reply = await runIsolated({ body: upgradeModuleBody(source), mode: 'run', fromVersion, itemJson: JSON.stringify(item), timeoutMs })
  if (!reply.ok) return reply
  try { return { ok: true, item: JSON.parse(reply.item ?? 'null') as unknown } } catch { return { ok: false, error: englishT('extensions:upgradeResult.notJson') } }
}

/** Whether module text exports a function named `upgrade` (the manifest check, REQ-006). */
export async function upgradeModuleExports(source: string): Promise<boolean> {
  const reply = await runIsolated({ body: upgradeModuleBody(source), mode: 'probe', fromVersion: 0, itemJson: 'null', timeoutMs: 5000 })
  return reply.ok && reply.exports === true
}
