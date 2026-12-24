/** An opening fence: the run and whatever follows (an info string is allowed). */
const FENCE_OPEN = /^ {0,3}(`{3,}|~{3,})/
/** A closing fence: the same character, at least the opener's length, and
 * nothing but whitespace after it (CommonMark §4.5). */
const FENCE_CLOSE = /^ {0,3}(`{3,}|~{3,})[ \t]*$/

/** Which lines (0-based) are inside a fenced code block, fence lines included. */
export function fencedLines(lines: string[]): boolean[] {
  const inside: boolean[] = new Array(lines.length).fill(false)
  let fence: { char: string; length: number } | null = null
  for (let index = 0; index < lines.length; index += 1) {
    if (fence === null) {
      const open = FENCE_OPEN.exec(lines[index])
      // A backtick fence's info string may not contain a backtick.
      if (open && !(open[1][0] === '`' && lines[index].slice(open[0].length).includes('`'))) {
        fence = { char: open[1][0], length: open[1].length }
        inside[index] = true
      }
      continue
    }
    inside[index] = true
    const close = FENCE_CLOSE.exec(lines[index])
    if (close && close[1][0] === fence.char && close[1].length >= fence.length) fence = null
  }
  return inside
}
