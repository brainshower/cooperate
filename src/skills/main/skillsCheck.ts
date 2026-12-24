import { englishT } from '../../shared/i18n'
import { slugifySkillName } from '../../shared/skills'
import fs from 'node:fs/promises'
import path from 'node:path'
import { randomBytes, randomUUID } from 'node:crypto'
import type { Runtime } from '../../main/runtime/types'
import { CREDENTIAL_BROKER_VERSION, isCredentialBrokerRequest } from '../../shared/credentialBroker'
import type {
  CheckedSkill,
  SkillsCheckResult,
  SkillsConfigFile,
  SkillDiagnostic,
} from '../../shared/skills'
import {
  resolveSkills,
  skillPath,
  skillKey,
  skillWinners,
  workspaceSkillsConfig,
} from '../../shared/skillsResolve'
import { hostCodingDir, hostJoin } from '../../agent/main/codingDir'
import { bundledAddonSourceDir } from '../../agent/main/extensionInstall'
import { headerNotClosedProblem, skillProblem } from './skillsProblems'
import { PROJECT_AGENT_DIR } from '../../shared/brandFolders'
import { bundledAddonName, bundledSkillName } from '../../shared/bundledNames'
import { APP_AGENT_TARGET_ID } from '../../shared/agents'
import { ENV_NAMES } from '../../shared/processEnvNames'
import { inlineBrand } from '../../agent/main/inlineBrand'

export interface LoaderResult {
  ok: boolean
  error?: string
  files: {
    path: string
    enabled: boolean
    content?: string
    frontmatter?: Record<string, unknown>
    validated?: boolean
    error?: string
  }[]
  loaded: {
    name: string
    description: string
    filePath: string
    disableModelInvocation: boolean
  }[]
  diagnostics: SkillDiagnostic[]
}
export interface SkillsCheckInput {
  config: SkillsConfigFile
  workspace?: string
  cwd: string
  home: string
  remote?: boolean
  generated?: string[]
}
export function checkedSkills(
  raw: LoaderResult,
  input: SkillsCheckInput,
): CheckedSkill[] {
  if (
    !raw.ok ||
    !Array.isArray(raw.files) ||
    !Array.isArray(raw.loaded) ||
    !Array.isArray(raw.diagnostics)
  )
    throw new Error(raw.error || englishT('settings:skillsCheckProcess.invalidResult'))
  const ws = input.workspace
    ? (input.config.workspaces[input.workspace] ?? workspaceSkillsConfig())
    : workspaceSkillsConfig()
  const global = input.remote
    ? { folders: [], off: [], catalog: [] }
    : input.config.global
  const folders = resolveSkills({
    ...input,
    checkout: input.workspace ? input.cwd : undefined,
  }).filter((f) => !f.startsWith('-'))
  const workspaceFolders = input.workspace
    ? folders.slice(0, 3 + ws.folders.length)
    : []
  const required = input.workspace
    ? skillPath(`${PROJECT_AGENT_DIR}/skills/${bundledSkillName('cli')}/SKILL.md`, input.cwd)
    : ''
  const loaded = new Map(raw.loaded.map((s) => [s.filePath, s]))
  const generated = new Set(
    (input.generated ?? []).map((f) => skillPath(f, input.cwd)),
  )
  return skillWinners(
    raw.files
      .filter((f) => !generated.has(f.path))
      .map((file) => {
        const skill = loaded.get(file.path)
        const scope =
          file.path === required
            ? 'required'
            : workspaceFolders.some(
                  (f) => file.path === f || file.path.startsWith(f + '/'),
                )
              ? 'workspace'
              : 'global'
        const folder =
          folders.find(
            (f) => file.path === f || file.path.startsWith(f + '/'),
          ) ?? path.dirname(file.path)
        const diagnostics = raw.diagnostics.filter((d) => d.path === file.path)
        const collision = diagnostics.find((d) => d.collision)?.collision
        const content = file.content ?? ''
        const active = file.enabled || file.validated !== undefined
        const valid = !!skill || file.validated === true
        const failed = !valid && active && !collision
        const name =
          skill?.name ??
          (failed
            ? path.basename(path.dirname(file.path))
            : typeof file.frontmatter?.name === 'string'
              ? file.frontmatter.name
              : path.basename(path.dirname(file.path)))
        const problems = active
          ? diagnostics.flatMap((d) => {
              const p = skillProblem(d, valid, content)
              return p ? [p] : []
            }).filter((p, index, all) => all.findIndex(other => other.kind === p.kind && other.text === p.text) === index)
          : []
        if (file.error)
          problems.push({
            kind: 'unreadable',
            severity: 'error',
            text: file.error,
          })
        const unclosed = active ? headerNotClosedProblem(content) : null
        if (unclosed && !problems.some((p) => p.kind === 'header-not-closed'))
          problems.push(unclosed)
        const ownConfig = scope === 'workspace' ? ws : global
        return {
          name,
          description:
            skill?.description ??
            (failed ? '' : String(file.frontmatter?.description ?? '')),
          filePath: file.path,
          scope,
          folder,
          enabled:
            scope === 'required' ||
            (scope === 'workspace'
              ? !ws.off.includes(skillKey(file.path, input.cwd))
              : !global.off.includes(file.path) &&
                !ws.globalOff.includes(file.path)),
          loaded: !!skill,
          manualOnly:
            skill?.disableModelInvocation ??
            file.frontmatter?.['disable-model-invocation'] === true,
          ...(collision
            ? {
                overriddenBy: {
                  filePath: collision.winnerPath,
                  scope:
                    collision.winnerPath === required
                      ? ('required' as const)
                      : workspaceFolders.some((f) =>
                            collision.winnerPath.startsWith(f + '/'),
                          )
                        ? ('workspace' as const)
                        : ('global' as const),
                },
              }
            : {}),
          availableTo:
            scope === 'workspace'
              ? ws.availableTo[skillKey(file.path, input.cwd)]
              : undefined,
          fromCatalog: ownConfig.catalog.some(r=>file.path===skillPath(`${scope==='workspace'?`${PROJECT_AGENT_DIR}/skills`:'.agents/skills'}/${slugifySkillName(r.name)}/SKILL.md`,scope==='workspace'?input.cwd:input.home)),
          globallyEnabled: !global.off.includes(file.path),
          problems,
        }
      }),
  )
}

/** The reply to one line from the check's Pi process, or null when none is due.
 *  Pi asks the app for sign-ins as it starts (piLauncher.mjs). The check never
 *  calls a model, so it answers every request with "no sign-ins". */
export function noSignInReply(line: string, token: string): string | null {
  let frame: Record<string, unknown>
  try { frame = JSON.parse(line) as Record<string, unknown> } catch { return null }
  if (!frame || typeof frame !== 'object' || frame.type !== 'cate_credentials') return null
  if (frame.token !== token || frame.version !== CREDENTIAL_BROKER_VERSION || typeof frame.id !== 'string' || frame.id.length > 100 || !isCredentialBrokerRequest(frame.request)) return null
  return JSON.stringify(frame.request.operation === 'list'
    ? { type: 'cate_credentials_response', id: frame.id, success: true, data: [] }
    : { type: 'cate_credentials_response', id: frame.id, success: true })
}

export async function runSkillsLoader(
  runtime: Runtime,
  input: SkillsCheckInput,
  timeoutMs = 20_000,
): Promise<LoaderResult> {
  await runtime.agent.ensurePi()
  const parent = input.workspace
    ? hostCodingDir(runtime.id, input.cwd)
    : input.cwd
  const scratch = hostJoin(runtime.id, parent, `.skills-check-${randomUUID()}`)
  const output = hostJoin(runtime.id, scratch, 'result.json')
  const id = `skills-check-${randomUUID()}`
  const token = randomBytes(32).toString('hex')
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    await runtime.file.mkdir(scratch)
    const source = bundledAddonSourceDir(bundledAddonName('skills-check'))
    if (!source) throw new Error(englishT('settings:skillsCheckProcess.checkMissing'))
    const extension = hostJoin(runtime.id, scratch, 'index.ts')
    await runtime.file.writeFile(
      extension,
      inlineBrand(await fs.readFile(path.join(source, 'index.ts'), 'utf8')),
    )
    const finished = new Promise<void>((resolve, reject) => {
      timer = setTimeout(
        () => reject(new Error(englishT('settings:skillsCheckProcess.timedOut'))),
        timeoutMs,
      )
      void runtime.agent
        .start(
          {
            id,
            cwd: scratch,
            env: {
              PI_CODING_AGENT_DIR: scratch,
              HOME: input.home,
              USERPROFILE: input.home,
              PI_OFFLINE: '1',
              [ENV_NAMES.AUTH_PARENT]: '',
              [ENV_NAMES.AUTH_PARENT_TOKEN]: '',
              [ENV_NAMES.AUTH_TOKEN]: token,
              [ENV_NAMES.AUTH_VERSION]: String(CREDENTIAL_BROKER_VERSION),
              [ENV_NAMES.SKILLS_CHECK_INPUT]: JSON.stringify({
                cwd: input.cwd,
                agentDir: input.workspace
                  ? hostCodingDir(runtime.id, input.cwd)
                  : scratch,
                skills: resolveSkills({
                  ...input,
                  checkout: input.workspace ? input.cwd : undefined,
                }),
                terminalOnly: input.workspace
                  ? Object.entries(
                      input.config.workspaces[input.workspace]?.availableTo ??
                        {},
                    )
                      .filter(
                        ([file, targets]) =>
                          !targets.includes(APP_AGENT_TARGET_ID) &&
                          !(
                            input.config.workspaces[input.workspace!]?.off ?? []
                          ).includes(file),
                      )
                      .map(([file]) => skillPath(file, input.cwd, input.home))
                  : [],
                output,
              }),
            },
            args: [
              '--no-session',
              '--no-extensions',
              '--no-skills',
              '--no-tools',
              '--no-context-files',
              '--no-prompt-templates',
              '--extension',
              extension,
            ],
          },
          (_id, line) => {
            const reply = noSignInReply(line, token)
            if (reply) runtime.agent.writeLine(id, reply)
          },
          (_id, code, stderr) =>
            code === 0
              ? resolve()
              : reject(new Error(stderr || englishT('settings:skillsCheckProcess.exitStatus', { status: String(code) }))),
        )
        .catch(reject)
    })
    await finished
    return JSON.parse(await runtime.file.readFile(output)) as LoaderResult
  } finally {
    if (timer) clearTimeout(timer)
    runtime.agent.stop(id)
    await runtime.file.remove(scratch).catch(() => {})
  }
}
export async function checkSkills(
  runtime: Runtime,
  input: SkillsCheckInput,
): Promise<SkillsCheckResult> {
  try {
    const raw = await runSkillsLoader(runtime, input)
    const userFolders = [
      ...(input.workspace
        ? (input.config.workspaces[input.workspace]?.folders ?? [])
        : []),
      ...(input.remote ? [] : input.config.global.folders),
    ].map((f) =>
      skillPath(f, input.workspace ? input.cwd : input.home, input.home),
    )
    const missingFolders: string[] = []
    for (const f of userFolders) {
      try {
        await runtime.file.stat(f)
      } catch {
        missingFolders.push(f)
      }
    }
    return {
      ok: true,
      skills: checkedSkills(raw, input),
      missingFolders,
      diagnostics: raw.diagnostics,
    }
  } catch (error) {
    return { ok: false, reason: 'failed', message: String(error) }
  }
}
