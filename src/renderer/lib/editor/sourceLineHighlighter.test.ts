import { afterEach, describe, expect, it, vi } from 'vitest'
import { createSourceLineHighlighter } from './sourceLineHighlighter'

describe('source line highlighter', () => {
  afterEach(() => vi.useRealTimers())

  it('T-I-032 rapid highlights leave one decoration and one live timer for the last line', () => {
    vi.useFakeTimers()
    const collection = { clear: vi.fn(), set: vi.fn() }
    const model = { isDisposed: () => false, getLineCount: () => 10, getLineMaxColumn: () => 20 }
    const highlighter = createSourceLineHighlighter()
    const editorStub = { getModel: () => model, createDecorationsCollection: () => collection }
    const editor = editorStub as unknown as Parameters<typeof highlighter.highlight>[0]

    highlighter.highlight(editor, 2)
    highlighter.highlight(editor, 4)
    highlighter.highlight(editor, 6)
    expect(vi.getTimerCount()).toBe(1)

    vi.advanceTimersByTime(0)
    expect(collection.set).toHaveBeenCalledTimes(1)
    expect(collection.set.mock.calls[0][0][0].range).toMatchObject({ startLineNumber: 6, endLineNumber: 6 })
    expect(vi.getTimerCount()).toBe(1)

    vi.advanceTimersByTime(2200)
    expect(collection.clear).toHaveBeenCalledTimes(1)
    expect(vi.getTimerCount()).toBe(0)
  })
})
