// Types for brandNameMatcher.mjs, for TypeScript tests that reuse the matcher.
export type PinnedNames = Record<string, string>
export interface RenamedNamePattern { word: string; key: string; pattern: RegExp }
export function readRenamedValues(): { old: PinnedNames; new: PinnedNames; plainWords?: string[] }
export function readPinned(): PinnedNames
export function bundledSlugs(prefixes: Iterable<string>): string[]
export function renamedNamePatterns(pinnedSets?: PinnedNames[]): RenamedNamePattern[]
export function findRenamedName(text: string, patterns: RenamedNamePattern[], allow?: RegExp[]): RenamedNamePattern | null
