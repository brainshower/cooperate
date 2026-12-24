import type { Plugin } from 'vite'

export const MANIFEST_NAME: string
export const BUILDS_TO_KEEP: number
export function cleanBuildRequested(env?: Record<string, string | undefined>): boolean
export function listFiles(dir: string): string[]
export function recordBuild(options: {
  outDir: string
  filesBefore: string[]
  newFiles: string[]
  keep?: number
}): string[]
export function keepRecentBuilds(options?: { keep?: number }): Plugin
