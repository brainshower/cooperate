import * as piSdk from '@earendil-works/pi-coding-agent'
import type { ExtensionAPI, ExtensionContext } from '@earendil-works/pi-coding-agent'
import { createHash } from 'node:crypto'
import { Type } from 'typebox'
import { performance } from 'node:perf_hooks'
import { ENV_NAMES } from '../../../shared/processEnvNames'

export const SHELL_CAPTURE_PI_VERSION = '0.87.1'
export const SHELL_CAPTURE_STATUS_KEY = 'journal:shell-capture:v1'
const GUIDANCE_STATUS_KEY = 'journal:guidance:v1'

type ShellOutcome = 'success' | 'failure' | 'timeout' | 'aborted' | 'execution-error'
interface ShellResult { exitCode: number | null; outcome: ShellOutcome; ms: number }
interface ShellSettings { commandPrefix?: string; shellPath?: string }

export function shellErrorOutcome(error: unknown): 'aborted' | 'timeout' | 'execution-error' {
  const message = error instanceof Error ? error.message : ''
  return message === 'aborted' ? 'aborted' : message.startsWith('timeout:') ? 'timeout' : 'execution-error'
}

type ShellSdk = Partial<Pick<typeof piSdk, 'VERSION' | 'createBashToolDefinition' | 'createLocalBashOperations' | 'SettingsManager' | 'getAgentDir'>>

export function registerShellCapture(pi: ExtensionAPI, sdk: ShellSdk): void {
  let previousGuidanceHash: string | undefined
  const reportGuidance = (ctx: ExtensionContext, currentPrompt?: string) => {
    try {
      if (typeof pi.getActiveTools !== 'function' || typeof pi.getAllTools !== 'function') return
      const systemPrompt = currentPrompt ?? ctx.getSystemPrompt?.()
      if (typeof systemPrompt !== 'string') return
      const active = new Set(pi.getActiveTools())
      const definitions = pi.getAllTools().filter(tool => active.has(tool.name)).sort((a, b) => a.name.localeCompare(b.name))
      const hash = createHash('sha256').update(JSON.stringify({ systemPrompt, definitions })).digest('hex')
      if (hash === previousGuidanceHash) return
      previousGuidanceHash = hash
      ctx.ui.setStatus(GUIDANCE_STATUS_KEY, hash)
    } catch { /* Capture must leave Pi's tool and prompt lifecycle alone. */ }
  }
  if (typeof pi.getActiveTools === 'function' && typeof pi.getAllTools === 'function') {
    pi.on('before_agent_start', (event, ctx) => { reportGuidance(ctx, event.systemPrompt) })
  }

  const { VERSION, createBashToolDefinition, createLocalBashOperations, SettingsManager, getAgentDir } = sdk
  const supported = VERSION === SHELL_CAPTURE_PI_VERSION && typeof createBashToolDefinition === 'function' &&
    typeof createLocalBashOperations === 'function' && typeof getAgentDir === 'function' &&
    typeof SettingsManager?.create === 'function'
  let shell: ShellSettings | undefined
  function readSettings(ctx: ExtensionContext): ShellSettings {
    const settings = SettingsManager!.create(ctx.cwd, getAgentDir!(), { projectTrusted: ctx.isProjectTrusted() })
    return { commandPrefix: settings.getShellCommandPrefix(), shellPath: settings.getShellPath() }
  }
  pi.on('session_start', (_event, ctx) => {
    if (supported) shell = readSettings(ctx)
    ctx.ui.setStatus(SHELL_CAPTURE_STATUS_KEY, JSON.stringify({
      pi: VERSION ?? 'unknown', shellCapture: supported ? 'available' : 'unavailable'
    }))
    reportGuidance(ctx)
  })
  if (!supported) return

  const results = new Map<string, ShellResult>()
  const bash = createBashToolDefinition(process.cwd())
  pi.registerTool({
    ...bash,
    // The work box shows this description as the step line ("Committed and pushed the notes"). It is optional,
    // so a call without one still runs.
    parameters: Type.Object({
      ...bash.parameters.properties,
      description: Type.Optional(Type.String({ description: 'A few words on what the command does, starting with a verb in command form, e.g. "Commit and push the notes".' }))
    }),
    promptGuidelines: [...bash.promptGuidelines ?? [],
      'Give every bash command a short description of what it does, a few words starting with a verb in command form ("Run the unit tests", "Commit and push the notes"). The person sees it instead of the command.'],
    async execute(toolCallId, input, signal, onUpdate, ctx) {
      shell ??= readSettings(ctx)
      const local = createLocalBashOperations({ shellPath: shell.shellPath })
      const tool = createBashToolDefinition(ctx.cwd, {
        commandPrefix: shell.commandPrefix,
        operations: {
          async exec(command, cwd, options) {
            const started = performance.now()
            const record = (exitCode: number | null, outcome: ShellOutcome) =>
              results.set(toolCallId, { exitCode, outcome, ms: Math.round(performance.now() - started) })
            try {
              const result = await local.exec(command, cwd, {
                ...options, env: { ...options.env, [ENV_NAMES.TOOL_CALL_ID]: toolCallId }
              })
              record(result.exitCode, result.exitCode === 0 ? 'success' : 'failure')
              return result
            } catch (error) {
              record(null, shellErrorOutcome(error))
              throw error
            }
          }
        }
      })
      return tool.execute(toolCallId, input, signal, onUpdate, ctx)
    }
  })

  pi.on('tool_result', event => {
    if (event.toolName !== 'bash') return
    const shell = results.get(event.toolCallId)
    results.delete(event.toolCallId)
    if (shell) {
      const previous = event.details && typeof event.details === 'object' ? event.details : {}
      return { details: { ...previous, shell } }
    }
  })
}

export default function shellCapture(pi: ExtensionAPI): void {
  registerShellCapture(pi, piSdk)
}
