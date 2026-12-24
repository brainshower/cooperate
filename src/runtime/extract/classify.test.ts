import { expect, test } from 'vitest'
import { classifyDocument, failureReason } from './classify'
test('T-U-001/002/003: routes Office, rejects legacy, sniffs other content', () => {
  for (const ext of [
    'pdf',
    'docx',
    'pptx',
    'xlsx',
    'odt',
    'odp',
    'ods',
    'rtf',
    'epub',
    'html',
    'csv',
  ])
    expect(classifyDocument(`a.${ext}`, Buffer.from('bad'))).toBe('office')
  expect(classifyDocument('a.doc', Buffer.from('bad'))).toBe('unsupported')
  for (const path of ['a.srt', 'a.vtt', 'a.log', 'README'])
    expect(classifyDocument(path, Buffer.from('résumé'))).toBe('text')
  expect(classifyDocument('a', Buffer.from([255, 254, 65]))).toBe('text')
  for (const path of ['a.png', 'a.zip', 'a.exe'])
    expect(classifyDocument(path, Buffer.from([80, 75, 0, 0]))).toBe('binary')
})
test('T-U-006 maps errors to a fixed taxonomy', () => {
  expect(failureReason({ officeIssue: { code: 'PASSWORD_REQUIRED' } })).toBe(
    'password-protected'
  )
  expect(failureReason(new Error('unsupported file format'))).toBe(
    'unsupported-format'
  )
  expect(failureReason({ officeIssue: { code: 'PASSWORD_INCORRECT' } })).toBe(
    'password-protected'
  )
  expect(
    failureReason({ officeIssue: { code: 'PDF_NO_TEXT_EXTRACTED' } })
  ).toBe('no-text-layer')
  expect(failureReason(new Error('broken archive'))).toBe('corrupt')
})
