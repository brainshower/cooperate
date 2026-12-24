// =============================================================================
// The askpass relay (Remote Works Like Local REQ-015 AC6, INV-01; Gaps GAP-005).
// Test Plan T-U-23.4.19:
// remote-works-like-local §4.3.4
//
// OpenSSH runs the relay's launcher as its askpass program, with `ssh`'s own
// environment. Node's switches for the helper (`ELECTRON_RUN_AS_NODE`,
// `NODE_OPTIONS`) are set by the launcher for the helper alone, so a ProxyJump or
// ProxyCommand child of `ssh` never inherits them. Run here with this Node as the
// executable, in a temporary folder.
// =============================================================================

import { execFile } from 'node:child_process'
import { describe, expect, it } from 'vitest'
import { openAskpassRelay, type AskpassQuestion } from './askpassRelay'
import { ENV_NAMES } from '../../shared/processEnvNames'

/** Run the relay's askpass program as OpenSSH does: the question as its argument, in the relay's folder, with its environment. */
function ask(relay: { env: Record<string, string>; cwd: string }, prompt: string): Promise<string> {
  return new Promise((resolve, reject) => {
    execFile(relay.env.SSH_ASKPASS, [prompt], { cwd: relay.cwd, env: { PATH: process.env.PATH ?? '', ...relay.env }, timeout: 20_000 }, (error, stdout) => error ? reject(error) : resolve(stdout))
  })
}

describe('T-U-23.4.19 the askpass relay', () => {
  it('ssh\'s environment carries no Node switches; the launcher gives them to the helper alone, which answers the question (GAP-005)', async () => {
    const asked: AskpassQuestion[] = []
    const relay = await openAskpassRelay(async question => { asked.push(question); return 'the-answer' }, { execPath: process.execPath })
    try {
      expect(Object.keys(relay.env).sort()).toStrictEqual(['DISPLAY', 'SSH_ASKPASS', 'SSH_ASKPASS_REQUIRE', ENV_NAMES.SSH_ASKPASS_RELAY].sort())
      expect(relay.env).not.toHaveProperty('NODE_OPTIONS')
      expect(relay.env).not.toHaveProperty('ELECTRON_RUN_AS_NODE')
      expect(relay.env.SSH_ASKPASS.startsWith(relay.cwd)).toBe(true)
      await expect(ask(relay, "sam@home-mac.local's password: ")).resolves.toBe('the-answer\n')
      expect(asked).toStrictEqual([{ prompt: "sam@home-mac.local's password: ", kind: '' }])
    } finally {
      await relay.close()
    }
  }, 30_000)
})
