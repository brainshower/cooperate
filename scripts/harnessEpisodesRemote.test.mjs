// Test Plan: optimization-capture §4.8.1
import fs from 'node:fs'
import path from 'node:path'
import { afterEach, beforeEach, expect, test } from 'vitest'
import { LAPTOP_HOME, SERVER_HOME, buildScenario, writeFixtures } from './harness-journal-fixture.mjs'
import { extractEpisodes } from './harness-episodes.mjs'
import { createEpisodeFileAccess } from './harnessEpisodesRemote.mjs'
import { makeTestTemp, testTempFolder } from './testTempFolder.mjs'

let root, input, ssh, before
beforeEach(() => {
  before = new Set(fs.readdirSync(testTempFolder()))
  root = makeTestTemp('episode-remote-')
  input = path.join(root, 'synthetic input')
  writeFixtures(input)
  ssh = path.join(root, 'ssh')
  fs.writeFileSync(ssh, `#!/bin/sh
while [ "$1" != -- ]; do shift; done
shift
case "$1" in
  fixture|build-box) shift; exec /bin/sh -c "$1";;
  blocked) exec sleep 2;;
  offline) echo "ssh: connect to host offline port 22: Connection refused" >&2; exit 255;;
  *) exit 42;;
esac
`, { mode: 0o755 })
})
afterEach(() => fs.rmSync(root, { recursive: true, force: true }))

test('T-I-24.2.01 an SSH journal has the same events and problem counts as a local one', () => {
  const stdout = [], stderr = []
  const options = { ssh, stdout: { write: text => stdout.push(text) }, stderr: { write: text => stderr.push(text) } }
  expect(extractEpisodes([`ssh://fixture${input}/server`, '--summary'], options), stderr.join('')).toBe(0)
  expect(extractEpisodes([path.join(input, 'server'), '--summary'], options), stderr.join('')).toBe(0)
  const [remote, local] = stdout.map(value => JSON.parse(value))
  expect(remote.events).toBe(local.events)
  expect(remote.fingerprints).toStrictEqual(local.fingerprints)
})

test('T-I-24.2.01 an unresponsive host times out with the requested path', () => {
  const stderr = []
  expect(extractEpisodes(['ssh://blocked/synthetic/journal', '--summary'], {
    ssh, timeout: 50, stdout: { write() {} }, stderr: { write: text => stderr.push(text) }
  })).toBe(2)
  expect(stderr.join('')).toContain('ssh://blocked/synthetic/journal: timed out')
})

test('T-U-24.2.02 the file adapter retrieves a transcript with spaces and apostrophes and leaves it alone', () => {
  const transcript = path.join(input, "a synthetic agent's transcript.jsonl")
  fs.writeFileSync(transcript, '{"type":"session","id":"synthetic"}\n')
  const remote = createEpisodeFileAccess({ ssh })
  try {
    const mapped = remote.mount('fixture', transcript)
    expect(remote.fs.readFileSync(mapped, 'utf8')).toBe(fs.readFileSync(transcript, 'utf8'))
    expect(remote.fs.existsSync(remote.mount('fixture', transcript + '.absent'))).toBe(false)
    expect(() => remote.mount('-oProxyCommand', transcript)).toThrow('configured SSH host')
  } finally { remote.close() }
})


// Points the laptop's remote "Date parser" chat at a made-up transcript file that the
// stand-in ssh serves, on the host the journal recorded in ws.runtime.connect.
function remoteTranscript(host) {
  const laptop = path.join(input, 'laptop')
  const session = buildScenario().laptop.transcripts.find(session => session.title === 'Date parser')
  const transcript = path.join(root, 'remote date parser.jsonl')
  fs.writeFileSync(transcript, session.tx.text())
  const locator = `cooperate-runtime://${host}` + transcript
  for (const day of fs.readdirSync(path.join(laptop, 'runs'))) {
    const folder = path.join(laptop, 'runs', day)
    for (const name of fs.readdirSync(folder)) {
      const file = path.join(folder, name)
      const content = fs.readFileSync(file, 'utf8')
      fs.writeFileSync(file, content.replaceAll(session.transcript, locator).replaceAll('"host":"build-box"', `"host":"${host}"`))
    }
  }
  return { laptop, session, transcript, locator }
}

function episodesOf(out) {
  return fs.readdirSync(out).filter(file => file.endsWith('.md')).map(file => ({ file, text: fs.readFileSync(path.join(out, file), 'utf8') }))
}

// The relative Markdown links of the episodes whose file is gone after the run, as paths
// from the output folder. The fixture deliberately deletes one chat's transcript, so a
// run is compared with the same journal read locally.
function deadLinks(out, episodes = episodesOf(out)) {
  const dead = []
  for (const { file, text } of episodes) {
    for (const [, href] of text.matchAll(/\]\(([^)\s]+)\)/g)) {
      if (href.startsWith('#') || /^[a-z][a-z0-9+.-]*:/i.test(href)) continue
      const target = path.resolve(out, decodeURI(href.replace(/%29/g, ')')))
      if (!fs.existsSync(target)) dead.push(`${file}: ${path.relative(out, target)}`)
    }
  }
  return dead
}

// The made-up homes of the fixture's local transcripts, mapped to where it wrote them.
const homes = () => ['--root', `${LAPTOP_HOME}=${path.join(input, 'hosts', 'travel-laptop')}`,
  '--root', `${SERVER_HOME}=${path.join(input, 'hosts', 'studio-mac')}`]

// Dead links of the same journal read from this computer, with no SSH involved.
function localDeadLinks(journal) {
  const out = path.join(root, 'local-episodes')
  const result = extract([journal, '--out', out, ...homes()])
  expect(result.status, result.stderr).toBe(0)
  const dead = new Set(deadLinks(out))
  fs.rmSync(out, { recursive: true, force: true })
  return dead
}

function extract(argv) {
  const stderr = []
  const status = extractEpisodes(argv, { ssh, stdout: { write() {} }, stderr: { write: text => stderr.push(text) } })
  return { status, stderr: stderr.join('') }
}

test('T-U-24.2.02 follows the recorded runtime host for an actual Pi transcript excerpt and links to where it lives', () => {
  const local = localDeadLinks(path.join(input, 'laptop'))
  const { laptop, session, transcript, locator } = remoteTranscript('build-box')
  const out = path.join(root, 'episodes')
  const result = extract([laptop, '--out', out, ...homes()])
  expect(result.status, result.stderr).toBe(0)
  const episodes = episodesOf(out)
  const excerpts = episodes.map(episode => episode.text).join('\n')
  expect(excerpts).toContain('The date parser test fails on build-box. Fix it.')
  expect(excerpts).toContain('`' + locator + '`')
  expect(fs.readFileSync(transcript, 'utf8')).toBe(session.tx.text())
  // The SSH copy is temporary: no episode names it, and every link still resolves.
  expect(episodes.filter(({ text }) => text.includes('harness-ssh')).map(({ file }) => file)).toStrictEqual([])
  expect(deadLinks(out, episodes).filter(link => !local.has(link))).toStrictEqual([])
  expect(fs.readdirSync(testTempFolder()).filter(name => name.startsWith('harness-ssh-'))
    .filter(name => !before.has(name))).toStrictEqual([])
})

test('T-U-24.2.02 an unreachable runtime host is named with the SSH reason in the episode and the run completes', () => {
  const { laptop, locator } = remoteTranscript('offline')
  const out = path.join(root, 'episodes')
  const result = extract([laptop, '--out', out])
  expect(result.status, result.stderr).toBe(0)
  const remote = episodesOf(out).filter(({ text }) => text.includes('The date parser') || text.includes(locator))
  expect(remote.length).toBeGreaterThan(0)
  const problem = remote.map(({ text }) => text.split('\n').find(line => line.startsWith('transcript not readable here:'))).filter(Boolean)
  expect(problem.length).toBeGreaterThan(0)
  for (const line of problem) {
    expect(line).toContain(locator)
    expect(line).toContain('Connection refused')
    expect(line).not.toMatch(/nothing is at|harness-ssh/)
  }
})

test('T-U-24.2.02 episodes from an SSH journal link to the remote journal, never to the temporary copy', () => {
  const local = localDeadLinks(path.join(input, 'laptop'))
  const out = path.join(root, 'episodes')
  const result = extract([`ssh://fixture${input}/laptop`, '--out', out, ...homes()])
  expect(result.status, result.stderr).toBe(0)
  const episodes = episodesOf(out)
  expect(episodes.length).toBeGreaterThan(5)
  expect(episodes.filter(({ text }) => text.includes('harness-ssh')).map(({ file }) => file)).toStrictEqual([])
  expect(deadLinks(out, episodes).filter(link => !local.has(link))).toStrictEqual([])
  const all = episodes.map(({ text }) => text).join('\n')
  expect(all).toContain(`ssh://fixture${input}/laptop/`)
})
