import { strFromU8, strToU8 } from 'fflate'
import { transformOfficeXml } from './docxSeparators'

const attr = (xml: string, name: string): string | undefined =>
  new RegExp(`\\b${name}=["']([^"']*)["']`).exec(xml)?.[1]

// ISO dates retain meaning independent of the user's locale. This deliberately
// does not reinterpret unstyled numbers or general numeric/currency formats.
export function preserveXlsxDates(source: Buffer): Buffer {
  return transformOfficeXml(source, files => {
    if (!files['xl/styles.xml']) return false
    const styles = strFromU8(files['xl/styles.xml'])
    const custom = new Map<number, string>()
    for (const match of styles.matchAll(/<numFmt\b[^>]*\/?\s*>/g)) {
      custom.set(Number(attr(match[0], 'numFmtId')), attr(match[0], 'formatCode') ?? '')
    }
    const xfs = /<cellXfs\b[^>]*>([\s\S]*?)<\/cellXfs>/.exec(styles)?.[1] ?? ''
    const dateStyles = [...xfs.matchAll(/<xf\b[^>]*>/g)].map(match => {
      const id = Number(attr(match[0], 'numFmtId'))
      const code = (custom.get(id) ?? '').replace(/&quot;.*?&quot;|"[^"]*"|\\.|\[[^\]]*\]/g, '').toLowerCase()
      const date = (id >= 14 && id <= 17) || id === 22 || /[yd]/.test(code)
      return { date, time: id === 22 || /[hs]/.test(code) }
    })
    const workbook = files['xl/workbook.xml'] ? strFromU8(files['xl/workbook.xml']) : ''
    const epoch1904 = /\bdate1904=["'](?:1|true)["']/.test(workbook)
    let changed = false
    for (const [name, bytes] of Object.entries(files)) {
      if (!/^xl\/worksheets\/[^/]+\.xml$/.test(name)) continue
      const xml = strFromU8(bytes)
      const normalized = xml.replace(/<c\b[^>]*\/>|<c\b([^>]*)>([\s\S]*?)<\/c>/g, (cell, attributes: string | undefined, body: string) => {
        if (attributes === undefined) return cell
        const type = attr(attributes, 't')
        if (type && type !== 'n') return cell
        const format = dateStyles[Number(attr(attributes, 's') ?? 0)]
        if (!format?.date) return cell
        const value = /<v\b[^>]*>([^<]+)<\/v>/.exec(body)?.[1]
        if (value === undefined || !Number.isFinite(Number(value))) return cell
        const serial = Number(value)
        // Excel's 1900 calendar includes the fictitious leap day at serial 60.
        const leapDay = !epoch1904 && Math.floor(serial) === 60
        const days = epoch1904 ? serial : serial - (serial >= 60 ? 1 : 0)
        const ms = Date.UTC(epoch1904 ? 1904 : 1899, epoch1904 ? 0 : 11, epoch1904 ? 1 : 31) + Math.round(days * 86400000)
        if (!Number.isFinite(ms) || Math.abs(ms) > 8640000000000000) return cell
        const iso = new Date(ms).toISOString()
        const date = leapDay ? '1900-02-29' : iso.slice(0, 10)
        const text = date + (format.time ? ` ${iso.slice(11, 19)}` : '')
        return `<c${attributes.replace(/\s+t=["'][^"']*["']/, '')} t="inlineStr">${body.replace(/<v\b[^>]*>[^<]*<\/v>/, `<is><t>${text}</t></is>`)}</c>`
      })
      if (normalized !== xml) { files[name] = strToU8(normalized); changed = true }
    }
    return changed
  })
}
