// Test Plan: map-panel §4.1.1
import fs from 'fs'
import path from 'path'
import { expect, test } from 'vitest'
import * as nodeFile from './nodeFile'
import * as cardFile from '../boards/cardFile'
import * as history from './history'
import * as boardHistory from '../boards/history'
import * as paths from './paths'
import * as boardPaths from '../boards/boardPaths'
import * as errors from './errors'
import * as boardErrors from '../boards/errors'
test('T-U-5B.1.01 T-U-5B.1.02 every moved export resolves identically through boards re-exports', () => {
  for (const [neutral, legacy] of [[nodeFile, cardFile], [history, boardHistory], [paths, boardPaths], [errors, boardErrors]]) {
    expect(Object.keys(legacy)).toStrictEqual(Object.keys(neutral))
    for (const key of Object.keys(neutral)) expect((legacy as Record<string, unknown>)[key]).toBe((neutral as Record<string, unknown>)[key])
  }
})
test('T-U-5B.1.03 map source never imports boards', () => {
  for (const folder of ['src/main/maps', 'src/renderer/map', 'src/agent/extensions/cooperate-map']) {
    const root = path.resolve(folder)
    expect(fs.existsSync(root)).toBe(true)
    const files = fs.readdirSync(root, { recursive: true }).filter(name => /\.tsx?$/.test(String(name)) && !String(name).includes('.test'))
    expect(files.length).toBeGreaterThan(0)
    for (const file of files) expect(fs.readFileSync(path.join(root, String(file)), 'utf8')).not.toMatch(/(?:from\s+|import\s*(?:\(\s*)?|require\s*\(\s*)['"][^'"]*(?:boards|kanban)\//)
  }
})
