// Testing Library for the jsdom project (unit-tests standard §8): the jest-dom
// matchers on Vitest's expect, and unmounting what a test rendered once it finishes.
// The suite doesn't enable Vitest's globals, so Testing Library can't register its
// own cleanup.
import '@testing-library/jest-dom/vitest'
import { cleanup } from '@testing-library/react'
import { afterEach } from 'vitest'

afterEach(() => {
  cleanup()
})
