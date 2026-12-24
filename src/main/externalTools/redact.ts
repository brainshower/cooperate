/** Server-provided text can echo credentials. Strip literal credential values
 * before any discovery or result data leaves the host. */
export function redact<T>(input: T, values: readonly string[]): T {
  if (typeof input === 'string') {
    return values.reduce((text, secret) => secret ? text.split(secret).join('[redacted]') : text, input) as T
  }
  if (Array.isArray(input)) return input.map(value => redact(value, values)) as T
  if (input && typeof input === 'object') {
    return Object.fromEntries(Object.entries(input).map(([key, value]) => [
      redact(key, values), redact(value, values),
    ])) as T
  }
  return input
}
