import { describe, expect, it } from 'vitest'
import { isStaleBuildError } from './staleBuild'

describe(isStaleBuildError, () => {
  it.each([
    'Failed to fetch dynamically imported module: file:///app/dist/renderer/assets/DocumentPanel-abc.js',
    'error loading dynamically imported module: /assets/mammoth-abc.js',
    'Importing a module script failed.',
    'Unable to preload CSS for /assets/index-abc.css',
  ])('recognises a missing code-split file: %s', (message) => {
    expect(isStaleBuildError(new Error(message))).toBe(true)
  })

  it('accepts a plain string message', () => {
    expect(isStaleBuildError('Failed to fetch dynamically imported module: x.js')).toBe(true)
  })

  it.each([
    new Error('kaboom'),
    new Error('Failed to fetch'),
    new TypeError('Cannot read properties of undefined'),
    null,
    undefined,
    42,
    { message: 'Failed to fetch dynamically imported module' },
  ])('ignores other errors and non-errors: %s', (value) => {
    expect(isStaleBuildError(value)).toBe(false)
  })
})
