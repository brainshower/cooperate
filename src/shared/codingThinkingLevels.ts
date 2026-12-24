import type { CodingThinkingLevel } from './types'

export const CODING_THINKING_LEVELS: CodingThinkingLevel[] = ['off', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max']

export function isCodingThinkingLevel(level: unknown): level is CodingThinkingLevel {
  return CODING_THINKING_LEVELS.includes(level as CodingThinkingLevel)
}
