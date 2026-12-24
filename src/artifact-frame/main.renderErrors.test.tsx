// @vitest-environment jsdom
// Artifacts REQ-006 (T-U-016, T-U-017): what the frame tells the viewer when a
// React artifact throws. Before the first render it is a broken artifact; after
// it, only an error that leaves nothing on screen is reported, marked blank.
// Errors that leave the artifact visible are only logged (REQ-013).
import React, { useEffect, useState } from 'react'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import type { FrameToViewer, ViewerToFrame } from '../shared/artifacts'

// The artifact the compiler "produces" is whatever component the test puts on globalThis.
vi.mock('./modules', () => ({ loadModules: vi.fn(async () => ({ ok: true, modules: {} })), makeRequire: vi.fn(() => () => ({})) }))
vi.mock('./compile', () => ({
  ARTIFACT_REQUIRE: 'require',
  compileArtifact: vi.fn(() => ({ ok: true, requires: [], code: 'module.exports.default = globalThis.__artifactUnderTest' })),
}))

const sent: FrameToViewer[] = []
let deliver: (message: ViewerToFrame) => void = () => {}
const errors = () => sent.filter(message => message.type === 'error')
async function render(Artifact: React.ComponentType): Promise<void> {
  ;(globalThis as unknown as { __artifactUnderTest: unknown }).__artifactUnderTest = Artifact
  deliver({ type: 'source', kind: 'jsx', text: 'export default () => null' })
  await vi.waitFor(() => expect(sent.some(message => message.type === 'ready' || message.type === 'error')).toBe(true))
}
/** Lets React finish any scheduled work and passive effects. */
const settle = () => new Promise(resolve => setTimeout(resolve, 20))

let logged: ReturnType<typeof vi.spyOn>
beforeAll(async () => {
  document.body.innerHTML = '<div id="artifact-root"></div>'
  ;(window as unknown as { artifactHost: unknown }).artifactHost = {
    send: (message: FrameToViewer) => { sent.push(message) },
    onMessage: (handler: (message: ViewerToFrame) => void) => { deliver = handler },
  }
  await import('./main')
})
beforeEach(() => { sent.length = 0; logged = vi.spyOn(console, 'error').mockImplementation(() => {}) })
afterEach(() => { logged.mockRestore() })
const loggedText = () => logged.mock.calls.map(call => String(call[0])).join('\n')

describe('errors before the first render', () => {
  it('T-U-016 a render error before the first render is a broken artifact, not marked blank, and no ready', async () => {
    await render(() => { throw new Error('cannot read rows') })
    expect(sent).toStrictEqual([{ type: 'error', kind: 'render', message: 'cannot read rows' }])
  })
})

describe('errors after the first render', () => {
  it('T-U-017 a render error on a later update leaves nothing on screen and is reported marked blank', async () => {
    let bump: () => void = () => {}
    await render(function Counter() {
      const [count, setCount] = useState(0)
      bump = () => setCount(value => value + 1)
      if (count > 0) throw new Error('rows is undefined')
      return <p>Rows</p>
    })
    expect(sent).toStrictEqual([{ type: 'ready' }])
    expect(document.getElementById('artifact-root')!.textContent).toBe('Rows')
    bump()
    await vi.waitFor(() => expect(errors()).toHaveLength(1))
    expect(sent).toStrictEqual([{ type: 'ready' }, { type: 'error', kind: 'render', message: 'rows is undefined', blank: true }])
    expect(document.getElementById('artifact-root')!.textContent).toBe('')
    // Still recorded for the screenshot's console capture (REQ-013).
    expect(loggedText()).toContain('Artifact error: rows is undefined')
  })

  it('T-U-017 an error thrown in an effect on the first mount arrives after ready and is reported marked blank', async () => {
    await render(function Effectful() {
      useEffect(() => { throw new Error('effect failed') }, [])
      return <p>Chart</p>
    })
    await vi.waitFor(() => expect(errors()).toHaveLength(1))
    expect(sent).toStrictEqual([{ type: 'ready' }, { type: 'error', kind: 'render', message: 'effect failed', blank: true }])
  })

  it('T-U-017 an error in an event handler leaves the artifact on screen and reports nothing', async () => {
    const swallow = (event: ErrorEvent) => event.preventDefault()
    window.addEventListener('error', swallow)
    try {
      await render(() => <button onClick={() => { throw new Error('click handler threw') }}>Go</button>)
      document.querySelector('#artifact-root button')!.dispatchEvent(new MouseEvent('click', { bubbles: true }))
      await settle()
      expect(sent).toStrictEqual([{ type: 'ready' }])
      expect(document.getElementById('artifact-root')!.textContent).toBe('Go')
    } finally {
      window.removeEventListener('error', swallow)
    }
  })

  it('T-U-017 a rejected promise leaves the artifact on screen and reports nothing', async () => {
    await render(function Loader() {
      useEffect(() => { void Promise.reject(new Error('fetch blocked')).catch(() => {}) }, [])
      return <p>Loaded</p>
    })
    await settle()
    expect(sent).toStrictEqual([{ type: 'ready' }])
    expect(document.getElementById('artifact-root')!.textContent).toBe('Loaded')
  })

  it('T-U-017 the next version renders and reports ready again after a blank error', async () => {
    let bump: () => void = () => {}
    await render(function Counter() {
      const [count, setCount] = useState(0)
      bump = () => setCount(value => value + 1)
      if (count > 0) throw new Error('broke')
      return <p>One</p>
    })
    bump()
    await vi.waitFor(() => expect(errors()).toHaveLength(1))
    sent.length = 0
    await render(() => <p>Two</p>)
    expect(sent).toStrictEqual([{ type: 'ready' }])
    expect(document.getElementById('artifact-root')!.textContent).toBe('Two')
  })
})
