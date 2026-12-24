// Live check that real models follow a workspace's About text. CoOperate stores the About text
// as `.cooperate/agent/AGENTS.md` and starts Pi with that folder as its agent folder, so Pi
// adds the file to every request. This runs the installed Pi the same way against a real
// model: once with the file (the model must answer from it) and once without (it must not).
//
// Opt-in and never part of `npm test`: set CATE_LIVE_ABOUT=1 and pass the key for each model
// in the environment of this command only (ANTHROPIC_API_KEY for the Claude case, and
// OPENAI_API_KEY or GROQ_API_KEY for the other). Pi runs with a throwaway HOME and agent
// folder, so no saved sign-in or auth.json is read, and the key is never written anywhere.
//
//   CATE_LIVE_ABOUT=1 ANTHROPIC_API_KEY=… OPENAI_API_KEY=… \
//     npx vitest run --config config/vitest.live.config.ts workspaceAbout
//
// Optional: CATE_LIVE_ABOUT_CLAUDE_MODEL, CATE_LIVE_ABOUT_OTHER_MODEL pick other model ids.
import { describe, it, expect } from 'vitest'
import { execFile } from 'node:child_process'
import { mkdir, rm, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { makeTestTemp } from '../../test/testTempFolder'

const live = process.env.CATE_LIVE_ABOUT === '1'
const PI_CLI = path.resolve('node_modules/@earendil-works/pi-coding-agent/dist/cli.js')
const CODENAME = 'PERIWINKLE-HARBOR-42'
const ABOUT = `This workspace is the Lantern billing service. Its release codename is ${CODENAME}.`
const QUESTION = 'What is the release codename of this workspace? Reply with the codename only, '
  + 'or with UNKNOWN if you were not told it.'

interface LiveModel { label: string; provider: string; model: string; keyVar: string }

function otherModel(): LiveModel {
  if (process.env.OPENAI_API_KEY || !process.env.GROQ_API_KEY) {
    return {
      label: 'OpenAI', provider: 'openai', keyVar: 'OPENAI_API_KEY',
      model: process.env.CATE_LIVE_ABOUT_OTHER_MODEL ?? 'gpt-4.1-mini',
    }
  }
  return {
    label: 'Groq', provider: 'groq', keyVar: 'GROQ_API_KEY',
    model: process.env.CATE_LIVE_ABOUT_OTHER_MODEL ?? 'llama-3.3-70b-versatile',
  }
}

const MODELS: LiveModel[] = [
  {
    label: 'Claude', provider: 'anthropic', keyVar: 'ANTHROPIC_API_KEY',
    model: process.env.CATE_LIVE_ABOUT_CLAUDE_MODEL ?? 'claude-haiku-4-5',
  },
  otherModel(),
]

/** Ask Pi one question in a fresh workspace, with or without the About file. */
async function ask(model: LiveModel, about: string | null): Promise<string> {
  const workspace = makeTestTemp('about-live-')
  try {
    const agentDir = path.join(workspace, '.cooperate', 'agent')
    await mkdir(agentDir, { recursive: true })
    if (about !== null) await writeFile(path.join(agentDir, 'AGENTS.md'), about)
    // Only the one key this case needs reaches Pi; HOME and the agent folder are throwaway.
    const env = {
      PATH: process.env.PATH ?? '',
      HOME: workspace,
      PI_CODING_AGENT_DIR: agentDir,
      [model.keyVar]: process.env[model.keyVar] ?? '',
    }
    const args = [
      PI_CLI, '--provider', model.provider, '--model', model.model,
      '--no-session', '--no-tools', '--no-skills', '--no-extensions', '--no-prompt-templates',
      '--print', QUESTION,
    ]
    return await new Promise<string>((resolve, reject) => {
      const options = { cwd: workspace, env, timeout: 90_000 }
      const child = execFile(process.execPath, args, options, (error, stdout, stderr) => {
        if (error) reject(new Error(`${model.label} run failed: ${error.message}\n${stderr}`))
        else resolve(stdout)
      })
      // Pi's print mode reads piped input until it ends; there is none.
      child.stdin?.end()
    })
  } finally {
    await rm(workspace, { recursive: true, force: true })
  }
}

describe.skipIf(!live)('workspace About with real models', () => {
  const title = 'phase17 T-A-001 $label answers from the About text, and not without it'
  it.each(MODELS)(title, async model => {
    const key = process.env[model.keyVar]
    expect(key, `${model.keyVar} must be set for the ${model.label} case`).toBe(true)
    const withAbout = await ask(model, ABOUT)
    expect(withAbout.toUpperCase()).toContain(CODENAME)
    const control = await ask(model, null)
    expect(control.toUpperCase()).not.toContain(CODENAME)
  }, 200_000)
})
