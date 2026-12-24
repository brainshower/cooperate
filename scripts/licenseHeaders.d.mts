import type { Plugin } from 'vite'
import type { Plugin as EsbuildPlugin } from 'esbuild'

export const KEEP_HEADERS: RegExp
export function markLicenseHeaders(code: string): string
export function licenseHeadersVitePlugin(): Plugin
export const licenseHeadersEsbuildPlugin: EsbuildPlugin
