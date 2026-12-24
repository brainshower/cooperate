import type * as fs from 'node:fs'
import type { Writable } from 'node:stream'

export class UsageError extends Error {
  bare?: string
}

/** A UsageError's text, its help hint under the name the tool was run as. */
export function usageText(error: unknown, prog?: string[]): string

interface JournalOptions {
  command: string
  journals: string[]
  multi: Record<string, string[]>
  [option: string]: unknown
}

export function parseCommandLine(argv: string[]): JournalOptions
export function main(argv: string[], options?: {
  stdout?: Writable
  stderr?: Writable
  fs?: typeof fs
  env?: NodeJS.ProcessEnv
  prog?: string[]
  defaultJournal?: string
}): Promise<number>
