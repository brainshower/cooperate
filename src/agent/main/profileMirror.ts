import { englishT } from '../../shared/i18n'
import { applyBrandTokens } from '../../shared/brand'
import fs from 'node:fs/promises'
import path from 'node:path'
import { parse } from 'yaml'
import type { Runtime } from '../../main/runtime/types'
import { KeyedLock } from '../../main/keyedLock'
import { LOCAL_RUNTIME_ID } from '../../shared/runtimeLocator'
import { profileFolder } from './profileSeed'
import { PROJECT_DIR, AGENT_DIR } from '../../shared/brandFolders'

export interface ProfileRole {
  name: string
  description: string
}

export interface SpawnRole extends ProfileRole {
  /** Compatibility defaults for external callers; never Pi's legacy tools key. */
  tools: string[]
  spawnTools?: string[]
  grants: Array<'spawn'>
  model?: string
  host?: 'pi' | 'terminal'
  command?: string
  lifetime?: 'one-shot' | 'persistent'
  operationalRules: string
  defaultPersona: string
}

function roleError(code: 'bad-args' | 'no-such-role', message: string): Error & { code: string } {
  return Object.assign(new Error(message), { code })
}

/** Parse only the role's declared permissions; persona text is never metadata. */
export function parseSpawnRole(content: string): SpawnRole {
  const text = content.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n')
  const header = /^---\n([\s\S]*?)\n---(?:\n|$)/.exec(text)
  if (!header) throw roleError('bad-args', englishT('agent:roleDefinition.frontmatterRequired'))
  let metadata: Record<string, unknown>
  try { metadata = parse(header[1]) }
  catch { throw roleError('bad-args', englishT('agent:roleDefinition.invalidYaml')) }
  if (!metadata || typeof metadata.name !== 'string' || typeof metadata.description !== 'string') {
    throw roleError('bad-args', englishT('agent:roleDefinition.nameAndDescriptionRequired'))
  }
  const list = (key: string): string[] => {
    const value = metadata[key]
    if (value === undefined) return []
    const items = typeof value === 'string' ? value.split(',').map(item => item.trim()).filter(Boolean) : value
    if (!Array.isArray(items) || items.some(item => typeof item !== 'string' || !item.trim())) {
      throw roleError('bad-args', englishT('agent:roleDefinition.listOfNames', { field: String(key) }))
    }
    return items
  }
  const spawnTools = metadata.spawnTools === undefined ? undefined : list('spawnTools')
  const grants = list('grants')
  if (grants.some(grant => grant !== 'spawn')) throw roleError('bad-args', englishT('agent:roleDefinition.spawnGrantOnly'))
  for (const key of ['model', 'command']) {
    if (metadata[key] !== undefined && (typeof metadata[key] !== 'string' || !metadata[key].trim())) {
      throw roleError('bad-args', englishT('agent:roleDefinition.nonemptyText', { field: String(key) }))
    }
  }
  if (metadata.host !== undefined && metadata.host !== 'pi' && metadata.host !== 'terminal') {
    throw roleError('bad-args', englishT('agent:roleDefinition.validHost'))
  }
  if (metadata.lifetime !== undefined && metadata.lifetime !== 'one-shot' && metadata.lifetime !== 'persistent') {
    throw roleError('bad-args', englishT('agent:roleDefinition.validLifetime'))
  }
  const body = text.slice(header[0].length)
  const heading = /^## Default persona[\t ]*(?:\n|$)/m.exec(body)
  return {
    name: metadata.name, description: metadata.description,
    tools: [...(spawnTools ?? list('externalSpawnTools'))], spawnTools, grants: grants as Array<'spawn'>,
    ...(metadata.model !== undefined ? { model: metadata.model as string } : {}),
    ...(metadata.command !== undefined ? { command: metadata.command as string } : {}),
    ...(metadata.host !== undefined ? { host: metadata.host as SpawnRole['host'] } : {}),
    ...(metadata.lifetime !== undefined ? { lifetime: metadata.lifetime as SpawnRole['lifetime'] } : {}),
    operationalRules: heading ? body.slice(0, heading.index) : body,
    defaultPersona: heading ? body.slice(heading.index + heading[0].length) : '',
  }
}

/** REQ-030: the role has the last word even with a supplied disposition. */
export function assembleRolePrompt(role: Pick<SpawnRole, 'operationalRules' | 'defaultPersona'>, persona?: string): string {
  return ['Your goal is set by the agent that spawned you; you must not try to change it. Ask the user only through ask_user.', role.operationalRules, persona ?? role.defaultPersona, role.operationalRules].filter(Boolean).join('\n\n')
}

/** Read the hosting runtime's editable mirror on every spawn, without caching. */
export async function resolveSpawnRole(runtime: Runtime, cwd: string, name: string): Promise<SpawnRole> {
  if (!name || name === '.' || name === '..' || /[\\/\0]/.test(name)) {
    throw roleError('no-such-role', englishT('agent:roleDefinition.roleMissing'))
  }
  const join = runtime.id === LOCAL_RUNTIME_ID ? path.join : path.posix.join
  let content: string
  try { content = await runtime.file.readFile(join(cwd, PROJECT_DIR, AGENT_DIR, 'agents', `${name}.md`)) }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT' || String(error).includes('ENOENT')) {
      throw roleError('no-such-role', englishT('agent:roleDefinition.namedRoleMissing', { role: String(name) }))
    }
    throw error
  }
  const role = parseSpawnRole(content)
  if (role.name !== name) throw roleError('no-such-role', englishT('agent:roleDefinition.namedRoleMissing', { role: String(name) }))
  return role
}

const mirrors = new KeyedLock()

async function readRoleFiles(profile: string): Promise<Array<{ file: string; content: string }>> {
  const dir = path.join(profile, 'agents')
  let entries
  try { entries = await fs.readdir(dir, { withFileTypes: true }) }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return []
    throw error
  }
  const files: Array<{ file: string; content: string }> = []
  for (const entry of entries) {
    if (!entry.name.endsWith('.md') || (!entry.isFile() && !entry.isSymbolicLink())) continue
    try { files.push({ file: entry.name, content: await fs.readFile(path.join(dir, entry.name), 'utf8') }) }
    catch { /* Pi also ignores unreadable role files. */ }
  }
  return files
}

function roleList(files: Array<{ file: string; content: string }>, warn: (message: string) => void): ProfileRole[] {
  // Match Pi's frontmatter normalization, YAML types and duplicate-name order.
  const roles = new Map<string, ProfileRole>()
  for (const { file, content } of files) {
    const text = content.replace(/^\uFEFF/, '').replace(/\r\n/g, '\n').replace(/\r/g, '\n')
    const end = text.indexOf('\n---', 3)
    if (!text.startsWith('---') || end === -1) continue
    let frontmatter
    try { frontmatter = parse(text.slice(4, end)) }
    catch {
      warn(`[profile] skipping role with malformed YAML: ${file}`)
      continue
    }
    if (typeof frontmatter?.name !== 'string' || typeof frontmatter?.description !== 'string') continue
    roles.set(frontmatter.name, { name: frontmatter.name, description: frontmatter.description })
  }
  return [...roles.values()]
}

export async function readProfileRoles(profile: string, warn: (message: string) => void = console.warn): Promise<ProfileRole[]> {
  return roleList(await readRoleFiles(profile), warn)
}

/** Brand tokens are filled here too: the bundled fallback and profiles copied
 *  in before seeding still hold `{{brand.name}}`. */
export function composePrompt(systemMd: string, roles: ProfileRole[]): string {
  return `${applyBrandTokens(systemMd)}\n\n## Available roles for spawn_agent${roles.map(({ name, description }) => `\n- ${name} — ${description}`).join('')}`
}

/** Snapshot the editable local profile into a workspace on its hosting runtime. */
export async function mirrorProfile(
  runtime: Runtime,
  cwd: string,
  userData: string,
  bundledSourceDir: string,
  warn: (message: string) => void = console.warn,
): Promise<string> {
  const join = runtime.id === LOCAL_RUNTIME_ID ? path.join : path.posix.join
  const home = join(cwd, PROJECT_DIR, AGENT_DIR)
  return mirrors.run(`${runtime.id}\0${home}`, async () => {
    const profile = profileFolder(userData)
    const systemPath = path.join(profile, 'SYSTEM.md')
    let systemMd: string
    try { systemMd = await fs.readFile(systemPath, 'utf8') }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
      systemMd = await fs.readFile(path.join(bundledSourceDir, 'SYSTEM.md'), 'utf8')
      warn(`[profile] prompt missing: ${systemPath}; using bundled SYSTEM.md`)
    }
    const files = await readRoleFiles(profile)
    const agents = join(home, 'agents')
    const manifest = join(agents, '.profile-mirror.json')
    let firstMirror = false
    let previous: string[]
    try { previous = JSON.parse(await runtime.file.readFile(manifest)) as string[] }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT' && !String(error).includes('ENOENT')) throw error
      firstMirror = true
      previous = ['scout.md', 'planner.md', 'worker.md']
    }
    const names = files.map(({ file }) => file)
    await runtime.file.mkdir(agents)
    for (const file of previous) {
      if (path.posix.basename(file) !== file || !file.endsWith('.md')) continue
      if (firstMirror || !names.includes(file)) {
        try { await runtime.file.remove(join(agents, file)) }
        catch (error) {
          if ((error as NodeJS.ErrnoException).code !== 'ENOENT' && !String(error).includes('ENOENT')) throw error
        }
      }
    }
    for (const { file, content } of files) await runtime.file.writeFile(join(agents, file), content)
    await runtime.file.writeFile(manifest, JSON.stringify(names))
    const promptDir = join(home, 'profile')
    const promptPath = join(promptDir, 'system-prompt.md')
    await runtime.file.mkdir(promptDir)
    await runtime.file.writeFile(promptPath, composePrompt(systemMd, roleList(files, warn)))
    return promptPath
  })
}
