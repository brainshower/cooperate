import type { Plugin } from 'vite'
import type { BuildOptions, Plugin as EsbuildPlugin } from 'esbuild'

export const frameDir: string
export const frameAliases: EsbuildPlugin
export const tailwindRuntime: string
export function withForwardedRefs(source: string): string
export function frameBundleOptions(options: { outDir: string; minify: boolean }): BuildOptions

export function buildArtifactFrame(options?: { outDir?: string; minify?: boolean; clean?: boolean }): Promise<string>
export function artifactFramePlugin(): Plugin
