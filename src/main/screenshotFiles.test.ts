import { expect, test } from 'vitest'
import path from 'path'
import { uniqueScreenshotPath } from './screenshotFiles'

test('T-U-030 two screenshots of one artifact started in the same millisecond get different files', () => {
  const first = uniqueScreenshotPath('/tmp/cate-screenshots', 'artifact-art_d42dfe', 1794500549192)
  const second = uniqueScreenshotPath('/tmp/cate-screenshots', 'artifact-art_d42dfe', 1794500549192)
  expect(first).not.toBe(second)
  for (const file of [first, second]) {
    expect(path.dirname(file)).toBe('/tmp/cate-screenshots')
    expect(path.basename(file)).toMatch(/^artifact-art_d42dfe-1794500549192-[0-9a-f]{8}\.png$/)
  }
})
