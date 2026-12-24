// =============================================================================
// Names of the bundled skills and agent add-ons, from the brand registry
// (REQ-008). A bundled skill or add-on is known by its slug (`cli`, `theme`,
// `skills-reload`); its folder name, skill `name:` and package name are the
// registry prefix followed by the slug, so a rename is one edit in
// resources/brand/brand.json. The repo folders carry the same names (skills/<name>/,
// src/agent/extensions/<name>/).
// =============================================================================

import { BRAND } from './brand'
import { regexpLiteral } from './brandFolders'

/** `<skillPrefix><slug>`: a bundled skill's folder and `name:`. */
export function bundledSkillName(slug: string): string {
  return `${BRAND.pinned.skillPrefix}${slug}`
}

/** `<addonPrefix><slug>`: a bundled add-on's folder and package `name`. */
export function bundledAddonName(slug: string): string {
  return `${BRAND.pinned.addonPrefix}${slug}`
}

/** The catalog source a bundled skill is recorded under in a project's
 *  skills.json (`<source>/<skill name>`). A stored id, not a renamed name. */
// eslint-disable-next-line brand/no-hardcoded-brand -- stored skill-id namespace in skills.json, like cate-direct: (Requirements §3.2 item 2)
const BUNDLED_SKILL_SOURCE = 'cate'

/** The catalog id of a bundled skill, as the seeder and the Skills modal record it. */
export function bundledSkillId(slug: string): string {
  return `${BUNDLED_SKILL_SOURCE}/${bundledSkillName(slug)}`
}

/** The slash command that reloads the agent's skills (without the `/`). */
export function skillsReloadCommand(): string {
  return bundledAddonName('skills-reload')
}

/** True when `text` is the skills-reload slash command (with or without arguments). */
export function isSkillsReloadPrompt(text: string): boolean {
  return new RegExp(`^/${regexpLiteral(skillsReloadCommand())}(?:\\s|$)`).test(text.trim())
}
