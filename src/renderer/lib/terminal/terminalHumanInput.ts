import { t } from '../../../shared/i18n'
import type { Terminal } from '@xterm/xterm'

/** xterm 5.5 emits coreService.onUserInput synchronously before human onData.
 * Its public onData also includes protocol replies, so it cannot alone decide
 * ownership. Keep this private seam isolated and covered against real xterm.
 * Binary output is exclusively the legacy mouse-report path in this version. */
export function wireHumanTerminalInput(args: {
  terminal: Terminal
  transfer(): Promise<void>
  write(data: string): Promise<unknown> | void
  reportError(error: unknown): void
}): { writeHuman(data: string): void; dispose(): void } {
  const core = (args.terminal as unknown as { _core?: { coreService?: {
    onUserInput?: (listener: () => void) => { dispose(): void }
  } } })._core?.coreService
  let disposed = false
  let humanData = false
  let draining = false
  const queued: string[] = []
  const writeHuman = (data: string): void => {
    if (disposed || !data) return
    if (!core?.onUserInput) {
      args.reportError(new Error(t('panels:terminalHumanInput.identityUnavailable')))
      return
    }
    queued.push(data)
    if (draining) return
    draining = true
    void (async () => {
      try {
        await args.transfer()
        while (!disposed && queued.length) await args.write(queued.shift()!)
      } catch (error) {
        queued.length = 0
        if (!disposed) args.reportError(error)
      } finally {
        draining = false
      }
    })()
  }
  const origin = core?.onUserInput?.(() => { humanData = true })
  const data = args.terminal.onData(value => {
    const human = humanData
    humanData = false
    if (!origin || human) writeHuman(value)
    else void Promise.resolve(args.write(value)).catch(args.reportError)
  })
  const binary = args.terminal.onBinary(writeHuman)
  return {
    writeHuman,
    dispose() {
      disposed = true
      queued.length = 0
      origin?.dispose()
      data.dispose()
      binary.dispose()
    },
  }
}
