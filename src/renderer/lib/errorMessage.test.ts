import { describe, it, expect } from 'vitest'
import { errorMessage } from './errorMessage'
import { MessageError, tagErrors } from '../../shared/i18n/messageError'
import type { MessageRef } from '../../shared/i18n'
import { runtimeNotRegistered } from '../../main/runtime/runtimeErrors'

/** What a renderer catches when a tagged IPC handler rejects with `error`. */
async function overIpc(error: Error, channel = 'git:init'): Promise<Error> {
  const tagged = await tagErrors(() => { throw error })().catch((e: Error) => e)
  return new Error(`Error invoking remote method '${channel}': Error: ${(tagged as Error).message}`)
}

const ref = (key: MessageRef['key'], params?: MessageRef['params']): MessageError => new MessageError({ key, params })

describe(errorMessage, () => {
  it('strips the Electron IPC wrapper and maps the runtime error', async () => {
    const error = runtimeNotRegistered('srv_cd1df3a429')
    expect(error.message).toBe('No runtime registered for id "srv_cd1df3a429"')
    expect(error.code).toBe('runtime-not-registered')
    // By its code, when the channel tags its errors…
    expect(errorMessage(await overIpc(error))).toBe(
      "The runtime isn't connected on this host yet. Install it and try again.",
    )
    // …and still on a channel that does not yet.
    const raw =
      `Error invoking remote method 'fs:readFile': Error: No runtime registered for id "srv_cd1df3a429"`
    expect(errorMessage(new Error(raw))).toBe(
      "The runtime isn't connected on this host yet. Install it and try again.",
    )
  })

  it('strips the IPC wrapper and leftover Error: prefix for unknown messages', () => {
    const raw = `Error invoking remote method 'git:status': Error: fatal: not a git repository`
    expect(errorMessage(new Error(raw))).toBe('fatal: not a git repository')
  })

  it('peels stacked Error: prefixes', () => {
    expect(errorMessage('Error: Error: boom')).toBe('boom')
  })

  it('maps filesystem and network errors', () => {
    expect(errorMessage(new Error('ENOENT: no such file or directory, open foo'))).toBe(
      'That file or folder no longer exists.',
    )
    expect(errorMessage(new Error('connect ECONNREFUSED 127.0.0.1:22'))).toBe(
      "Couldn't reach the host. Check your connection and try again.",
    )
  })

  it('preserves actionable system OpenSSH diagnostics', () => {
    // A runtime status event: English `message`, and the ref the window shows.
    const cases: Array<[MessageRef, string]> = [
      [
        { key: 'workspace:runtime.errors.ssh.authFailed', params: { target: 'corp', detail: 'Permission denied (publickey).' } },
        'SSH authentication failed for "corp". OpenSSH reported: Permission denied (publickey).',
      ],
      [
        { key: 'workspace:runtime.errors.ssh.unresolved', params: { target: 'corp', detail: 'ssh: Could not resolve hostname corp' } },
        'SSH could not resolve or route "corp". OpenSSH configuration, including ProxyCommand, was applied. ssh: Could not resolve hostname corp',
      ],
      [
        { key: 'workspace:runtime.errors.ssh.hostKey', params: { target: 'corp', detail: 'Host key verification failed.' } },
        'SSH host-key verification failed for "corp". OpenSSH reported: Host key verification failed.',
      ],
      [
        { key: 'workspace:runtime.errors.ssh.failed', params: { target: 'corp', detail: 'connect to host corp port 22: Network is unreachable' } },
        'SSH connection to "corp" failed. OpenSSH reported: connect to host corp port 22: Network is unreachable',
      ],
      [
        { key: 'workspace:runtime.errors.ssh.clientMissing', params: { binary: 'ssh' } },
        'The system OpenSSH ssh client was not found. Install OpenSSH and ensure "ssh" is available on PATH.',
      ],
    ]
    for (const [messageRef, shown] of cases) {
      expect(errorMessage({ message: shown, messageRef })).toBe(shown)
    }
  })

  it('shows a first-party message as itself, never through the friendly table', async () => {
    // Git and pull-request refusals (thrown in the runtime, shown by the worktree form).
    const verbatim: Array<[MessageError, string]> = [
      [ref('workspace:git.errors.gitMissing'), 'git was not found on this host. Install git (and re-open the workspace if needed) to use source control.'],
      [ref('workspace:git.errors.pr.notAuthenticated', { number: 5 }), "GitHub CLI isn't authenticated. Run “gh auth login”, then try PR #5 again."],
      [ref('workspace:git.errors.pr.notFound', { number: 5 }), 'Pull request #5 could not be found. It may have been closed or removed.'],
      [ref('workspace:git.errors.pr.unreachable', { number: 5 }), "Couldn't reach GitHub while checking out PR #5. Check your connection and try again."],
      [ref('workspace:git.errors.pr.checkoutFailed', { number: 5 }), "Couldn't check out PR #5. Check that GitHub CLI can access this repository, then try again."],
      [ref('workspace:git.errors.pr.ghRequired'), 'GitHub CLI (gh) is required to check out pull requests.'],
      [ref('workspace:git.errors.pr.worktreeExists', { number: 5 }), 'A worktree for PR #5 already exists. Remove it or run Clean up, then try again.'],
      [ref('workspace:git.errors.pr.worktreeCreateFailed', { number: 5 }), "Couldn't create a worktree for PR #5. Check that the repository is writable and try again."],
      [ref('workspace:files.errors.outside', { path: '/etc' }), 'Access denied: path "/etc" is outside allowed directories'],
      [ref('workspace:terminal.errors.noShell'), 'No usable shell found on this system'],
    ]
    for (const [error, shown] of verbatim) {
      expect(error.message).toBe(shown)
      expect(errorMessage(await overIpc(error, 'git:worktreeAddFromPr'))).toBe(shown)
    }
  })

  it('maps the third-party detail inside a first-party message, as before', async () => {
    // createPr result: `Push failed: <git stderr>`.
    const push = (detail: string) => ({
      ok: false,
      message: `Push failed: ${detail}`,
      messageRef: { key: 'workspace:git.errors.createPr.pushFailed', params: { detail } } satisfies MessageRef,
    })
    expect(errorMessage(push('! [rejected] feature -> feature (non-fast-forward)\nerror: failed to push some refs'))).toBe(
      'The remote branch has newer commits. Update this worktree, then try publishing again.',
    )
    expect(errorMessage(push('fatal: Authentication failed for https://x'))).toBe(
      'GitHub rejected the operation. Check your authentication and repository access.',
    )
    expect(errorMessage(push('something odd'))).toBe('Push failed: something odd')
    expect(errorMessage({
      ok: false,
      message: 'Pushed, but could not determine the GitHub URL (no origin remote?).',
      messageRef: { key: 'workspace:git.errors.createPr.noUrl' } satisfies MessageRef,
    })).toBe('Pushed, but could not determine the GitHub URL (no origin remote?).')
    // An unreadable SSH key and an unreachable release behave the same way.
    expect(errorMessage(await overIpc(ref('workspace:runtime.errors.sshKey.unreadable', { path: '/k', detail: "EACCES: permission denied, open '/k'" })))).toBe('Permission denied.')
    expect(errorMessage(await overIpc(ref('workspace:runtime.errors.sshKey.missing', { path: '/k' })))).toBe(
      'Couldn\'t read the SSH private key at "/k": file not found',
    )
    expect(errorMessage(await overIpc(ref('workspace:runtime.errors.install.releaseUnreachable', { url: 'https://x/y.tgz', detail: 'getaddrinfo ENOTFOUND github.com' })))).toBe(
      "Couldn't reach the host. Check your connection and try again.",
    )
    expect(errorMessage(await overIpc(ref('workspace:runtime.errors.install.releaseUnreachable', { url: 'https://x/y.tgz', detail: 'fetch failed' })))).toBe(
      'Could not reach the runtime release (https://x/y.tgz): fetch failed',
    )
  })

  it('still sends text that carries no ref through the friendly table', () => {
    expect(errorMessage('artifact download failed: HTTP 403 (https://x)')).toBe(
      'GitHub rejected the operation. Check your authentication and repository access.',
    )
  })

  it('turns a diverged git checkout into an actionable message', () => {
    const raw =
      `Error invoking remote method 'git:worktreeAddFromPr': Error: Command failed: gh pr checkout 525\n` +
      `hint: Diverging branches can't be fast-forwarded\nfatal: Not possible to fast-forward, aborting.`
    expect(errorMessage(new Error(raw))).toBe(
      'That branch already exists locally and has diverged. Preserve or rename it, then try again.',
    )
  })

  it('maps common worktree action failures', () => {
    expect(errorMessage('fatal: a branch named feature already exists')).toBe(
      'A branch with that name already exists.',
    )
    expect(errorMessage('fatal: feat@{x is not a valid branch name')).toBe(
      "That isn't a valid Git branch name.",
    )
    expect(errorMessage('! [rejected] feature -> feature (non-fast-forward)\nerror: failed to push some refs')).toBe(
      'The remote branch has newer commits. Update this worktree, then try publishing again.',
    )
  })

  it('accepts strings, plain objects, and Error instances', () => {
    expect(errorMessage('plain string')).toBe('plain string')
    expect(errorMessage({ message: 'object message' })).toBe('object message')
    expect(errorMessage(new Error('real error'))).toBe('real error')
  })

  it('falls back when there is no usable message', () => {
    expect(errorMessage(null)).toBe('Something went wrong.')
    expect(errorMessage(undefined)).toBe('Something went wrong.')
    expect(errorMessage('', 'custom fallback')).toBe('custom fallback')
  })
})
