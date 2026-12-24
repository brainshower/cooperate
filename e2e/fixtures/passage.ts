import type { Page, Locator } from 'playwright'
import { dragMouse } from './electron-app'

export async function selectPassage(page: Page, passage: Locator): Promise<void> {
  // Use the text bounds, since the containing paragraph fills the transcript width.
  const { left, right, top, height } = await passage.evaluate(element => {
    const range = document.createRange()
    range.selectNodeContents(element)
    return range.getBoundingClientRect().toJSON()
  })
  const y = top + height / 2
  await dragMouse(page, { x: left + 1, y }, { x: right - 1, y })
}
