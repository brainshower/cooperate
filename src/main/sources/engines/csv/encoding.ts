import { isUtf8 } from 'node:buffer'

type Encoding = 'utf-8' | 'utf-16le' | 'utf-16be' | 'windows-1252'

interface Codec {
  label: string
  bom: Buffer
  decode: (bytes: Buffer) => string
  encode: (text: string) => Buffer | null
}

// Windows-1252's characters for bytes 0x80-0x9F. The five unused bytes (null) map to the control
// character with the same number, as browsers do, so every byte reads and writes back the same.
const W1252 = [0x20AC, null, 0x201A, 0x0192, 0x201E, 0x2026, 0x2020, 0x2021, 0x02C6, 0x2030, 0x0160, 0x2039, 0x0152, null, 0x017D, null,
  null, 0x2018, 0x2019, 0x201C, 0x201D, 0x2022, 0x2013, 0x2014, 0x02DC, 0x2122, 0x0161, 0x203A, 0x0153, null, 0x017E, 0x0178]
const W1252_UNUSED = new Set(W1252.flatMap((code, i) => code === null ? [0x80 + i] : []))
const W1252_BACK = new Map<number, number>()
for (const [offset, code] of W1252.entries()) W1252_BACK.set(code ?? 0x80 + offset, 0x80 + offset)
const swapped = (buf: Buffer) => { const b = Buffer.from(buf.subarray(0, buf.length - (buf.length % 2))); b.swap16(); return b }

// Each encoding: its BOM, and text to and from bytes. encode() returns null when the text has a
// character the encoding can't hold.
const ENCODINGS: Record<Encoding, Codec> = {
  'utf-8': { label: 'UTF-8', bom: Buffer.from([0xEF, 0xBB, 0xBF]),
    decode: (b) => new TextDecoder('utf-8', { ignoreBOM: true }).decode(b),
    encode: (s) => (Buffer.from(s, 'utf8').toString('utf8') === s ? Buffer.from(s, 'utf8') : null) },
  'utf-16le': { label: 'UTF-16', bom: Buffer.from([0xFF, 0xFE]),
    decode: (b) => b.toString('utf16le'), encode: (s) => Buffer.from(s, 'utf16le') },
  'utf-16be': { label: 'UTF-16', bom: Buffer.from([0xFE, 0xFF]),
    decode: (b) => swapped(b).toString('utf16le'), encode: (s) => swapped(Buffer.from(s, 'utf16le')) },
  // eslint-disable-next-line messages/no-hardcoded-message -- an encoding's proper name, never translated
  'windows-1252': { label: 'Windows-1252', bom: Buffer.alloc(0),
    decode: (b) => { let s = ''; for (const x of b) s += String.fromCharCode(W1252[x - 0x80] ?? x); return s },
    encode: (s) => {
      const out = Buffer.alloc(s.length)
      for (let i = 0; i < s.length; i++) {
        const c = s.charCodeAt(i)
        const b = (c < 0x80 || (c >= 0xA0 && c <= 0xFF)) ? c : W1252_BACK.get(c)
        if (b === undefined) return null
        out[i] = b
      }
      return out
    } },
}
export const ENCODING_NAMES: Readonly<Partial<Record<string, Encoding>>> = { 'utf-8': 'utf-8', utf8: 'utf-8', 'utf-16le': 'utf-16le', 'utf-16be': 'utf-16be', 'windows-1252': 'windows-1252', cp1252: 'windows-1252' }

// Bytes that aren't UTF-8 are Windows-1252 for sure only when every character past ASCII sits
// where it would in real text. Other 8-bit encodings read as Windows-1252 put symbols inside
// words: Mac Roman é, ü, í, ñ and curly quotes become Ž, Ÿ, ’, – and Ò…Ó ("RŽnee", "Mart’nez",
// "ÒFernÓ"), ISO-8859-2 ł, ż, ź become ³, ¿, ¼ ("P³ock"). Anything doubtful counts as not sure,
// so the file is read but not written.
const letter = (c: string | undefined) => c !== undefined && /\p{L}/u.test(c)
// Rare in Windows-1252 text, common as misread letters: never beside a letter.
const NEVER_BESIDE_LETTERS = new Set('ŠšŽžŸƒˆ˜†‡¤¦¨¬¯´¸±¶¼½¾¥')
// Units and ordinals after a one-letter word (m², m³, nº) or after a number (1ª, 2º).
const SUPERSCRIPTS = new Set('¹²³ªº')
// Accented letters that are words on their own (French à, Spanish é, Italian è, È).
const ONE_LETTER_WORDS = new Set('àáèéìíòóùúÀÈÉ')
// An apostrophe inside a word, between two letters: an English ending (don’t, Matt’s, we’re) or an elision (l’été, qu’il, dell’arte).
function apostrophe(text: string, at: number) {
  const before = /\p{L}+$/u.exec(text.slice(Math.max(0, at - 12), at))![0]
  const after = /\p{L}+/u.exec(text.slice(at + 1, at + 13))![0]
  return /^(s|t|d|m|ll|re|ve)$/i.test(after) || before.length === 1 || /(qu|ll)$/i.test(before)
}
function readsAsWindowsText(text: string) {
  for (let i = 0; i < text.length; i++) {
    const c = text[i]
    if (c < '\u0080' || c === '\u00A0' || c === '\u00AD') continue
    const before = letter(text[i - 1]); const after = letter(text[i + 1])
    if (NEVER_BESIDE_LETTERS.has(c)) { if (before || after) return false }
    else if (SUPERSCRIPTS.has(c)) { if (after || (before && letter(text[i - 2]))) return false }
    else if (c === '¿' || c === '¡') { if (before) return false }
    else if (c === '’') { if (before && after && !apostrophe(text, i)) return false }
    else if (c === '·') { if (before && after && !(text[i - 1].toLowerCase() === 'l' && text[i + 1].toLowerCase() === 'l')) return false }
    else if (letter(c)) {
      if (!before && !after && !ONE_LETTER_WORDS.has(c)) return false
      if (/\p{Lu}/u.test(c) && /\p{Ll}/u.test(text[i - 1] ?? '')) return false
    } else if (before && after) return false
  }
  return true
}

// The file's encoding and text. `sure` is false when the encoding is a guess; `faithful` is false
// when the text doesn't turn back into exactly the same bytes. Either way the file isn't written.
export function decodeFile(bytes: Buffer, forced?: Encoding) {
  const startsWith = (bom: Buffer) => bytes.subarray(0, bom.length).equals(bom)
  let name: Encoding; let sure = true
  if (forced) name = forced
  else if (startsWith(ENCODINGS['utf-8'].bom)) name = 'utf-8'
  else if (startsWith(ENCODINGS['utf-16le'].bom)) name = 'utf-16le'
  else if (startsWith(ENCODINGS['utf-16be'].bom)) name = 'utf-16be'
  else if (bytes.includes(0)) {
    // Most likely UTF-16 without its BOM: read it as that, but don't write it.
    let even = 0; let odd = 0
    for (let i = 0; i < bytes.length; i++) if (bytes[i] === 0) { if (i % 2) odd++; else even++ }
    name = odd >= even ? 'utf-16le' : 'utf-16be'; sure = false
  } else if (isUtf8(bytes)) name = 'utf-8'
  else { name = 'windows-1252'; sure = !bytes.some(b => W1252_UNUSED.has(b)) && readsAsWindowsText(ENCODINGS[name].decode(bytes)) }
  const codec = ENCODINGS[name]
  const bom = startsWith(codec.bom) ? codec.bom : Buffer.alloc(0)
  const body = bytes.subarray(bom.length)
  const text = codec.decode(body)
  const back = codec.encode(text)
  return { name, codec, bom, text, sure, faithful: back?.equals(body) === true }
}

