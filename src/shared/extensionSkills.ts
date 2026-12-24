import { parseFrontmatter } from '../skills/main/frontmatter'
import { BRAND } from './brand'
import { RESERVED_INPUT_NAMES, type ActionDeclaration } from './actionSchema'
import type { ManifestProbe } from './extensionDeclaration'
import { checkText } from './extensionCheckText'

export interface ExtensionSkill {
  folder: string
  for: string[]
  trials: Array<{request: string; expect: string[]}>
  name: string
  description: string
}

type Problem = (path: string, message: string) => void

export function checkExtensionSkills(raw: unknown, extension: string, actions: Record<string, ActionDeclaration>, sources: string[], probe: ManifestProbe, problem: Problem): ExtensionSkill[] {
  if (raw === undefined) return []
  if (!Array.isArray(raw)) { problem('skills', checkText('skills.list')); return [] }
  const skills: ExtensionSkill[] = []
  const namedActions = Object.keys(actions)
  const names = new Set<string>()
  for (const [index, spec] of raw.entries()) {
    const at = `skills[${index}]`
    if (!spec || typeof spec !== 'object' || Array.isArray(spec)) { problem(at, checkText('skills.object')); continue }
    for (const key of Object.keys(spec)) if (!['folder', 'for', 'trials'].includes(key)) problem(`${at}.${key}`, checkText('skills.unknownKey'))
    const listActions = (value: unknown, key: string): string[] => {
      if (!Array.isArray(value) || !value.length) { problem(key, checkText('skills.listActions')); return [] }
      for (const action of value) if (!namedActions.includes(action)) problem(key, checkText('skills.unknownAction', { action: String(action) }))
      return value.filter((entry): entry is string => typeof entry === 'string')
    }
    const used = listActions(spec.for, `${at}.for`)
    const trials: ExtensionSkill['trials'] = []
    if (!Array.isArray(spec.trials) || !spec.trials.length) problem(`${at}.trials`, checkText('skills.trials'))
    else for (const [i, trial] of spec.trials.entries()) {
      const key = `${at}.trials[${i}]`
      if (!trial || typeof trial !== 'object' || Array.isArray(trial)) { problem(key, checkText('skills.object')); continue }
      for (const field of Object.keys(trial)) if (!['request', 'expect'].includes(field)) problem(`${key}.${field}`, checkText('skills.unknownTrialKey'))
      if (typeof trial.request !== 'string' || !trial.request.trim()) problem(`${key}.request`, checkText('skills.request'))
      const expect = listActions(trial.expect, `${key}.expect`)
      trials.push({request: trial.request, expect})
    }
    if (typeof spec.folder !== 'string' || !spec.folder || /(^\/|\\|:|[\x00-\x1f])/.test(spec.folder) || spec.folder.split('/').some((part: string) => !part || part === '.' || part === '..')) {
      problem(`${at}.folder`, checkText('skills.folder')); continue
    }
    const file = `${spec.folder}/SKILL.md`
    if (!probe.fileExists(file)) { problem(`${at}.folder`, checkText('skills.missing', { file })); continue }
    let content = ''
    try { content = probe.readText?.(file) ?? '' } catch { problem(at, checkText('skills.unreadable', { file })); continue }
    const { fm } = parseFrontmatter(content)
    if (!fm.name?.trim() || !fm.description?.trim()) problem(at, checkText('skills.frontmatter', { file }))
    if (names.has(fm.name)) problem(at, checkText('skills.duplicate', { name: String(fm.name) }))
    names.add(fm.name)
    const ids = [...content.matchAll(new RegExp(`(?:${BRAND.pinned.cliCommand} ${extension} |action +[\\x60"'])([a-z][a-z0-9-]*)`, 'g'))].map(match => match[1])
    for (const id of ids) if (!namedActions.includes(id) && !['undo','refresh'].includes(id)) problem(at, checkText('skills.namesUnknownAction', { file, action: id }))
    const inputs = new Set(Object.values(actions).flatMap(action => Object.keys(action.inputs ?? {})))
    for (const [, input] of content.matchAll(/(?:^|[\s`])--(?:no-)?([a-z][a-z0-9-]*)/gm)) {
      if (!inputs.has(input) && !(RESERVED_INPUT_NAMES as readonly string[]).includes(input)) problem(at, checkText('skills.namesUnknownInput', { file, input }))
    }
    for (const [, source] of content.matchAll(/\bsource\s+[`"']([a-z][a-z0-9-]*)[`"']/g)) if (!sources.includes(source)) problem(at, checkText('skills.namesUnknownSource', { file, source }))
    skills.push({folder: spec.folder, for: used, trials, name: fm.name, description: fm.description})
  }
  return skills
}
