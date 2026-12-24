// CLI command name and handed-over environment — the command and variables an app terminal gets — Phase 20 (REQ-006, REQ-007, REQ-014, REQ-028)
// Test Plan: cooperate-rename §4.1.6, §4.1.7, §4.5.2
// One app per test (the board fixture: a fresh profile, home and project, and an agent terminal
// whose CLI calls are an actor's). Commands are typed into that real app terminal and run the real
// CLI (fixtures/workspace-cli-terminal.ts). The command name, the variable names and the CLI's error text come
// from the registry (`BRAND.pinned.cliCommand`, `ENV_NAMES`, the CLI resources), never spelled here;
// the command's name before the rename comes from scripts/brand-renamed-values.json.
import { test, expect } from './fixtures/board-test'
import { cate, runInCateTerminal } from './fixtures/workspace-cli-terminal'
import { BRAND } from '../src/shared/brand'
import { ENV_NAMES } from '../src/shared/processEnvNames'
import { cliText } from '../src/shared/i18n/cliText'
import renamedValues from '../scripts/brand-renamed-values.json'

const COMMAND = BRAND.pinned.cliCommand

test('T-E-20.1.02 in an app terminal the command prints help naming itself and lists the open panels as the calling agent', async ({ boardFixture: f }) => {
  const terminalPanel = await f.page.evaluate(id => window.__cateE2E!.nodes().find(node => node.id === id)?.panelId, f.terminal)
  expect(terminalPanel, 'the agent terminal is a panel').toBeTruthy()

  await test.step('help names the command on every usage line', async () => {
    const help = await runInCateTerminal(f.page, f.terminal, cate('--help'))
    expect(help.code, help.output).toBe(0)
    // Usage lines are indented two spaces; continuation lines are indented further.
    const usage = help.output.split('\n').filter(line => /^ {2}\S/.test(line))
    expect(usage.length, help.output).toBeGreaterThan(20)
    expect(usage.filter(line => line.trim().split(' ')[0] !== COMMAND), 'usage lines that do not start with the command').toEqual([])
  })

  await test.step('panel list reaches the app and lists the terminal itself', async () => {
    const listed = await runInCateTerminal(f.page, f.terminal, cate('panel', 'list', '--json'))
    expect(listed.code, listed.output).toBe(0)
    expect(listed.output.replace(/\n/g, '')).toContain(terminalPanel!)
  })

  await test.step('the app knows which agent called: the actor header is read', async () => {
    const whoami = await runInCateTerminal(f.page, f.terminal, cate('agent', 'whoami', '--json'))
    expect(whoami.code, whoami.output).toBe(0)
    expect(JSON.parse(whoami.output.replace(/\n/g, ''))).toMatchObject({ id: f.actor.id, displayName: 'Board Owner' })
  })
})

test('T-E-20.1.03 an app terminal has the registry-prefixed variables, the CLI reaches the app with them and not without them', async ({ boardFixture: f }) => {
  await test.step('env lists the handed-over variables under the registry prefix', async () => {
    // Names only: the values are the endpoint's credentials.
    const env = await runInCateTerminal(f.page, f.terminal, 'env | cut -d= -f1')
    expect(env.code, env.output).toBe(0)
    const names = env.output.split('\n').map(line => line.trim()).filter(Boolean)
    expect(names).toEqual(expect.arrayContaining([
      ENV_NAMES.API, ENV_NAMES.TOKEN, ENV_NAMES.CLI_SESSION_ID, ENV_NAMES.ACTOR_TOKEN, ENV_NAMES.PANEL_ID,
      ENV_NAMES.HOOK_ENDPOINT, ENV_NAMES.HOOK_TOKEN, ENV_NAMES.TERMINAL_ID,
    ]))
  })

  await test.step('with them the round trip succeeds', async () => {
    const listed = await runInCateTerminal(f.page, f.terminal, cate('panel', 'list'))
    expect(listed.code, listed.output).toBe(0)
    expect(listed.output).toContain('terminal')
  })

  await test.step('without the endpoint variable the CLI says the endpoint is unavailable', async () => {
    const refused = await runInCateTerminal(f.page, f.terminal, `env -u ${ENV_NAMES.API} ${cate('panel', 'list')}`)
    expect(refused.code).not.toBe(0)
    expect(refused.output.replace(/\n/g, '')).toContain(cliText('errors.endpointUnavailable', { apiVar: ENV_NAMES.API, tokenVar: ENV_NAMES.TOKEN }).replace(/\n/g, ''))
  })
})

test('T-E-20.2.01 after the rename the old command is not found in an app terminal, and the new one works', async ({ boardFixture: f }) => {
  const OLD_COMMAND = renamedValues.old.cliCommand
  expect(OLD_COMMAND, 'the old and new command differ').not.toBe(COMMAND)

  await test.step('the old command is not on the terminal\'s PATH: the shell reports it not found', async () => {
    const located = await runInCateTerminal(f.page, f.terminal, `command -v ${OLD_COMMAND}`)
    expect(located.code, located.output).not.toBe(0)
    const run = await runInCateTerminal(f.page, f.terminal, `${OLD_COMMAND} --help`)
    expect(run.code, run.output).toBe(127)
    expect(run.output).toMatch(/not found/)
  })

  await test.step('the new command is on PATH and prints its help', async () => {
    const located = await runInCateTerminal(f.page, f.terminal, `command -v ${COMMAND}`)
    expect(located.code, located.output).toBe(0)
    expect(located.output.trim().split('/').at(-1)).toBe(COMMAND)
    const help = await runInCateTerminal(f.page, f.terminal, cate('--help'))
    expect(help.code, help.output).toBe(0)
    expect(help.output).toMatch(new RegExp(`^ {2}${COMMAND} browser `, 'm'))
  })
})
