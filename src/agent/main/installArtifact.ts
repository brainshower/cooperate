import { createBundledExtensionInstaller } from './extensionInstall'

// Artifacts (stage 2): the cate-artifact tool pack, installed for every chat.
export const installArtifactExtension = createBundledExtensionInstaller('artifact', '[installArtifact]')
