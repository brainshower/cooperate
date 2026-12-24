import fs from 'node:fs/promises'
import path from 'node:path'
import type { Runtime } from '../../main/runtime/types'
import { createAgentCapability } from '../../runtime/capabilities/agent'
import { stageLauncher } from '../../test/piHarness/harness'
import { makeTestTemp } from '../../test/testTempFolder'

// Pi starts through CoOperate's launcher, as on a real host; staged once per test file.
let launcher: Promise<string> | undefined
let launcherPath = ''
const ensureLauncher = async () => { launcherPath = await (launcher ??= stageLauncher(makeTestTemp('skills-pi-'))) }
export function fileRuntime(home: string, id = 'local'): Runtime {
  return { id,
    file: {
      homeDirectory: async () => home,
      readFile: (f: string) => fs.readFile(f, 'utf8'), readBinary: (f: string) => fs.readFile(f),
      writeFile: async (f: string, text: string) => { await fs.mkdir(path.dirname(f), {recursive:true}); await fs.writeFile(f,text); return f },
      writeBinary: async (f: string, bytes: Buffer) => { await fs.mkdir(path.dirname(f), {recursive:true}); await fs.writeFile(f,bytes); return f },
      mkdir: async (f: string) => { await fs.mkdir(f,{recursive:true}) },
      stat: async (f: string) => { const s = await fs.stat(f); return {isDirectory:s.isDirectory(),isFile:s.isFile()} },
      remove: (f: string) => fs.rm(f,{recursive:true,force:true}),
      rename: (a: string,b: string) => fs.rename(a,b),
      readDir: async (f: string) => (await fs.readdir(f,{withFileTypes:true})).map(e => ({name:e.name,isDirectory:e.isDirectory(),path:path.join(f,e.name)})),
    },
    addAllowedRoot: async () => {}, removeAllowedRoot: async () => {},
    agent: createAgentCapability({ensurePi:ensureLauncher,piCliPath:()=>launcherPath,nodeBin:()=>process.execPath,baseEnv:()=>({...process.env,HOME:home}) as Record<string,string>}),
  } as unknown as Runtime
}
export async function writeSkill(root: string, folder: string, name = folder, description = 'A skill'): Promise<string> {
  const file = path.join(root, folder, 'SKILL.md')
  await fs.mkdir(path.dirname(file),{recursive:true})
  await fs.writeFile(file,`---\nname: ${name}\n${description ? `description: ${description}\n` : ''}---\nSkill body\n`)
  return file
}
