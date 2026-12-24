import fs from 'node:fs/promises'
import { createHash } from 'node:crypto'
import path from 'node:path'
import type { CheckedSkill } from '../../shared/skills'
import { hostCodingDir, hostJoin } from '../../agent/main/codingDir'
import type { Runtime } from '../runtime/types'
import { installedExtensions } from './installedExtensions'

export async function installedExtensionSkills(): Promise<CheckedSkill[]> {
  const registry = installedExtensions()
  const rows: CheckedSkill[] = []
  for (const entry of registry.all()) {
    if (entry.removedAt || entry.state !== 'ready' || !entry.declaration.skills?.length) continue
    const root = await registry.ensureCode(entry)
    for (const skill of entry.declaration.skills) {
      const folder = path.join(root,skill.folder)
      rows.push({name:skill.name, description:skill.description, filePath:path.join(folder,'SKILL.md'),
        scope:'extension',extension:{id:entry.id,name:registry.name(entry),version:entry.version},folder,enabled:true,loaded:true,
        manualOnly:false,fromCatalog:false,problems:[]})
    }
  }
  return rows
}

/** Remote agents read their own versioned cache; neither local nor remote packages become user-owned skills. */
export async function agentExtensionSkillPaths(runtime: Runtime, cwd: string): Promise<string[]> {
  const skills = await installedExtensionSkills()
  if (runtime.id === 'local') return skills.map(skill=>skill.filePath)
  const paths: string[] = []
  async function mirror(from: string, to: string) {
    await runtime.file.mkdir(to)
    for (const child of await fs.readdir(from,{withFileTypes:true})) {
      const dest = hostJoin(runtime.id,to,child.name)
      const src = path.join(from,child.name)
      if (child.isDirectory()) await mirror(src,dest)
      else if (child.isFile()) await runtime.file.writeBinary(dest,await fs.readFile(src))
    }
  }
  for (const skill of skills) {
    const owner=skill.extension!
    const remote = hostJoin(runtime.id,hostCodingDir(runtime.id,cwd),'extension-skills',owner.id,String(owner.version),createHash('sha256').update(skill.name).digest('hex'))
    await mirror(skill.folder,remote)
    paths.push(hostJoin(runtime.id,remote,'SKILL.md'))
  }
  return paths
}
