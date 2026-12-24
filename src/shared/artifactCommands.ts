import type { ArtifactOperation } from './artifacts'

/** One CLI spelling per artifact operation (`cate artifact <op>`). There is no
 *  delete: only the user deletes an artifact (Requirements REQ-021.5).
 *  `fields` are positionals in order; `optionalFields` may instead come from
 *  the matching `--option`. */
export const ARTIFACT_COMMANDS = {
  create: { fields: ['label'], options: ['folder', 'kind', 'width', 'height'] },
  open: { fields: ['artifact'], options: [] },
  show: { fields: ['artifact'], options: [] },
  list: { fields: [], options: [] },
  rename: { fields: ['artifact'], optionalFields: ['label'], options: ['label'] },
  screenshot: { fields: ['artifact'], options: ['width', 'theme', 'out'] },
  changes: { fields: ['artifact'], options: [] },
} satisfies Record<ArtifactOperation, { fields: string[]; optionalFields?: string[]; options: string[] }>

/** Options whose value must be a positive integer. */
export const ARTIFACT_INTEGER_OPTIONS = ['width', 'height'] as const
export const ARTIFACT_KINDS = ['jsx', 'html'] as const
