import type { Plugin } from 'vite'

export function buildExtensionKit(options?: { outDir?: string; minify?: boolean; clean?: boolean }): Promise<string>
export function extensionKitPlugin(): Plugin
/** src/extension-kit's kitModules.ts and kitHead.ts as the build reads them. */
export function kitSources(): Promise<typeof import('../src/extension-kit/kitModules') & typeof import('../src/extension-kit/kitHead')>
/** The entry module the kit builds for what the frame imports as `specifier`. */
export function kitEntrySource(specifier: string): Promise<string>
