import type { Plugin } from 'vite'
import type { Metafile } from 'esbuild'

export const BUNDLED_PACKAGES_FILE: string
export function bundledPackagesPlugin(): Plugin
export function metafilePackages(metafile: Metafile): string[]
