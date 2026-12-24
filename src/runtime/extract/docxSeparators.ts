import { englishT } from '../../shared/i18n'
import { Unzip, UnzipInflate, zipSync, strFromU8, strToU8 } from 'fflate'

// officeparser omits run separators by default. Preserve explicit separators
// before parsing, without inserting whitespace at ordinary formatting boundaries.
export function transformOfficeXml(source: Buffer, transform: (files: Record<string, Uint8Array>) => boolean): Buffer {
  // Encrypted OOXML is a compound file, not a ZIP; let officeparser classify it.
  if (source.length < 4 || source.readUInt32LE(0) !== 0x04034b50) return source
  // Re-zipping must not make a truncated archive appear valid to the parser.
  const tail = source.subarray(Math.max(0, source.length - 65557))
  const endRecord = tail.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06]))
  if (endRecord < 0 || endRecord + 22 > tail.length) return source
  const files: Record<string, Uint8Array> = Object.create(null)
  let totalBytes = 0
  let entries = 0
  const unzip = new Unzip(file => {
    if (++entries > 10000) throw new Error(englishT('officeFiles:wordArchive.entryLimit'))
    const chunks: Uint8Array[] = []
    let size = 0
    file.ondata = (error, data, final) => {
      if (error) throw error
      totalBytes += data.length
      // Match officeparser's default limit and count actual inflated output,
      // rather than trusting attacker-controlled sizes in ZIP headers.
      if (totalBytes > 512 * 1024 * 1024) throw new Error(englishT('officeFiles:wordArchive.decompressionLimit'))
      size += data.length
      chunks.push(data)
      if (final) {
        const content = new Uint8Array(size)
        let offset = 0
        for (const chunk of chunks) { content.set(chunk, offset); offset += chunk.length }
        files[file.name] = content
      }
    }
    file.start()
  })
  unzip.register(UnzipInflate)
  for (let offset = 0; offset < source.length; offset += 65536) {
    unzip.push(source.subarray(offset, offset + 65536), offset + 65536 >= source.length)
  }
  return transform(files) ? Buffer.from(zipSync(files)) : source
}

export function preserveDocxSeparators(source: Buffer): Buffer {
  return transformOfficeXml(source, files => {
    let changed = false
    for (const [name, bytes] of Object.entries(files)) {
      if (!/^word\/.*\.xml$/i.test(name)) continue
      const xml = strFromU8(bytes)
      const normalized = xml.replace(/<w:r\b[^>]*>[\s\S]*?<\/w:r\s*>/g, run =>
        run.replace(/<w:(br|cr|tab)\b[^>]*\/>/g, (_tag, kind: string) =>
          `<w:t xml:space="preserve">${kind === 'tab' ? '\t' : '\n'}</w:t>`))
      if (normalized !== xml) { files[name] = strToU8(normalized); changed = true }
    }
    return changed
  })
}
