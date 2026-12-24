// @vitest-environment jsdom
import { describe, expect, it, vi } from 'vitest'
vi.hoisted(() => { HTMLCanvasElement.prototype.getContext = (() => null) as typeof HTMLCanvasElement.prototype.getContext })
import { Terminal } from '@xterm/xterm'
import { wireHumanTerminalInput } from './terminalHumanInput'

function setup(transfer = vi.fn(async () => {})) {
  const terminal = new Terminal()
  const write = vi.fn(async (_data: string) => {})
  const reportError = vi.fn()
  const input = wireHumanTerminalInput({ terminal, transfer, write, reportError })
  const core = (terminal as unknown as { _core: { coreService: {
    triggerDataEvent(data: string, human?: boolean): void
    triggerBinaryEvent(data: string): void
  } } })._core.coreService
  const browserCore = (terminal as unknown as { _core: {
    textarea: HTMLTextAreaElement
    coreMouseService: {
      activeProtocol: string; activeEncoding: string
      triggerMouseEvent(event: { col: number; row: number; x: number; y: number; button: number; action: number }): boolean
    }
  } })._core
  browserCore.textarea = document.createElement('textarea')
  return { terminal, core, browserCore, transfer, write, reportError, input }
}
const settle = async () => { for (let i = 0; i < 20; i++) await Promise.resolve() }

describe('human terminal writes', () => {
  it('awaits takeover and preserves typing, paste and mouse order exactly once', async () => {
    let release!: () => void
    const s = setup(vi.fn(() => new Promise<void>(resolve => { release = resolve })))
    await new Promise<void>(resolve => s.terminal.write('\x1b[?2004h', resolve))
    s.terminal.input('a', true)
    s.terminal.paste('paste')
    s.browserCore.coreMouseService.activeProtocol = 'ANY'
    s.browserCore.coreMouseService.activeEncoding = 'SGR'
    s.browserCore.coreMouseService.triggerMouseEvent({ col: 0, row: 0, x: 0, y: 0, button: 0, action: 1 })
    expect(s.transfer).toHaveBeenCalledTimes(1)
    expect(s.write).not.toHaveBeenCalled()
    release()
    await settle()
    expect(s.write.mock.calls.map(([data]) => data)).toStrictEqual(['a', '\x1b[200~paste\x1b[201~', '\x1b[<0;1;1M'])
    s.input.dispose(); s.terminal.dispose()
  })

  it('does not transfer for protocol replies, focus reports or reading scrollback', async () => {
    const s = setup()
    await new Promise<void>(resolve => s.terminal.write('\x1b[6n', resolve))
    s.core.triggerDataEvent('\x1b[I')
    s.terminal.scrollLines(-1)
    s.terminal.selectAll()
    await settle()
    expect(s.transfer).not.toHaveBeenCalled()
    expect(s.write.mock.calls.map(([data]) => data)).toStrictEqual(['\x1b[1;1R', '\x1b[I'])
    s.input.dispose(); s.terminal.dispose()
  })

  it('drops failed pending input, reports the failure, and permits a new attempt', async () => {
    let reject!: (reason: Error) => void
    const transfer = vi.fn().mockReturnValueOnce(new Promise<void>((_, no) => { reject = no })).mockResolvedValue(undefined)
    const s = setup(transfer)
    s.input.writeHuman('first'); s.input.writeHuman('queued')
    reject(new Error('transfer failed'))
    await settle()
    expect(s.write).not.toHaveBeenCalled()
    expect(s.reportError).toHaveBeenCalledTimes(1)
    s.input.writeHuman('retry')
    await settle()
    expect(s.write.mock.calls).toStrictEqual([['retry']])
    expect(transfer).toHaveBeenCalledTimes(2)
    s.input.dispose(); s.terminal.dispose()
  })

  it('fails visibly and sends nothing when the xterm origin API is unavailable', async () => {
    const terminal = new Terminal()
    const core = (terminal as unknown as { _core: { coreService: { onUserInput?: unknown } } })._core.coreService
    Object.defineProperty(core, 'onUserInput', { value: undefined })
    const transfer = vi.fn(async () => {})
    const write = vi.fn()
    const reportError = vi.fn()
    const input = wireHumanTerminalInput({ terminal, transfer, write, reportError })
    input.writeHuman('blocked')
    expect(transfer).not.toHaveBeenCalled()
    expect(write).not.toHaveBeenCalled()
    expect(reportError).toHaveBeenCalledTimes(1)
    input.dispose(); terminal.dispose()
  })

  it('gates legacy binary mouse reports and cancels pending writes on disposal', async () => {
    let release!: () => void
    const s = setup(vi.fn(() => new Promise<void>(resolve => { release = resolve })))
    s.core.triggerBinaryEvent('\x1b[M !!')
    expect(s.transfer).toHaveBeenCalledTimes(1)
    expect(s.write).not.toHaveBeenCalled()
    s.input.dispose(); release(); await settle()
    expect(s.write).not.toHaveBeenCalled()
    s.terminal.dispose()
  })
})
