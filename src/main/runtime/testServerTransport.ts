// =============================================================================
// Test helper: a remote transport whose server program is an in-process
// RpcServer. Each instance is one connection attempt, as buildTransport makes a
// new one per attempt. The look at the server's copies, Set up, Remove and the
// launch can each be made to fail, to drive RuntimeManager's phases.
// Used by the phase 23 remote-connection unit tests only.
// =============================================================================

import { RpcServer, type RpcServerOptions } from '../../runtime/rpcServer'
import { RUNTIME_VERSION } from '../../runtime/version'
import { HOME_DIR } from '../../shared/brandFolders'
import type { Runtime } from './types'
import type { RuntimeChannel, RuntimeTransport } from './transports/transport'
import type { ServerProgramProbe } from './transports/serverProgramSetup'

export interface TestServerOptions {
  hello?: RpcServerOptions['hello']
  /** What the look at the server finds (default: a compatible copy to use). */
  probe?: ServerProgramProbe
  /** The look at the server fails (can't reach it). */
  probeError?: Error
  /** Set up fails. */
  bootstrapError?: Error
  /** Remove fails (can't reach it). */
  uninstallError?: Error
  /** The capability object the server program serves. */
  api?: Runtime
}

export function usableProbe(over: Partial<ServerProgramProbe['server']> = {}): ServerProgramProbe {
  return {
    decision: { kind: 'use', dir: `/home/u/${HOME_DIR}/runtime/x/linux-x64`, release: RUNTIME_VERSION, copy: 'setUp' },
    server: { setUpCopy: true, serverRelease: RUNTIME_VERSION, localRelease: RUNTIME_VERSION, processorsMatch: true, canSupply: true, ...over },
  }
}

export class TestServerTransport implements RuntimeTransport {
  readonly kind = 'server'
  probed = 0
  bootstrapped = false
  forced = false
  uninstalled = false
  disposed = false
  private server: RpcServer | null = null
  private dataCb: ((chunk: string | Buffer) => void) | null = null
  private closeCb: ((info: { code: number | null }) => void) | null = null

  constructor(readonly opts: TestServerOptions = {}) {}

  async findServerProgram(): Promise<ServerProgramProbe> {
    this.probed++
    if (this.opts.probeError) throw this.opts.probeError
    return this.opts.probe ?? usableProbe()
  }

  async bootstrap(_version?: string, force = false): Promise<void> {
    if (this.opts.bootstrapError) throw this.opts.bootstrapError
    this.bootstrapped = true
    this.forced = force
  }

  async uninstall(): Promise<void> {
    if (this.opts.uninstallError) throw this.opts.uninstallError
    this.uninstalled = true
  }

  async launch(): Promise<RuntimeChannel> {
    const server = new RpcServer(this.opts.api ?? ({} as Runtime), (line) => this.dataCb?.(line), { hello: this.opts.hello })
    this.server = server
    return {
      write: (line) => server.handleChunk(line),
      onData: (cb) => {
        this.dataCb = cb
        server.start()
      },
      onClose: (cb) => { this.closeCb = cb },
      kill: () => { server.dispose(); this.closeCb?.({ code: 0 }) },
    }
  }

  async dispose(): Promise<void> {
    this.disposed = true
    this.server?.dispose()
  }

  /** A live drop: the network went, or the server program stopped. */
  drop(code = 1): void {
    this.closeCb?.({ code })
  }
}
