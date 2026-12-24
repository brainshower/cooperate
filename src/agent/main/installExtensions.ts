import { EXTENSION_COMMANDS } from '../../shared/extensionCommands'
import { inlineCliText } from './inlineCliText'
import { createBundledExtensionInstaller } from './extensionInstall'

/** The installed pack lives outside the app tree: write the command table and the CLI text in
 *  place of their app-relative imports, so the file stands alone. */
export function inlineExtensionCommands(source: string): string {
  return inlineCliText(source
    .replace(/import \{ EXTENSION_COMMANDS \} from ['"](?:\.\.\/)+shared\/extensionCommands['"]/, `const EXTENSION_COMMANDS = ${JSON.stringify(EXTENSION_COMMANDS)} as const`))
}

// Extensions (stage 3): the cate-extensions tool pack, installed for every chat.
export const installExtensionsExtension = createBundledExtensionInstaller('extensions', '[installExtensions]', false, inlineExtensionCommands)
