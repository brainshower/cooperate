export function customProviderId(name: string, taken: readonly string[]): string {
  const slug = name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'endpoint'
  const base = `custom-openai-${slug}`
  let id = base
  for (let suffix = 2; taken.includes(id); suffix++) id = `${base}-${suffix}`
  return id
}
