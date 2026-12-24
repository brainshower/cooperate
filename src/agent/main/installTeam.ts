import { createBundledExtensionInstaller } from './extensionInstall'
export const installTeamExtension = createBundledExtensionInstaller('team', '[installTeam]')
export const installWorkerTeamExtension = createBundledExtensionInstaller('team', '[installWorkerTeam]', true)
