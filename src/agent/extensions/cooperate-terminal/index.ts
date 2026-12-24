import { completeToolFailure, isToolFailure, throwToolFailure, toolFailure, toolFailureFromError } from '../../../shared/toolFailure'
import { cliText } from '../../../shared/i18n/cliText'
export { activityTemplates } from './activity'
import { BRAND } from '../../../shared/brand'
import { ENV_NAMES } from '../../../shared/processEnvNames'
import type { ExtensionAPI } from '@earendil-works/pi-coding-agent'
import { Type } from 'typebox'

type Panel = { panelId: string; type: string; name?: string | null; title?: string; foregroundApp?: string | null; creatorActorId?: string }
type Result = Record<string, unknown>

/** A single CLI call (no chaining), and the CLI's terminal input verbs. */
const CLI_WORD = BRAND.pinned.cliCommand.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
const CLI_CALL = new RegExp(String.raw`^${CLI_WORD}\s+[^;&|\`\n$]+$`)
const CLI_TERMINAL_INPUT = new RegExp(String.raw`^${CLI_WORD}\s+terminal\s+(type|press)\b`, 'i')

/** Phase 12 D2: the canvas terminal protocol, moved out of SYSTEM.md. */
export const TERMINAL_TOOL_NAMES = ['terminal_list', 'terminal_select', 'terminal_clear_target', 'terminal_read', 'terminal_acquire', 'terminal_release', 'terminal_type', 'terminal_press']
export const TERMINAL_SECTION = [
  '## Terminals',
  '',
  'Canvas terminals are shells the user can see. To work in one:',
  '',
  '- Find it with `terminal_list` and select it with `terminal_select` by its canonical panel ID. Ask if the reference could mean several terminals. The panel\'s editable name is separate from the app detected running in it.',
  '- Keep the last discussed terminal selected across turns until the user redirects you, clears the target, or it closes.',
  '- Call `terminal_read` before input, and send text to the prompt actually shown there: the current shell, Claude Code, Codex, or another interactive app. If the prompt is unclear or conflicts with what the user described, ask rather than guessing or launching another app.',
  '- Call `terminal_acquire` before the first write to an existing terminal. For an unclaimed or human-owned terminal it asks the human, then gives you exclusive ownership. After approval or a human takeover, read again before typing; never queue input while waiting.',
  '- Type with `terminal_type` and `terminal_press`, then call `terminal_read` to check the result.',
  '- `terminal_release` gives up ownership but keeps the terminal selected. Later input needs `terminal_acquire` and a new read.',
  `- While a terminal is selected for the task, private \`bash\` may carry a ${BRAND.name} CLI call but must not run the task command itself, so the user sees the work in the terminal.`,
].join('\n')

export default function (pi: ExtensionAPI) {
  let selected: Panel | null = null
  let screenRead = false
  const persist = () => pi.appendEntry('cate-terminal-state', selected)
  pi.on('session_start', async (_event, ctx) => {
    const entry = ctx.sessionManager.getEntries().filter(e => e.type === 'custom' && e.customType === 'cate-terminal-state').at(-1)
    if (entry?.type === 'custom') selected = entry.data as Panel | null
    screenRead = false
  })
  pi.on('before_agent_start', async (event) => {
    screenRead = false
    const active = new Set(pi.getActiveTools())
    if (!TERMINAL_TOOL_NAMES.some(name => active.has(name))) return
    return { systemPrompt: `${event.systemPrompt}\n\n${TERMINAL_SECTION}` }
  })

  async function call(method: string, args: Record<string, unknown> = {}, signal?: AbortSignal): Promise<unknown> {
    const api = process.env[ENV_NAMES.API]; const token = process.env[ENV_NAMES.TOKEN]
    if (!api || !token) throwToolFailure(toolFailure('no-actor', cliText('agentExtensions.hostUnavailable')))
    const response = await fetch(api, { method: 'POST', headers: {
      Authorization: `Bearer ${token}`, 'Content-Type': 'application/json',
    }, body: JSON.stringify({ method, args }), signal })
    if (!response.ok) throwToolFailure(toolFailure('host-unavailable', cliText('packTerminal.hostHttpStatus', { appName: String(BRAND.name), status: String(response.status) }), { status: response.status }))
    const envelope = await response.json() as { result?: unknown }
    return envelope.result ?? envelope
  }

  // A refused or failed call is thrown, so Pi records it as failed: a returned
  // `isError` is ignored by Pi, and the thread would draw the call as a success
  // while a voice repeat guard skipped the identical retry (Voice REQ-029 c3,
  // INV-11; GAP-036). The thrown text is the same JSON the model saw before.
  // Every failure is the one shape (24c REQ-071), named by the tool that failed.
  class ToolFailure extends Error {}
  function report(value: unknown, error = false, action = 'terminal'): { content: { type: 'text'; text: string }[]; details: unknown } {
    if (error) {
      const completed = completeToolFailure(isToolFailure(value) ? value : { ...(value as Result), ok: false }, { action, fallbackMessage: cliText('toolFailure.failed', { action }) })
      // `action` names the tool; the step the descriptor named, if another, stays as `step`.
      throw new ToolFailure(JSON.stringify({ ...completed, action, ...(completed.action !== action ? { step: completed.action } : {}) }))
    }
    return { content: [{ type: 'text' as const, text: JSON.stringify(value) }], details: value }
  }
  function failure(error: unknown, action: string): never {
    if (error instanceof ToolFailure) throw error
    throw new ToolFailure(JSON.stringify(toolFailureFromError(error, { action, fallbackCode: 'terminal-failed', fallbackMessage: cliText('toolFailure.failed', { action }) })))
  }
  function denied(value: unknown): boolean { return !!value && typeof value === 'object' && ('error' in value || ('ok' in value && (value as Result).ok === false)) }
  async function terminals(signal?: AbortSignal): Promise<Panel[]> {
    const rows = await call('cate.panel.list', {}, signal)
    if (!Array.isArray(rows)) throwToolFailure(completeToolFailure(rows, { fallbackCode: 'panel-list-failed', fallbackMessage: cliText('packTerminal.panelListFailed', { detail: '' }).trim() }))
    return rows.filter((row): row is Panel => !!row && row.type === 'terminal' && typeof row.panelId === 'string')
  }
  async function target(signal?: AbortSignal): Promise<Panel> {
    if (!selected) throwToolFailure(toolFailure('no-terminal-selected', cliText('packTerminal.chooseTerminal')))
    const panel = (await terminals(signal)).find(row => row.panelId === selected!.panelId)
    if (!panel) { const closed = selected.panelId; selected = null; persist(); screenRead = false; throwToolFailure(toolFailure('terminal-closed', cliText('packTerminal.selectedClosed'), { panelId: closed })) }
    selected = panel
    return panel
  }
  function descriptor(panel: Panel, result: unknown, action: string) {
    const body = result && typeof result === 'object' ? result as Result : { result }
    return { action, panelId: panel.panelId, panelName: panel.name ?? panel.title ?? 'Terminal', foregroundApp: body.foregroundApp ?? panel.foregroundApp ?? null, ...body }
  }

  pi.registerTool({ name: 'terminal_list', label: cliText('packTerminal.listLabel'), description: 'List visible canvas terminals with canonical IDs, names, foreground apps, and owners. Resolve ambiguous references before selecting.', parameters: Type.Object({}),
    async execute(_id, _params, signal) { try { return report({ terminals: await terminals(signal), selectedPanelId: selected?.panelId ?? null }) } catch (error) { return failure(error, 'terminal_list') } },
  })
  pi.registerTool({ name: 'terminal_select', label: cliText('packTerminal.selectLabel'), description: 'Select one visible terminal by its canonical panel ID. Keep using it across turns until the user redirects you, clears the target, or it closes.', parameters: Type.Object({ panelId: Type.String() }),
    async execute(_id, params, signal) { try {
      const listed = await terminals(signal)
      const panel = listed.find(row => row.panelId === params.panelId)
      // An unknown ID lists the terminals there are to pick from (REQ-071 AC3).
      if (!panel) return report(toolFailure('no-such-terminal', cliText('packTerminal.canonicalId'), { accepted: listed.map(row => ({ panelId: row.panelId, ...(row.name ? { name: row.name } : {}) })) }), true, 'terminal_select')
      const result = await call('cate.panel.target.set', { panelId: panel.panelId }, signal)
      if (denied(result)) return report(result, true, 'terminal_select')
      selected = panel; screenRead = false
      persist()
      return report(descriptor(panel, { ok: true }, 'selected'))
    } catch (error) { return failure(error, 'terminal_select') } },
  })
  pi.registerTool({ name: 'terminal_clear_target', label: cliText('packTerminal.clearLabel'), description: 'Clear the selected terminal when the user redirects you away from it.', parameters: Type.Object({}),
    async execute(_id, _params, signal) { try { const prior = selected; const result = await call('cate.panel.target.clear', {}, signal); if (denied(result)) return report(result, true, 'terminal_clear_target'); selected = null; persist(); screenRead = false; return report({ ok: true, panelId: prior?.panelId ?? null }) } catch (error) { return failure(error, 'terminal_clear_target') } },
  })
  pi.registerTool({ name: 'terminal_read', label: cliText('packTerminal.readLabel'), description: 'Read the selected canvas terminal screen. Check its actual prompt and detected foreground app before input. If the prompt is unclear or differs from the user description, ask.', parameters: Type.Object({}),
    async execute(_id, _params, signal) { try { const panel = await target(signal); const result = await call('cate.terminal.read', { panelId: panel.panelId }, signal); screenRead = !denied(result); return report(descriptor(panel, result, 'read'), denied(result), 'terminal_read') } catch (error) { return failure(error, 'terminal_read') } },
  })
  pi.registerTool({ name: 'terminal_acquire', label: cliText('packTerminal.requestLabel'), description: 'Acquire exclusive ownership before writing. Existing unclaimed or human-owned terminals require human approval. Approval transfers the claim but never queues input; read the screen again afterward.', parameters: Type.Object({ narrative: Type.String() }),
    async execute(_id, params, signal) { try {
      const panel = await target(signal)
      if (!params.narrative.trim()) return report(toolFailure('narrative-required', cliText('packTerminal.requestNarrative'), { panelId: panel.panelId }), true, 'terminal_acquire')
      const claims = await call('cate.panel.claims', {}, signal)
      if (!Array.isArray(claims)) return report(claims, true, 'terminal_acquire')
      const own = claims.find((row: Result) => row.panelId === panel.panelId && !row.owner)
      if (own) return report(descriptor(panel, { ok: true, owner: 'self' }, 'owned'))
      screenRead = false
      const claimed = await call('cate.panel.claim', { panelId: panel.panelId }, signal)
      if (!denied(claimed)) return report(descriptor(panel, claimed, 'claimed'))
      const code = (claimed as Result).code
      if (code !== 'terminal-claim-approval-required' && code !== 'claim-held-by-human') return report(descriptor(panel, claimed, 'claim denied'), true, 'terminal_acquire')
      const request = await call('cate.panel.requestClaim', { panelId: panel.panelId, narrative: params.narrative }, signal)
      return report(descriptor(panel, request, 'ownership requested'), denied(request), 'terminal_acquire')
    } catch (error) { return failure(error, 'terminal_acquire') } },
  })
  pi.registerTool({ name: 'terminal_release', label: cliText('packTerminal.releaseLabel'), description: 'Release your exclusive claim on the selected terminal. Keep it selected for reference; request ownership and read again before any later input.', parameters: Type.Object({}),
    async execute(_id, _params, signal) { try {
      const panel = await target(signal)
      const result = await call('cate.panel.release', { panelId: panel.panelId }, signal)
      screenRead = false
      return report(descriptor(panel, result, 'released'), denied(result), 'terminal_release')
    } catch (error) { return failure(error, 'terminal_release') } },
  })
  for (const [name, method, field] of [['terminal_type', 'cate.terminal.type', 'text'], ['terminal_press', 'cate.terminal.press', 'key']] as const) {
    pi.registerTool({ name, label: name === 'terminal_type' ? cliText('packTerminal.typeLabel') : cliText('packTerminal.pressLabel'),
      description: `Send ${field} to the selected canvas terminal's current prompt. Requires a fresh terminal_read after selection or ownership request; this never runs a private shell command.${field === 'key' ? ' Keys: enter, tab, escape, backspace, space, arrows (up, down, left, right), pageup, pagedown, home, end, and ctrl-<letter> (Ctrl+C, CTRL_C and ^C also work).' : ''}`,
      parameters: Type.Object({ [field]: Type.String() }),
      async execute(_id, params, signal) { try {
        const panel = await target(signal)
        if (!screenRead) return report(descriptor(panel, toolFailure('read-required', cliText('packTerminal.readAfterSelection')), name), true, name)
        const result = await call(method, { panelId: panel.panelId, [field]: params[field] }, signal)
        if (denied(result)) screenRead = false
        return report(descriptor(panel, result, name), denied(result), name)
      } catch (error) { return failure(error, name) } },
    })
  }

  pi.on('tool_call', async event => {
    if (!selected || !['bash', 'shell', 'powershell'].includes(event.toolName.toLowerCase())) return
    const command = String((event.input as { command?: unknown } | undefined)?.command ?? '').trim()
    if (CLI_CALL.test(command) && !CLI_TERMINAL_INPUT.test(command)) return
    return { block: true, reason: cliText('packTerminal.selected', { terminal: String(selected.name ?? selected.title ?? selected.panelId), name: String(BRAND.name) }) }
  })
}
