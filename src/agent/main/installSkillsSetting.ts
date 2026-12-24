import { englishT } from '../../shared/i18n'
import { generatedExclusions } from '../../skills/main/skillsGenerated'
import type { Runtime } from '../../main/runtime/types'
import type { SkillsConfigFile } from '../../shared/skills'
import { resolveSkills, skillPath } from '../../shared/skillsResolve'
import { parseLocator } from '../../shared/runtimeLocator'
import { getSkillsConfig } from '../../skills/main/skillsConfig'
import { hostCodingDir, hostJoin } from './codingDir'
import log from '../../main/logger'
import { PROJECT_AGENT_DIR } from '../../shared/brandFolders'
import { bundledSkillName } from '../../shared/bundledNames'
import { SEEDED_SKILL_SLUGS } from '../../skills/main/seededSkills'
import type { JournalSkillRoots } from './agentJournal'

export async function installSkillsSetting(
  runtime: Runtime,
  cwd: string,
  workspace: string,
  config: SkillsConfigFile = getSkillsConfig(workspace),
  generated?: string[],
  onRoots?: (roots: JournalSkillRoots) => void,
): Promise<boolean> {
  const file = hostJoin(
    runtime.id,
    hostCodingDir(runtime.id, cwd),
    'settings.json',
  )
  try {
    let raw = ''
    try {
      raw = await runtime.file.readFile(file)
    } catch (error) {
      if (!/ENOENT|not found|no such file/i.test(String(error))) throw error
    }
    const previous: unknown = raw.trim() ? JSON.parse(raw) : {}
    if (!previous || typeof previous !== 'object' || Array.isArray(previous))
      throw new Error(englishT('agent:installSkillsSettings.invalidSettings'))
    const home =
      process.env.CATE_E2E === '1' && process.env.CATE_E2E_SKILLS_HOME && parseLocator(workspace).runtimeId === 'local'
        ? process.env.CATE_E2E_SKILLS_HOME : await runtime.file.homeDirectory!()
    const skills = resolveSkills({
      config,
      workspace,
      checkout: cwd,
      home,
      remote: parseLocator(workspace).runtimeId !== 'local',
      generated:
        generated ??
        (await generatedExclusions(
          runtime,
          parseLocator(workspace).path || cwd,
        )),
    })
    const {agentExtensionSkillPaths} = await import('../../main/extensions/extensionSkills')
    const extensionPaths = await agentExtensionSkillPaths(runtime,cwd)
    await runtime.file.mkdir(hostCodingDir(runtime.id, cwd))
    await runtime.file.writeFile(
      file,
      JSON.stringify({ ...previous, skills:[...skills,...extensionPaths] }, null, 2) + '\n',
    )
    // Every skill CoOperate seeds is built-in, although its folder is also a person's skill
    // root (REQ-020 AC4): the agent journal checks built-in before user.
    const seededIn = [...new Set([cwd, parseLocator(workspace).path || cwd])]
    onRoots?.({
      cwd, home,
      builtIn: seededIn.flatMap(base => SEEDED_SKILL_SLUGS.map(slug =>
        skillPath(`${PROJECT_AGENT_DIR}/skills/${bundledSkillName(slug)}/SKILL.md`, base))),
      extension: extensionPaths,
      user: skills.filter(entry => !entry.startsWith('-')),
    })
    return true
  } catch (error) {
    log.warn('[skills] Could not write %s: %s', file, String(error))
    return false
  }
}
