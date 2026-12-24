// A joining copy whose profile path has a space (as `~/Library/Application Support` has),
// reaching the server copy by SSH through a stand-in `ssh` on PATH. The stand-in parses
// every command line the app builds with the real OpenSSH client (`/usr/bin/ssh -G -F
// /dev/null`), fails as OpenSSH fails on a line it can't read, and checks the control
// socket is in the copy's profile. The first `-O check` finds no shared connection, so
// the app starts one (`-M -N -f`) through the same parser; a channel (`-T`) then runs the
// server copy's local bridge. Each call that parsed is recorded by its kind (`-O check`,
// `start`, `channel`, `-O exit`). No network access, real SSH config or user keys are needed.
// `sshChooser`: the server's workspace is in the chooser's history. `sshServerChooser`: the
// server is a saved server record only, so its workspaces come from the list it serves.
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import type { Page } from '@playwright/test'
import { formatLocator } from '../../src/shared/runtimeLocator'
import { historyEntry, seedProfile } from './workspace-chooser'
import { closeApp, launchApp, removeTempFolders } from './electron-app'
import { openWorkspaceFolder, test as serverTest, type PairCopy } from './server-pair'

/** The made-up host the stand-in `ssh` answers for. */
export const SSH_CHOOSER_HOST = 'chooser.invalid'

export interface SshServerChooser {
  page: Page
  /** The kinds of SSH run that OpenSSH parsed, in order. */
  sshRuns(): string[]
}

const standInSsh = (root: string) => `#!/bin/sh
set -eu
if [ "$1" = -G ]; then exec /usr/bin/ssh -F /dev/null "$@"; fi
# OpenSSH's own parse: a line it can't read fails here as the real ssh would (exit 255).
config=$(/usr/bin/ssh -G -F /dev/null "$@") || exit 255
printf '%s\\n' "$config" | grep -F "controlpath $CATE_E2E_USER_DATA/ssh/cm-" >/dev/null || exit 255
case "$1" in
  -O) kind="-O \${2:-}" ;;
  -M) kind=start ;;
  -T) kind=channel ;;
  *) kind="$1" ;;
esac
printf '%s\\n' "$kind" >> '${root}/ssh-runs'
# No shared connection until one is started.
if [ "$kind" = "-O check" ] && [ ! -e '${root}/started' ]; then exit 255; fi
if [ "$kind" = start ]; then : > '${root}/started'; fi
if [ "$kind" = channel ]; then exec /bin/sh "$CATE_E2E_JOIN_SERVE_ROOT/bridge"; fi
exit 0
`

async function launchSshChooser(serverCopy: PairCopy, seed: 'history' | 'record', withCopy: (copy: SshServerChooser) => Promise<void>): Promise<void> {
  const root = mkdtempSync('/tmp/chooser-')
  try {
    const userDataDir = join(root, 'Application Support')
    mkdirSync(userDataDir)
    const folder = join(serverCopy.home, 'reports')
    await openWorkspaceFolder(serverCopy, folder)
    const serverId = readFileSync(join(serverCopy.serveRoot, 'server-id'), 'utf8').trim()
    const runtimeId = 'srv-chooser'
    if (seed === 'history') {
      seedProfile(userDataDir, {
        history: [historyEntry(formatLocator({ runtimeId, path: folder }), 1, {
          connection: { kind: 'server', host: SSH_CHOOSER_HOST, user: 'e2e', runtimeId, remotePath: folder, serverId },
        })],
      })
    } else {
      // A saved server, as Add a server leaves it (with the server's identity), and nothing in the history.
      seedProfile(userDataDir, {})
      writeFileSync(join(userDataDir, 'server-records.json'), JSON.stringify({
        converted: true,
        records: [{ id: runtimeId, serverId, user: 'e2e', addresses: [{ host: SSH_CHOOSER_HOST }], signIn: {}, runtimeIds: [] }],
      }))
    }

    // Preserve the isolated PATH when main asks the login shell for its environment.
    writeFileSync(join(root, 'sh'), '#!/bin/sh\nexec env -0\n', { mode: 0o700 })
    writeFileSync(join(root, 'ssh'), standInSsh(root), { mode: 0o700 })
    writeFileSync(join(root, 'ssh-runs'), '')
    const { electronApp, mainWindow } = await launchApp({
      userDataDir, start: 'chooser',
      env: {
        PATH: `${root}:${process.env.PATH}`, SHELL: join(root, 'sh'),
        CATE_E2E_JOIN_HOST: SSH_CHOOSER_HOST, CATE_E2E_JOIN_SERVE_ROOT: serverCopy.serveRoot,
      },
    })
    try {
      await withCopy({ page: mainWindow, sshRuns: () => readFileSync(join(root, 'ssh-runs'), 'utf8').split('\n').filter(Boolean) })
    } finally {
      await closeApp(electronApp)
    }
  } finally {
    removeTempFolders(root)
  }
}

export const test = serverTest.extend<{ sshChooser: Page; sshServerChooser: SshServerChooser }>({
  sshChooser: async ({ serverCopy }, runFixture) => {
    await launchSshChooser(serverCopy, 'history', copy => runFixture(copy.page))
  },
  sshServerChooser: async ({ serverCopy }, runFixture) => {
    await launchSshChooser(serverCopy, 'record', runFixture)
  },
})
