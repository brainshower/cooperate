export type SectionKind = 'heading' | 'slide' | 'sheet' | 'page' | 'document'
export interface DocumentSection {
  section: string
  label: string
  kind: SectionKind
  text: string
  startLine: number
  endLine: number
}
export interface SectionInput {
  kind: SectionKind
  name?: string
  number?: number
  text: string
}
export function buildSections(inputs: SectionInput[]): {
  text: string
  sections: DocumentSection[]
} {
  const used = new Set<string>()
  let line = 1
  const sections = inputs.map((input, index) => {
    const number = input.number ?? index + 1
    const name = input.name || 'Document'
    const slug =
      name
        .toLowerCase()
        .normalize('NFKC')
        .replace(/[^\p{L}\p{N}]+/gu, '-')
        .replace(/^-|-$/g, '') || 'section'
    const base =
      input.kind === 'page'
        ? `p${number}`
        : input.kind === 'slide'
          ? `slide-${number}`
          : input.kind === 'sheet'
            ? `sheet:${name}`
            : input.kind === 'heading'
              ? `h:${slug}`
              : 'document'
    let section = base
    for (let suffix = 2; used.has(section); suffix++)
      section = `${base}-${suffix}`
    used.add(section)
    const label =
      input.kind === 'page'
        ? `p. ${number}`
        : input.kind === 'slide'
          ? `Slide ${number}`
          : input.kind === 'sheet'
            ? `Sheet: ${name}`
            : input.kind === 'heading'
              ? `§ ${name}`
              : name
    const text = input.text.replace(/\r\n?/g, '\n')
    const startLine = line
    const endLine = line + text.split('\n').length - 1
    line = endLine + 1
    return { section, label, kind: input.kind, text, startLine, endLine }
  })
  return { text: sections.map((s) => s.text).join('\n'), sections }
}
