import { englishT } from '../../shared/i18n'
import path from 'path'
import log from '../../main/logger'
import { DATA_COMMANDS } from '../../shared/dataCommands'
import { hostCodingDir, hostJoin } from './codingDir'
import { bundledAddonSourceDir, copyFileToHost, createBundledExtensionInstaller } from './extensionInstall'
import { inlineCliText } from './inlineCliText'
import { bundledAddonName } from '../../shared/bundledNames'
import type { Runtime } from '../../main/runtime/types'

const SLUG = 'data'

/** The installed pack lives outside the app tree: write the command table and
 *  the CLI text in place of their app-relative imports, so it needs nothing but its own folder. */
export function inlineDataCommands(source: string): string {
  return inlineCliText(source.replace(/import \{ DATA_COMMANDS \} from ['"](?:\.\.\/)+shared\/dataCommands['"]/, `const DATA_COMMANDS = ${JSON.stringify(DATA_COMMANDS)} as const`))
}

const installPack = createBundledExtensionInstaller(SLUG, '[installData]', false, inlineDataCommands)
const modeInstalled = new Set<string>()

/** Extensions (stage 3): the cate-data tool pack, installed for every chat.
 *  The build-mode helper must arrive before the index that imports it. */
export async function installDataExtension(runtime: Runtime, cwd: string): Promise<void> {
  const home = hostCodingDir(runtime.id, cwd)
  const key = `${runtime.id}\0${home}`
  if (!modeInstalled.has(key)) {
    try {
      const name = bundledAddonName(SLUG)
      const source = bundledAddonSourceDir(name)
      if (!source) throw new Error(englishT('agent:packInstallation.sourceMissing', { name }))
      await copyFileToHost(runtime, path.join(source, 'buildMode.ts'), hostJoin(runtime.id, home, 'extensions', name), 'buildMode.ts', 'if-changed', '[installData]')
      modeInstalled.add(key)
    } catch (error) {
      // Without the files it imports the pack cannot load, so index.ts is not written either; the next chat retries.
      log.warn('[installData] install failed: %O', error)
      return
    }
  }
  await installPack(runtime, cwd)
}
