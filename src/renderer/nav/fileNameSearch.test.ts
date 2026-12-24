import { expect, test } from 'vitest'
import { fileHits, FILE_RESULT_LIMIT } from './fileNameSearch'

const result = (relativePath: string, isDirectory = false) => ({ name: relativePath.split('/').pop()!, path: `/r/${relativePath}`, relativePath, isDirectory, nameMatch: true })

test('keeps the name and its folder, and marks folders', () => {
  expect(fileHits([result('src/a/notes.md'), result('docs', true), result('top.md')])).toStrictEqual([
    { path: '/r/src/a/notes.md', name: 'notes.md', folder: 'src/a', isDirectory: false },
    { path: '/r/docs', name: 'docs', folder: '', isDirectory: true },
    { path: '/r/top.md', name: 'top.md', folder: '', isDirectory: false },
  ])
})

test(`lists at most ${FILE_RESULT_LIMIT}, and each path once`, () => {
  const many = Array.from({ length: 50 }, (_, i) => result(`f${i}.md`))
  expect(fileHits(many)).toHaveLength(FILE_RESULT_LIMIT)
  expect(fileHits([result('a.md'), result('a.md')])).toHaveLength(1)
})

test('copes with a missing relative path', () => {
  expect(fileHits([{ name: 'x.md', path: '/r/x.md', isDirectory: false, nameMatch: true } as never])[0]).toMatchObject({ name: 'x.md', folder: '' })
})
