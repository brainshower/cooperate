#!/usr/bin/env node
// CoOperate-owned SDK entry. Staged beside Pi's dist/index.js; upstream files
// remain untouched. Keep CLI/session/resource behavior covered by RPC tests.
import path from 'node:path'
import process from 'node:process'
import console from 'node:console'
import { takeOverStdout, writeRawStdout } from './core/output-guard.js'
import { createCredentialBridge, createChildCredentialRelay, childCredentialStore } from './cooperate-credentials.mjs'
import { ModelRuntime, SessionManager, SettingsManager, createAgentSessionRuntime, createAgentSessionServices, createAgentSessionFromServices, runRpcMode, runPrintMode } from './index.js'
import { parseArgs } from './cli/args.js'
import { createSessionManager } from './main.js'
import { resolveCliModel, resolveModelScope } from './core/model-resolver.js'
import { ProjectTrustStore, hasTrustRequiringProjectResources } from './core/trust-manager.js'
import { resolveProjectTrusted } from './core/project-trust.js'
import { createProjectTrustContext } from './cli/project-trust.js'
import { applyHttpProxySettings, configureHttpDispatcher } from './core/http-dispatcher.js'

// The registry's env prefix. Staging this file (scripts/build-pi-tarball.mjs,
// the pi test harness) fills the token from resources/brand/brand.json.
const ENV_PREFIX = '{{brand.pinned.envPrefix}}'
const AUTH_TOKEN = `${ENV_PREFIX}AUTH_TOKEN`
const AUTH_PARENT = `${ENV_PREFIX}AUTH_PARENT`
const AUTH_PARENT_TOKEN = `${ENV_PREFIX}AUTH_PARENT_TOKEN`
const AUTH_VERSION = `${ENV_PREFIX}AUTH_VERSION`

async function main() {
  takeOverStdout()
  if (ENV_PREFIX.startsWith('{{')) throw new Error('Unstaged agent launcher: the env prefix token was not filled')
  if (process.env[AUTH_VERSION] !== '1') throw new Error('Incompatible CoOperate credential broker; update the runtime')
  let credentials
  let currentModelRuntime
  let refreshPending = false
  if (process.env[AUTH_PARENT]) {
    credentials = childCredentialStore(process.env[AUTH_PARENT], process.env[AUTH_PARENT_TOKEN])
  } else {
    const bridge = createCredentialBridge(process.stdin, { write: writeRawStdout }, process.env[AUTH_TOKEN])
    credentials = bridge.credentials
    bridge.onChange(async () => {
      if (currentModelRuntime) await currentModelRuntime.refresh({ allowNetwork: false, signal: globalThis.AbortSignal.timeout(30_000) })
      else refreshPending = true
    })
    Object.defineProperty(process, 'stdin', { value: bridge.commands })
    const relay = await createChildCredentialRelay(credentials)
    process.env[AUTH_PARENT] = relay.url
    process.env[AUTH_PARENT_TOKEN] = relay.token
  }
  delete process.env[AUTH_TOKEN]
  process.env.PI_CODING_AGENT = 'true'
  process.env.AI_AGENT = 'pi'
  const parsed = parseArgs(process.argv.slice(2))
  const invalid = parsed.diagnostics.filter(item => item.type === 'error')
  if (invalid.length) throw new Error(invalid.map(item => item.message).join('\n'))
  if (parsed.apiKey) throw new Error('Manage API keys in CoOperate Settings')
  const initialCwd = process.cwd()
  const agentDir = process.env.PI_CODING_AGENT_DIR
  if (!agentDir) throw new Error('CoOperate agent directory is required')
  const bootstrap = SettingsManager.create(initialCwd, agentDir, { projectTrusted: false })
  applyHttpProxySettings(bootstrap.getGlobalSettings().httpProxy)
  configureHttpDispatcher()
  const sessionDir = parsed.sessionDir ?? process.env.PI_SESSION_DIR ?? bootstrap.getSessionDir()
  // CoOperate already validated the selected workspace or worktree. Pi's
  // historical session header can still name another, writable checkout.
  const sessionManager = parsed.session && path.isAbsolute(parsed.session) && !parsed.noSession
    ? SessionManager.open(parsed.session, sessionDir, initialCwd)
    : await createSessionManager(parsed, initialCwd, sessionDir, bootstrap)
  if (parsed.name) sessionManager.appendSessionInfo(parsed.name)
  const trustStore = new ProjectTrustStore(agentDir)
  const paths = items => items?.map(item => path.resolve(initialCwd, item))
  const createRuntime = async ({ cwd, agentDir, sessionManager, sessionStartEvent, projectTrustContext }) => {
    const needsTrust = parsed.projectTrustOverride === undefined && hasTrustRequiringProjectResources(cwd)
    const settingsManager = SettingsManager.create(cwd, agentDir, { projectTrusted: parsed.projectTrustOverride ?? !needsTrust })
    const modelRuntime = await ModelRuntime.create({
      credentials,
      modelsPath: path.join(agentDir, 'models.json'),
      signal: globalThis.AbortSignal.timeout(30_000),
    })
    currentModelRuntime = modelRuntime
    if (refreshPending) {
      refreshPending = false
      await modelRuntime.refresh({ allowNetwork: false, signal: globalThis.AbortSignal.timeout(30_000) })
    }
    const services = await createAgentSessionServices({
      cwd, agentDir, settingsManager, modelRuntime,
      extensionFlagValues: parsed.unknownFlags,
      resourceLoaderReloadOptions: needsTrust ? {
        resolveProjectTrust: ({ extensionsResult }) => resolveProjectTrusted({
          cwd, trustStore, extensionsResult,
          defaultProjectTrust: bootstrap.getDefaultProjectTrust(),
          projectTrustContext: projectTrustContext ?? createProjectTrustContext({ cwd, mode: 'rpc', settingsManager: bootstrap, hasUI: false }),
        }),
      } : undefined,
      resourceLoaderOptions: {
        additionalExtensionPaths: paths(parsed.extensions),
        additionalSkillPaths: paths(parsed.skills),
        additionalPromptTemplatePaths: paths(parsed.promptTemplates),
        additionalThemePaths: paths(parsed.themes),
        noExtensions: parsed.noExtensions, noSkills: parsed.noSkills,
        noPromptTemplates: parsed.noPromptTemplates, noThemes: parsed.noThemes,
        noContextFiles: parsed.noContextFiles,
        systemPrompt: parsed.systemPrompt, appendSystemPrompt: parsed.appendSystemPrompt,
      },
    })
    const modelPatterns = parsed.models ?? settingsManager.getEnabledModels()
    const scopedModels = modelPatterns?.length ? await resolveModelScope(modelPatterns, modelRuntime, { signal: globalThis.AbortSignal.timeout(30_000) }) : []
    const resolved = parsed.model ? resolveCliModel({ cliProvider: parsed.provider, cliModel: parsed.model, cliThinking: parsed.thinking, modelRuntime }) : {}
    if (resolved.error) throw new Error(resolved.error)
    const created = await createAgentSessionFromServices({
      services, sessionManager, sessionStartEvent,
      model: resolved.model ?? (sessionManager.buildSessionContext().messages.length ? undefined : scopedModels[0]?.model),
      thinkingLevel: parsed.thinking ?? resolved.thinkingLevel ?? scopedModels[0]?.thinkingLevel,
      scopedModels: scopedModels.length ? scopedModels : undefined,
      tools: parsed.tools, excludeTools: parsed.excludeTools,
      noTools: parsed.noTools ? 'all' : parsed.noBuiltinTools ? 'builtin' : undefined,
    })
    return { ...created, services, diagnostics: services.diagnostics }
  }
  const runtime = await createAgentSessionRuntime(createRuntime, { cwd: sessionManager.getCwd(), agentDir, sessionManager })
  applyHttpProxySettings(runtime.services.settingsManager.getGlobalSettings().httpProxy)
  configureHttpDispatcher(runtime.services.settingsManager.getHttpIdleTimeoutMs())
  if (parsed.mode === 'rpc') await runRpcMode(runtime)
  else {
    const exitCode = await runPrintMode(runtime, { mode: parsed.mode === 'json' ? 'json' : 'text', messages: parsed.messages })
    process.exit(exitCode)
  }
}
main().catch(error => {
  // Startup errors must not dump credential-bearing objects or provider bodies.
  console.error('CoOperate agent startup failed:', error instanceof Error ? error.message : 'Unknown error')
  process.exit(1)
})
