// =============================================================================
// The server's own settings (Remote Works Like Local REQ-035, REQ-019's screen):
// whether other computers can reach it over SSH (Remote Login on a Mac, the SSH
// server on Linux), and the computers whose key it holds. Read and changed on
// the server's own screen only.
// =============================================================================

/** A computer that can connect: its key's fingerprint, its name and the day it was added (`YYYY-MM-DD`). */
export interface ServerComputer {
  id: string
  name: string
  added: string
}

/** The computers whose key this computer holds, or that they can't be read. */
export type ServerComputersAnswer = { ok: true; computers: ServerComputer[] } | { ok: false }

/** Remote Login (a Mac) or the SSH server (Linux) now; null on a system with neither check. */
export type RemoteLoginView =
  | { platform: 'darwin'; remoteLogin: 'on' | 'off' | 'unknown' }
  | { platform: 'linux'; sshServer: 'listening' | 'not-listening' | 'unknown' }
  | null
