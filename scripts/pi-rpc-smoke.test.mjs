import { existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { runPiRpcSmoke } from './pi-rpc-smoke.mjs'
import { makeTestTemp } from './testTempFolder.mjs'

const roots = []
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true })
})

function fakeStage(source) {
  const stage = makeTestTemp('pi-smoke-test-')
  roots.push(stage)
  const cli = path.join(stage, 'dist', 'cli.js')
  mkdirSync(path.dirname(cli), { recursive: true })
  writeFileSync(cli, source)
  return stage
}

describe('staged Pi RPC smoke', () => {
  it('gets state with HOME, USERPROFILE and Pi state isolated under one temporary root', async () => {
    const stage = fakeStage(`
      let input = ''
      process.stdin.on('data', chunk => { input += chunk })
      process.stdin.on('end', () => {})
      process.stdin.on('data', () => {
        const line = input.split('\\n').find(Boolean)
        if (!line) return
        const command = JSON.parse(line)
        console.log(JSON.stringify({ type: 'response', id: command.id, success: true, data: {
          home: process.env.HOME, userprofile: process.env.USERPROFILE, agentDir: process.env.PI_CODING_AGENT_DIR, cwd: process.cwd()
        }}))
      })
    `)

    const result = await runPiRpcSmoke({ stage, timeoutMs: 2_000 })

    expect(result.state.home).toBe(result.state.userprofile)
    expect(result.state.home.startsWith(result.tempRoot)).toBe(true)
    expect(result.state.agentDir.startsWith(result.tempRoot)).toBe(true)
    expect(result.state.cwd).toBe(result.tempRoot)
    expect(existsSync(result.tempRoot)).toBe(false)
  })

  it('reports spawn failure promptly and removes temporary state', async () => {
    const stage = fakeStage('')
    let error
    try {
      await runPiRpcSmoke({ stage, node: path.join(stage, 'missing-node'), timeoutMs: 100 })
    } catch (caught) {
      error = caught
    }
    expect(error.message).toContain('failed to start staged Pi')
    expect(existsSync(error.tempRoot)).toBe(false)
  }, 3_000)

  it('times out with startup diagnostics and removes its temporary state', async () => {
    const stage = fakeStage('setInterval(() => {}, 1000)')
    let error
    try {
      await runPiRpcSmoke({ stage, timeoutMs: 50 })
    } catch (caught) {
      error = caught
    }
    expect(error).toBeInstanceOf(Error)
    expect(error.message).toMatch(/get_state.*50 ms[\s\S]*cli:/)
    const tempRoot = error.tempRoot
    expect(tempRoot).toMatch(/pi-rpc-smoke-/)
    expect(existsSync(tempRoot)).toBe(false)
  })
})
