import { beforeEach, expect, it, vi, test } from 'vitest'

vi.mock('electron', () => ({ app: { getAppPath: () => process.cwd() } }))
vi.mock('./codingDir', () => ({
  hostCodingDir: (_runtimeId: string, cwd: string) => `/host${cwd}/.cooperate/agent`,
  hostJoin: (_runtimeId: string, ...segments: string[]) => segments.join('/'),
}))
vi.mock('../../main/logger', () => ({ default: { info: vi.fn(), warn: vi.fn() } }))

import { DATA_COMMAND_NAMES } from '../../shared/dataCommands'
import { EXTENSION_COMMAND_NAMES } from '../../shared/extensionCommands'
import { cliText } from '../../shared/i18n/cliText'
import { inlineDataCommands, installDataExtension } from './installData'
import { inlineExtensionCommands, installExtensionsExtension } from './installExtensions'

function runtime(writeFile = vi.fn(async (_path: string, _contents: string) => undefined)) {
  return { id: 'local', file: { stat: vi.fn(async () => { throw new Error('missing') }), readFile: vi.fn(), mkdir: vi.fn(async () => undefined), writeFile } } as any
}
const written = (host: any, suffix: string) => String(host.file.writeFile.mock.calls.find((call: unknown[]) => String(call[0]).endsWith(suffix))?.[1])
beforeEach(() => vi.clearAllMocks())

test('T-U-099 the installed cooperate-data pack carries the command table itself and needs only its own folder', async () => {
  const host = runtime()
  await installDataExtension(host, '/data-tools-workspace')
  const files = host.file.writeFile.mock.calls.map((call: unknown[]) => String(call[0]).split('/cooperate-data/')[1])
  // buildMode.ts lands before the index.ts that imports them.
  expect(files).toStrictEqual(['buildMode.ts', 'index.ts', 'package.json', 'activity.ts'])
  const source = written(host, '/cooperate-data/index.ts')
  expect(source).toContain('const DATA_COMMANDS = {')
  for (const command of DATA_COMMAND_NAMES) expect(source).toContain(`"${command}":{"fields":`)
  expect(source).toContain("from './buildMode'")
  expect(source).not.toMatch(/from ['"](?:\.\.\/)+shared\//)
  expect(written(host, '/cooperate-data/buildMode.ts')).toContain('export function registerBuildMode')
  expect(written(host, '/cooperate-data/buildMode.ts')).not.toMatch(/from ['"]\.\.?\//)
  // The data pack does not register package-specific tools (Phase 22 REQ-042).
  expect(source).not.toContain("registerExtensionTools")
  expect(written(host, '/cooperate-data/package.json')).not.toContain('{{')
})

test('T-U-099 a second chat in the same workspace writes nothing again; a failed copy is retried', async () => {
  const host = runtime()
  await installDataExtension(host, '/data-once-workspace')
  await installDataExtension(host, '/data-once-workspace')
  expect(host.file.writeFile).toHaveBeenCalledTimes(4)
  const failing = runtime(vi.fn().mockRejectedValueOnce(new Error('remote disconnected')).mockResolvedValue(undefined))
  await expect(installDataExtension(failing, '/data-retry-workspace')).resolves.toBeUndefined()
  // buildMode.ts failed, so index.ts was not written without it.
  expect(failing.file.writeFile).toHaveBeenCalledTimes(1)
  await installDataExtension(failing, '/data-retry-workspace')
  expect(failing.file.writeFile.mock.calls.map((call: unknown[]) => String(call[0]).split('/cooperate-data/')[1])).toStrictEqual(['buildMode.ts', 'buildMode.ts', 'index.ts', 'package.json', 'activity.ts'])
})

test('T-U-069 the installed cooperate-extensions pack is one self-contained file', async () => {
  const host = runtime()
  await installExtensionsExtension(host, '/extension-tools-workspace')
  expect(host.file.writeFile.mock.calls.map((call: unknown[]) => String(call[0]).split('/cooperate-extensions/')[1])).toStrictEqual(['index.ts', 'package.json', 'activity.ts'])
  const source = written(host, '/cooperate-extensions/index.ts')
  expect(source).toContain('const EXTENSION_COMMANDS = {')
  for (const command of EXTENSION_COMMAND_NAMES) expect(source).toContain(`"${command}":{"fields":`)
  expect(source).toContain('cate.extension.')
  expect(source).not.toMatch(/from ['"]\.\.?\//)
})

test('T-U-069 the installed pack carries its own CLI text, which reads the same as the app\'s', async () => {
  const source = inlineExtensionCommands("import { cliText } from '../../../shared/i18n/cliText'")
  expect(source).not.toMatch(/from ['"]\.\.?\//)
  const { transpileModule, ModuleKind } = await import('typescript')
  const js = transpileModule(source + '\nexport { cliText }', { compilerOptions: { module: ModuleKind.CommonJS } }).outputText
  const exported: { cliText?: (key: string, params?: Record<string, string>) => string } = {}
  new Function('exports', js)(exported)
  const params = { changes: 'crm was added.' }
  expect(exported.cliText!('agentExtensions.changed', params)).toBe(cliText('agentExtensions.changed', params))
  expect(exported.cliText!('errors.tryHelp')).toBe(cliText('errors.tryHelp'))
})

test('T-U-099 the table import is replaced whatever its quotes or depth, and other source is left alone', () => {
  expect(inlineDataCommands('import { DATA_COMMANDS } from "../../shared/dataCommands"\nconst x = 1')).toMatch(/^const DATA_COMMANDS = \{.*\} as const\nconst x = 1$/s)
  expect(inlineExtensionCommands("import { EXTENSION_COMMANDS } from '../../../shared/extensionCommands'")).toMatch(/^const EXTENSION_COMMANDS = \{.*\} as const$/s)
  expect(inlineDataCommands('const y = 2')).toBe('const y = 2')
})
