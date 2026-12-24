import { randomUUID } from 'crypto'
import path from 'path'

/** A screenshot file in `folder` that no other screenshot shares, even one
 *  started in the same millisecond (two widths checked in parallel). */
export function uniqueScreenshotPath(folder: string, prefix: string, now: number = Date.now()): string {
  return path.join(folder, `${prefix}-${now}-${randomUUID().slice(0, 8)}.png`)
}
