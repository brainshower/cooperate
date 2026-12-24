export function exceptionRecord(error: unknown) {
  const seen = new Set<unknown>()
  const causes: Array<{ name: string; message: string; code?: string }> = []
  function describe(value: unknown) {
    if (!(value instanceof Error)) return { name: 'Error', message: typeof value === 'string' ? value : '' }
    const code = (value as NodeJS.ErrnoException).code
    return { name: value.name, message: value.message, ...(typeof code === 'string' && { code }) }
  }
  let cause = error instanceof Error ? error.cause : undefined
  seen.add(error)
  while (cause !== undefined && causes.length < 5 && !seen.has(cause)) {
    seen.add(cause)
    causes.push(describe(cause))
    cause = cause instanceof Error ? cause.cause : undefined
  }
  const stack = error instanceof Error ? error.stack : undefined
  return {
    ...describe(error), ...(stack && { stack }),
    ...(causes.length && { causes })
  }
}

export function journalErrorCode(code: unknown, fallback: string): string {
  if (typeof code !== 'string') return fallback
  const normalized = code.toLowerCase().replaceAll('_', '-')
  return /^[a-z0-9][a-z0-9-]{0,79}$/.test(normalized) ? normalized : fallback
}
