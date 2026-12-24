import { englishT } from '../../../shared/i18n'
// =============================================================================
// WslTransport — runs the self-contained runtime daemon inside a WSL distro
// via `wsl.exe`. Installs the matching linux tarball (runtime.cjs +
// node_modules incl. node-pty + a bundled Node runtime) into
// ~/.cooperate/runtime/<ver>/<target>/ so the distro needs nothing preinstalled
// (server-side `git` still needed for VCS).
//
//   1. IN-DISTRO PULL — the distro fetches its own tarball from the GitHub
//      release (curl/wget); WSL shares the host network so this usually works.
//   2. /mnt FALLBACK — otherwise the client-side tarball
//      (runtimeArtifacts.ensureLocalTarball) is copied in through /mnt.
//
// STATUS: implemented but NOT runtime-verified here (needs a Windows host with
// WSL).
// =============================================================================

import { spawn, execFile, type ChildProcess } from 'child_process'
import { promisify } from 'util'
import { ensureLocalTarball, isRuntimeDevMode, isRuntimeTarget, type RuntimeTarget } from '../runtimeArtifacts'
import { shellQuote as shq, bootstrapDevShared, isInstalledShared, bootstrapProdShared, buildExtractCommand, findServerProgramShared, removeOtherRemoteVersions, removeSetUpCopiesShared, type RuntimeChannel, type RuntimeTransport } from './transport'
import type { ServerProgramProbe } from './serverProgramSetup'
import { RUNTIME_VERSION } from '../../../runtime/version'
import { MessageError } from '../../../shared/i18n/messageError'
import { HOME_DIR } from '../../../shared/brandFolders'

const execFileP = promisify(execFile)

export interface WslOptions {
  distro: string
  /** Runtime-absolute workspace root inside the distro. */
  root: string
  id: string
  /** Idle-suspend of backgrounded terminals (the user's setting); appended as
   *  `--idle-suspend` to the daemon launch args when true — same flag the
   *  local transport passes, so a WSL host honors the setting identically. */
  idleSuspend?: boolean
}

export class WslTransport implements RuntimeTransport {
  readonly kind = 'wsl'
  private child: ChildProcess | null = null
  /** Where Set up copies this computer's program. */
  private installDir = ''
  /** The copy `launch` starts (see SshTransport.launchDir). */
  private launchDir = ''
  private target: RuntimeTarget | '' = ''

  constructor(private readonly opts: WslOptions) {}

  private async wsl(args: string[]): Promise<{ stdout: string; stderr: string }> {
    const { stdout, stderr } = await execFileP('wsl.exe', ['-d', this.opts.distro, '-e', ...args])
    return { stdout, stderr }
  }

  /** Run a /bin/sh script inside the distro; never throws (returns code+output). */
  private async wslSh(script: string): Promise<{ code: number; stdout: string; stderr: string }> {
    try {
      const { stdout, stderr } = await this.wsl(['sh', '-c', script])
      return { code: 0, stdout, stderr }
    } catch (err) {
      const e = err as { code?: number; stdout?: string; stderr?: string }
      return { code: e.code ?? 1, stdout: e.stdout ?? '', stderr: e.stderr ?? String(err) }
    }
  }

  private async resolveTarget(): Promise<RuntimeTarget> {
    if (!this.target) {
      const { stdout: machine } = await this.wsl(['uname', '-m'])
      const arch = /(aarch64|arm64)/i.test(machine) ? 'arm64' : /(x86_64|amd64)/i.test(machine) ? 'x64' : null
      if (!arch) throw new MessageError({ key: 'workspace:runtime.errors.wsl.unsupportedArch', params: { machine: machine.trim() } })
      const target = `linux-${arch}`
      if (!isRuntimeTarget(target)) throw new MessageError({ key: 'workspace:runtime.errors.install.noBuildForTarget', params: { target } })
      this.target = target
    }
    return this.target
  }

  /** Probe arch + resolve the version-specific install dir, caching both.
   *  Shared by isInstalled / bootstrap / launch. */
  private async resolveInstallDir(version: string): Promise<string> {
    await this.resolveTarget()
    if (!this.installDir) {
      const { stdout: home } = await this.wsl(['sh', '-c', 'echo $HOME'])
      this.installDir = `${home.trim()}/${HOME_DIR}/runtime/${version}/${this.target}`
    }
    return this.installDir
  }

  /** Reachable + correct-version bundle present? Does NOT install. */
  async isInstalled(version: string): Promise<boolean> {
    const D = shq(await this.resolveInstallDir(version))
    return isInstalledShared(version, D, this.target as RuntimeTarget, (cmd) => this.wslSh(cmd))
  }

  /** One look at every copy in the distro (phase 23 §7.2); see SshTransport. */
  async findServerProgram(): Promise<ServerProgramProbe> {
    const target = await this.resolveTarget()
    const probe = await findServerProgramShared(RUNTIME_VERSION, target, (cmd) => this.wslSh(cmd))
    if (!this.installDir) this.installDir = `${probe.home}/${HOME_DIR}/runtime/${RUNTIME_VERSION}/${target}`
    this.launchDir = probe.decision.kind === 'use' ? probe.decision.dir : ''
    return { decision: probe.decision, server: probe.server }
  }

  /** Remove the copies connecting computers made (phase 23 REQ-007); the
   *  distro's own copies stay (INV-08). Throws when it can't be reached. */
  async uninstall(): Promise<void> {
    await removeSetUpCopiesShared((cmd) => this.wslSh(cmd))
    this.launchDir = ''
  }

  async bootstrap(version: string, force?: boolean): Promise<void> {
    const D = shq(await this.resolveInstallDir(version))
    this.launchDir = ''

    // Reinstall: wipe the install dir (binaries + .ok/.cjs.ok markers) so the
    // provisioned/marker probes below see a clean slate and re-copy.
    if (force) await this.wslSh(`rm -rf ${D}`)

    // DEV: provision the heavy parts once, then hot-swap only runtime.cjs by
    // hash (mirrors sshTransport.bootstrapDev) — no version bump, no /mnt of the
    // full tarball on every iteration, no in-distro pull of a stale release.
    if (isRuntimeDevMode()) {
      await this.bootstrapDev(version, D)
      await removeOtherRemoteVersions('wsl', this.installDir, version, (cmd) => this.wslSh(cmd))
      return
    }

    // PROD: probe the `.ok` marker, then in-distro pull from the release with a
    // /mnt copy fallback when the distro can't fetch (shared with SSH).
    await bootstrapProdShared(version, D, {
      tag: 'wsl',
      target: this.target as RuntimeTarget,
      installDir: this.installDir,
      exec: (cmd) => this.wslSh(cmd),
      pushTarball: (v, marker) => this.copyTarball(v, marker),
      pullFallbackLabel: '[runtime:wsl] in-distro pull unavailable (%s); copying via /mnt',
    })
    await removeOtherRemoteVersions('wsl', this.installDir, version, (cmd) => this.wslSh(cmd))
  }

  /** Dev provisioning (mirrors sshTransport.bootstrapDev): install runtime +
   *  node_modules from the local tarball once via /mnt, then overlay the freshest
   *  local runtime.cjs keyed by its hash in `.cjs.ok`. Never in-distro pulls. */
  private bootstrapDev(version: string, D: string): Promise<void> {
    return bootstrapDevShared(version, D, {
      tag: 'wsl',
      processor: this.target,
      exec: (cmd) => this.wslSh(cmd),
      pushTarball: (v, marker) => this.copyTarball(v, marker),
      pushBundle: async (bundle, hash, quotedDir) => {
        const { stdout: srcMnt } = await this.wsl(['wslpath', bundle])
        const res = await this.wslSh(
          `mkdir -p ${quotedDir} && cp ${shq(srcMnt.trim())} ${quotedDir}/runtime.cjs && ` +
            `printf %s ${shq(hash)} > ${quotedDir}/.cjs.ok && echo CATE_CJS_OK`,
        )
        if (!res.stdout.includes('CATE_CJS_OK')) {
          throw new Error(englishT('main:wslTransport.pushFailed', { detail: String(res.stderr || res.stdout) }))
        }
      },
    })
  }

  private async copyTarball(version: string, marker: string): Promise<void> {
    if (!this.target) throw new Error(englishT('main:wslTransport.probeBeforeCopy'))
    const localTar = await ensureLocalTarball(version, this.target)
    const { stdout: srcMnt } = await this.wsl(['wslpath', localTar])
    const D = shq(this.installDir)
    const extract = await this.wslSh(
      `mkdir -p ${D} && cd ${D} && cp ${shq(srcMnt.trim())} pkg.tgz && ` +
        buildExtractCommand(shq(marker), 'CATE_EXTRACT_OK', this.target),
    )
    if (!extract.stdout.includes('CATE_EXTRACT_OK')) {
      throw new MessageError({ key: 'workspace:runtime.errors.wsl.extractFailed', params: { detail: extract.stderr || extract.stdout } })
    }
  }

  async launch(): Promise<RuntimeChannel> {
    const dir = this.launchDir || this.installDir
    const nodeBin = `${dir}/runtime/bin/node`
    const args = ['-d', this.opts.distro, '-e', nodeBin, `${dir}/runtime.cjs`, '--root', this.opts.root, '--id', this.opts.id]
    if (this.opts.idleSuspend) args.push('--idle-suspend')
    const child = spawn('wsl.exe', args, { stdio: ['pipe', 'pipe', 'pipe'] })
    child.stdin?.on('error', () => { /* EPIPE after daemon exit is reported via close */ })
    this.child = child
    return {
      write: (line) => { writeToChildStdin(child, line) },
      onData: (cb) => { child.stdout?.on('data', cb) },
      onStderr: (cb) => { child.stderr?.on('data', cb) },
      onClose: (cb) => { child.on('close', (code) => cb({ code })) },
      kill: () => { child.kill() },
    }
  }

  async dispose(): Promise<void> {
    this.child?.kill()
    this.child = null
  }
}

function writeToChildStdin(child: ChildProcess, line: string): void {
  const stdin = child.stdin
  if (!stdin || stdin.destroyed || stdin.writableEnded || child.exitCode !== null || child.signalCode !== null) {
    throw new Error(englishT('main:wslTransport.stdinClosed'))
  }
  stdin.write(line)
}
