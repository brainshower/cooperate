#!/usr/bin/env node

import { spawn } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync } from 'node:fs'
import path from 'node:path'
import { createInterface } from 'node:readline'
import { fileURLToPath } from 'node:url'
import { makeTestTemp } from './testTempFolder.mjs'

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')

function diagnostics(cli, node, timeoutMs, stderr) {
  return [
    `cli: ${cli}`,
    `node: ${node} (${process.version})`,
    `timeout: ${timeoutMs} ms`,
    stderr ? `stderr:\n${stderr.trim()}` : 'stderr: (empty)',
  ].join('\n')
}

async function stopChild(child) {
  if (!child.pid || child.exitCode !== null || child.signalCode !== null) return
  const closed = new Promise((resolve) => child.once('close', resolve))
  let timer
  child.kill()
  try {
    await Promise.race([
      closed,
      new Promise((resolve) => { timer = setTimeout(resolve, 2_000) }),
    ])
    if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL')
    await closed
  } finally {
    clearTimeout(timer)
  }
}

/** Start staged Pi under this Node, require a successful get_state, then clean up. */
export async function runPiRpcSmoke({
  stage = path.join(repoRoot, 'dist-runtime', 'stage', 'pi'),
  timeoutMs = 30_000,
  node = process.execPath,
} = {}) {
  const cli = path.join(stage, 'dist', 'cli.js')
  if (!existsSync(cli)) throw new Error(`staged Pi CLI not found: ${cli}`)

  const tempRoot = realpathSync(makeTestTemp('pi-rpc-smoke-'))
  const home = path.join(tempRoot, 'home')
  const agentDir = path.join(tempRoot, 'pi-agent')
  mkdirSync(home, { recursive: true })
  mkdirSync(agentDir, { recursive: true })
  const startedAt = Date.now()
  let stderr = ''
  let child

  try {
    child = spawn(node, [cli, '--mode', 'rpc'], {
      cwd: tempRoot,
      env: {
        ...process.env,
        HOME: home,
        USERPROFILE: home,
        PI_CODING_AGENT_DIR: agentDir,
        PI_OFFLINE: '1',
        PI_SKIP_VERSION_CHECK: '1',
      },
      stdio: ['pipe', 'pipe', 'pipe'],
    })
    child.stderr.setEncoding('utf8')
    child.stderr.on('data', (chunk) => { stderr = `${stderr}${chunk}`.slice(-16_384) })

    const id = 'cate_pi_rpc_smoke'
    const state = await new Promise((resolve, reject) => {
      const lines = createInterface({ input: child.stdout })
      let done = false
      const timer = setTimeout(() => {
        finish(reject, new Error(`get_state did not succeed within ${timeoutMs} ms\n${diagnostics(cli, node, timeoutMs, stderr)}`))
      }, timeoutMs)
      const finish = (fn, value) => {
        if (done) return
        done = true
        clearTimeout(timer)
        lines.close()
        fn(value)
      }
      lines.on('line', (line) => {
        let frame
        try { frame = JSON.parse(line) } catch { return }
        if (frame?.type !== 'response' || frame.id !== id) return
        if (frame.success) finish(resolve, frame.data)
        else finish(reject, new Error(`get_state failed: ${frame.error ?? 'unknown error'}\n${diagnostics(cli, node, timeoutMs, stderr)}`))
      })
      child.once('error', (error) => finish(reject, new Error(`failed to start staged Pi: ${error.message}\n${diagnostics(cli, node, timeoutMs, stderr)}`)))
      child.once('exit', (code, signal) => {
        finish(reject, new Error(`staged Pi exited before get_state (code ${code}, signal ${signal})\n${diagnostics(cli, node, timeoutMs, stderr)}`))
      })
      child.stdin.on('error', (error) => finish(reject, new Error(`staged Pi stdin failed: ${error.message}`)))
      child.stdin.write(`${JSON.stringify({ type: 'get_state', id })}\n`)
    })
    return { state, startupMs: Date.now() - startedAt, tempRoot }
  } catch (error) {
    if (error && typeof error === 'object') error.tempRoot = tempRoot
    throw error
  } finally {
    if (child) await stopChild(child)
    rmSync(tempRoot, { recursive: true, force: true })
  }
}

const invokedPath = process.argv[1] ? realpathSync(process.argv[1]) : null
if (invokedPath === fileURLToPath(import.meta.url)) {
  runPiRpcSmoke()
    .then(({ startupMs }) => console.log(`[pi] staged RPC get_state succeeded in ${startupMs} ms`))
    .catch((error) => {
      console.error(`[pi] ${error instanceof Error ? error.message : String(error)}`)
      process.exitCode = 1
    })
}
