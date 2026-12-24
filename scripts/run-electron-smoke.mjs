import { spawn } from 'node:child_process'
import electron from 'electron'

const env = {
  ...process.env,
  CATE_SMOKE_TEST: '1',
}
// Some automation hosts export this for helper scripts. Electron must launch
// in browser mode or `electron.app` is unavailable during main-process import.
delete env.ELECTRON_RUN_AS_NODE

const child = spawn(electron, ['.'], {
  stdio: 'inherit',
  env,
})

child.on('exit', (code) => {
  process.exit(code ?? 1)
})
