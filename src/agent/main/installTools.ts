import { IMPORT_SOURCES } from '../../shared/externalTools/imports'
import { englishText } from '../../shared/i18n'
import { createBundledExtensionInstaller } from './extensionInstall'

export const installToolsExtension = createBundledExtensionInstaller('tools', '[installTools]', false, source => source
  .replace("import { IMPORT_SOURCES } from '../../../shared/externalTools/imports'", `const IMPORT_SOURCES = ${JSON.stringify(IMPORT_SOURCES)} as const`)
  .replace("'__external_tools_setup_unavailable__'", JSON.stringify(englishText({ key: 'externalTools:setup.failed' })))
  .replace("'__external_tools_unreachable__'", JSON.stringify(englishText({ key: 'externalTools:agent.unreachable' })))
  .replace("'__external_tools_edited__'", JSON.stringify(englishText({ key: 'externalTools:agent.edited' }))))
