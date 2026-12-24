import { readdir, readFile } from 'node:fs/promises'
import path from 'node:path'
import { bundledAddonName } from '../../shared/bundledNames'

// These bundled extensions (by slug; installed as <addonPrefix><slug>) are stateless, host-owned, or persist their state
// in the Pi session. Arbitrary user extensions have no suspension contract.
// A new bundled extension must be added here or to SLEEP_UNAUDITED_EXTENSIONS;
// sleepConfiguration.test.ts fails until it is.
export const SLEEP_SAFE_EXTENSIONS = new Set(['plan-mode', 'canvas-mode', 'file-observation', 'shell-capture', 'ask-user', 'lock',
  'map', 'kanban', 'team', 'agent-wait', 'browser', 'workspace', 'terminal',
  'orchestrator', 'tools', 'skills-reload', 'artifact', 'data', 'extensions', 'media', 'pptx'].map(bundledAddonName))
/** Bundled, but not audited for sleep: a chat that loads one stays awake. */
export const SLEEP_UNAUDITED_EXTENSIONS = new Set(['voice', 'skills-check'].map(bundledAddonName))

async function entries(dir: string): Promise<string[]> {
  // Dotfiles (.DS_Store and the like) are not extensions.
  try { return (await readdir(dir)).filter(name => !name.startsWith('.')) }
  catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return []; throw error }
}
async function settings(file: string): Promise<Record<string, unknown>> {
  try { return JSON.parse(await readFile(file, 'utf8')) }
  catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return {}; throw error }
}

/** Why this chat's process cannot be released while idle, or null when it can.
 * Snapshot at launch: removing a custom extension later cannot make its live
 * closure safe to discard. Remote hosts remain excluded pending host validation. */
export async function sleepUnsupportedReason(cwd: string, agentDir: string, alsoAllowed: readonly string[] = []): Promise<string | null> {
  try {
    for (const name of await entries(path.join(agentDir, 'extensions'))) {
      if (!SLEEP_SAFE_EXTENSIONS.has(name) && !alsoAllowed.includes(name)) return `extension ${name} is not known to survive a restart`
    }
    if ((await entries(path.join(cwd, '.pi', 'extensions'))).length) return 'the project has its own Pi extensions'
    for (const file of [path.join(agentDir, 'settings.json'), path.join(cwd, '.pi', 'settings.json')]) {
      const config = await settings(file)
      if (!config || typeof config !== 'object') return `${path.basename(file)} is not an object`
      if (Array.isArray(config.extensions) && config.extensions.length) return 'settings list extra extensions'
      const packages = Array.isArray(config.packages) ? config.packages : []
      if (packages.length) {
        const first = packages[0]
        const source = typeof first === 'string' ? first : first?.source
        return `package ${String(source)} is not known to survive a restart`
      }
    }
    return null
  } catch (error) { return `its configuration could not be read (${error instanceof Error ? error.message : String(error)})` }
}

export async function sleepConfigurationSupported(cwd: string, agentDir: string, alsoAllowed: readonly string[] = []): Promise<boolean> {
  return await sleepUnsupportedReason(cwd, agentDir, alsoAllowed) === null
}
