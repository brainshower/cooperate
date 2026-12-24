import { englishT } from '../../shared/i18n'
// Seeds the voice add-on (`<addonPrefix>voice`) for voice conversations (REQ-020 c6).
//
// Every other Cate extension lives in the agent home's `extensions/` folder,
// which Pi discovers for every chat. This one must load for voice chats only,
// so it is written beside that folder and named with `--extension` when a
// voice chat starts. A typed chat never sees it.
import fs from 'fs'
import path from 'path'
import { bundledAddonSourceDir, copyFileToHost } from './extensionInstall'
import { bundledAddonName } from '../../shared/bundledNames'
import { hostCodingDir, hostJoin } from './codingDir'
import type { Runtime } from '../../main/runtime/types'

export const VOICE_EXTENSION_FOLDER = 'voice-extensions'
const SLUG = 'voice'
const installing = new Map<string, Promise<string>>()

/** The host path of the extension's entry file, once its files are in place. */
export function installVoiceExtension(runtime: Runtime, cwd: string): Promise<string> {
  const home = hostCodingDir(runtime.id, cwd)
  const key = `${runtime.id}\0${home}`
  const pending = installing.get(key)
  if (pending) return pending
  const install = (async () => {
    const folder = bundledAddonName(SLUG)
    const source = bundledAddonSourceDir(folder)
    if (!source) throw new Error(englishT('agent:packInstallation.sourceMissing', { name: folder }))
    const target = hostJoin(runtime.id, home, VOICE_EXTENSION_FOLDER, folder)
    for (const name of fs.readdirSync(source)) {
      if (name.endsWith('.test.ts') || !/\.(ts|json)$/.test(name)) continue
      await copyFileToHost(runtime, path.join(source, name), target, name, 'if-changed', '[installVoice]')
    }
    return hostJoin(runtime.id, target, 'index.ts')
  })()
  installing.set(key, install)
  // A failed copy is retried by the next voice chat.
  void install.catch(() => {}).finally(() => { if (installing.get(key) === install) installing.delete(key) })
  return install
}
