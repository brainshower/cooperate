import { TOOL_MANIFEST } from '../../shared/toolManifest'
import { createBundledExtensionInstaller } from './extensionInstall'

// Installed extensions live outside the app tree. Embed the compile-time
// declaration so the single-file bundle has no app-relative runtime dependency.
export const installKanbanExtension = createBundledExtensionInstaller('kanban', '[installKanban]', false, source =>
  source.replace(/import \{ TOOL_MANIFEST \} from ['"]\.\.\/\.\.\/\.\.\/shared\/toolManifest['"]/, `const TOOL_MANIFEST = ${JSON.stringify(TOOL_MANIFEST)} as const`))
