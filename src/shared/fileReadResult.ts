// Error messages survive Electron's context bridge even when custom fields do not.
export const FILE_NOT_FOUND_MESSAGE = 'File not found. It may have been moved or deleted.'
export type FileReadResult = { status: 'ok'; content: string } | { status: 'missing' } | { status: 'binary' } | { status: 'too-large' }

export function unwrapFileRead(result: FileReadResult): string {
  if (result.status === 'missing') throw Object.assign(new Error(FILE_NOT_FOUND_MESSAGE), { code: 'ENOENT' })
  if (result.status === 'binary') throw new Error('CATE_BINARY_FILE')
  if (result.status === 'too-large') throw new Error('CATE_FILE_TOO_LARGE')
  return result.content
}

export function isMissingFileRead(error: unknown): boolean {
  return error instanceof Error && error.message === FILE_NOT_FOUND_MESSAGE
}
