import { profileTest as test } from './fixtures/profileLane'
import { terminalReshow } from './fixtures/profileTerminalReshow'

test.skip(process.env.PROFILE_TERMINAL_RESHOW !== '1', 'Opt in with PROFILE_TERMINAL_RESHOW=1')

test('terminal first creation and idle re-show CPU', async ({ profile: f }) => {
  test.setTimeout(360_000)
  await terminalReshow(f)
})
