// Phase 20 (CoOperate Rename), REQ-019. Test Plan: cooperate-rename
import { describe, expect, it } from 'vitest'
import { cooperateLight } from '../shared/themes/cooperateLight'
import { aboutPage, aboutWindowSize, formatBuildDetails } from './aboutPanel'

const timestamp = '2031-05-01T12:00:00.000Z'
const build = { commit: 'a1b2c3d', dirty: false, timestamp }

describe('About panel', () => {
  it('T-U-20.1.37 carries "© <current year> Planorama Labs"', () => {
    const html = aboutPage('CoOperate', '0.1.0-dev.1', build, '', cooperateLight, new Date(timestamp))
    expect(html).toContain('© 2031 Planorama Labs')
    expect(html).toContain('<h1>CoOperate</h1>')
    expect(html).toContain('Version 0.1.0-dev.1')
    expect(html).toContain(build.commit)
    expect(html).toContain(timestamp)
  })

  it('T-U-20.1.37 names neither the upstream publisher nor the product as copyright holder', () => {
    const html = aboutPage('CoOperate', '0.1.0-dev.1', build, '', cooperateLight)
    expect(html).toContain(`<footer>© ${new Date().getFullYear()} Planorama Labs</footer>`)
  })

  it('keeps About the same for clean and dirty builds', () => {
    const now = new Date(timestamp)
    expect(aboutPage('CoOperate', '0.1.0-dev.1', { ...build, dirty: true }, '', cooperateLight, now))
      .toBe(aboutPage('CoOperate', '0.1.0-dev.1', build, '', cooperateLight, now))
  })

  it('renders the selected palette and falls back for malformed theme colors', () => {
    const theme = { ...cooperateLight, app: { 'surface-0': '#faf1e6', 'text-primary': '</style>' } }
    const html = aboutPage('CoOperate', '0.1.0-dev.1', build, '', theme)
    expect(html).toContain('color-scheme:light;--surface-0:#faf1e6;')
    expect(html).toMatch(/--text-primary:#[0-9a-f]+;/i)
    expect(html).not.toContain('--text-primary:</style>')
  })

  it('makes the window larger on a 4K work area and fits small displays', () => {
    expect(aboutWindowSize({ width: 3840, height: 2072 })).toStrictEqual({ width: 660, height: 450 })
    expect(aboutWindowSize({ width: 1920, height: 1036 })).toStrictEqual({ width: 500, height: 350 })
    expect(aboutWindowSize({ width: 450, height: 330 })).toStrictEqual({ width: 450, height: 330 })
  })

  it('identifies dirty builds and builds without Git metadata', () => {
    expect(formatBuildDetails({ commit: 'a1b2c3d', dirty: true, timestamp }))
      .toBe(`commit a1b2c3d (dirty), built ${timestamp}`)
    expect(formatBuildDetails({ commit: 'unknown', dirty: false, timestamp }))
      .toBe(`commit unknown, built ${timestamp}`)
  })
})
