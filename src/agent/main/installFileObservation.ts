import { createBundledExtensionInstaller } from './extensionInstall'

/** This hook runs on Pi's tool host before a direct file tool executes. */
export const installFileObservationExtension =
  createBundledExtensionInstaller('file-observation', '[installFileObservation]', true)
