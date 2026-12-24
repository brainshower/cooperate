import { PANEL_DEFINITIONS } from '../../shared/panels'
import { createBundledExtensionInstaller } from './extensionInstall'

// Pi loads the installed copy from the workspace, outside the app's source tree.
export const installBrowserExtension = createBundledExtensionInstaller('browser', '[installBrowser]', false, source => source
  .replace(/import \{ PANEL_DEFINITIONS \} from ['"]\.\.\/\.\.\/\.\.\/shared\/panels['"]\r?\n/, '')
  .replace('const minimumBrowserSize = PANEL_DEFINITIONS.browser.minimumSize',
    `const minimumBrowserSize = ${JSON.stringify(PANEL_DEFINITIONS.browser.minimumSize)} as const`))
