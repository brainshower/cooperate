/* global require, process, console, setTimeout, __dirname */
/* eslint-disable @typescript-eslint/no-require-imports -- Executed directly as a Node CommonJS terminal fixture. */
const fs = require('node:fs')
const path = require('node:path')
const { execFileSync } = require('node:child_process')
const [task, mode, control] = process.argv.slice(2)
const { pinned } = JSON.parse(fs.readFileSync(path.join(__dirname, '..', '..', 'resources', 'brand', 'brand.json'), 'utf8'))
const run = (...args) => execFileSync(pinned.cliCommand, args, { encoding: 'utf8' }).trim()
const actor = JSON.parse(run('agent', 'whoami', '--json'))
const card = /"id":\s*"(crd_[a-f0-9]+)"/.exec(task)?.[1]
const info = { actorId: actor.id, card }
if (mode === 'hold') info.browser = JSON.parse(run('browser', 'open', 'about:blank', '--json')).panelId
if (card && mode === 'done') run('board', 'comment', card, 'Fixture worker checked the evidence.')
fs.writeFileSync(path.join(control, actor.id.replace(/[^a-zA-Z0-9]/g, '_') + '.json'), JSON.stringify(info))
console.log('WORKER_READY', actor.id)
async function main() {
  while (!fs.existsSync(path.join(control, 'release'))) await new Promise(resolve => setTimeout(resolve, 100))
  if (mode === 'escalate') {
    run('agent', 'return', '--outcome', 'escalate', '--summary', 'The two sources conflict.', '--narrative', 'Two editions disagree.')
  } else {
    if (card) {
      let moved = false
      while (!moved) {
        try { run('board', 'move', card, 'Done'); moved = true }
        catch (error) {
          const message = String(error.stderr || error.message)
          if (!message.includes('paused')) throw error
          console.log('WORKER_PAUSED', message)
          fs.writeFileSync(path.join(control, 'paused'), message)
          await new Promise(resolve => setTimeout(resolve, 100))
        }
      }
    }
    run('agent', 'return', '--outcome', 'done', '--summary', 'Checked evidence and completed the assigned card.')
  }
  console.log('WORKER_RETURNED')
}
main().catch(error => { console.error(error); process.exitCode = 1 })
