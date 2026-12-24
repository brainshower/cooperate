// Minimal ZIP reader for .pptx files: reads the central directory and inflates
// entries with the browser's own DecompressionStream. No libraries, no network.
/* global DecompressionStream, Blob, Response, TextDecoder */

export function readZip(buffer) {
  const bytes = new Uint8Array(buffer)
  const view = new DataView(buffer)
  let eocd = -1
  for (let i = bytes.length - 22; i >= Math.max(0, bytes.length - 65557); i--) {
    if (view.getUint32(i, true) === 0x06054b50) { eocd = i; break }
  }
  if (eocd < 0) throw new Error("This file isn't a .pptx (no zip directory found).")
  const count = view.getUint16(eocd + 10, true)
  let p = view.getUint32(eocd + 16, true)
  const entries = new Map()
  const dec = new TextDecoder()
  for (let n = 0; n < count; n++) {
    if (view.getUint32(p, true) !== 0x02014b50) throw new Error("The .pptx zip directory is damaged.")
    const method = view.getUint16(p + 10, true)
    const csize = view.getUint32(p + 20, true)
    const nameLen = view.getUint16(p + 28, true)
    const extraLen = view.getUint16(p + 30, true)
    const commentLen = view.getUint16(p + 32, true)
    const local = view.getUint32(p + 42, true)
    const name = dec.decode(bytes.subarray(p + 46, p + 46 + nameLen))
    entries.set(name, { method, csize, local })
    p += 46 + nameLen + extraLen + commentLen
  }
  async function raw(name) {
    const e = entries.get(name)
    if (!e) return null
    const lnl = view.getUint16(e.local + 26, true)
    const lel = view.getUint16(e.local + 28, true)
    const start = e.local + 30 + lnl + lel
    const data = bytes.subarray(start, start + e.csize)
    if (e.method === 0) return data.slice()
    if (e.method !== 8) throw new Error(`Unsupported compression in ${name}.`)
    const stream = new Blob([data]).stream().pipeThrough(new DecompressionStream("deflate-raw"))
    return new Uint8Array(await new Response(stream).arrayBuffer())
  }
  return {
    names: () => [...entries.keys()],
    has: name => entries.has(name),
    bytes: raw,
    text: async name => { const b = await raw(name); return b ? dec.decode(b) : null },
  }
}
