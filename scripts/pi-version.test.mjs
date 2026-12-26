// Pi version pins and the CI jobs that check them
// Test Plan: phase-3b-pi-runtime §4.1
// NO-TRACE: the split of the unit tests across CI jobs came after the plan.
import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'

const read = (file) => readFileSync(new URL(`../${file}`, import.meta.url), 'utf8')

describe('Pi upgrade gate', () => {
  it('T-U-3b.1.07 keeps the three exact pins, lockfile and generated runtime version in agreement', () => {
    const pkg = JSON.parse(read('package.json'))
    const lock = JSON.parse(read('package-lock.json'))
    const version = read('src/runtime/piVersion.ts').match(/PI_VERSION = '([^']+)'/)?.[1]
    expect(version).toMatch(/^\d+\.\d+\.\d+$/)
    for (const name of ['pi-ai', 'pi-agent-core', 'pi-coding-agent']) {
      const key = `@earendil-works/${name}`
      expect(pkg.dependencies[key] ?? pkg.devDependencies[key]).toBe(version)
      expect(lock.packages[`node_modules/${key}`].version).toBe(version)
      const root = lock.packages['']
      expect(root.dependencies[key] ?? root.devDependencies[key]).toBe(version)
    }
  })

  it('T-U-3b.1.35 runs the normal test suite on macOS and Linux with Node >=22.19', () => {
    const ci = read('.github/workflows/ci.yml')
    // Windows joins when CoOperate is built for it.
    expect(ci).toContain('os: [macos-latest, ubuntu-latest]')
    expect(ci).toContain('run: npm run test')
    expect(ci).toContain('npm run pi:tarball')
    expect(ci).toContain('node scripts/pi-rpc-smoke.mjs')
    const versions = [...ci.matchAll(/node-version:\s*['"]?(\d+)\.(\d+)\.(\d+)/g)]
    expect(versions.length).toBeGreaterThan(0)
    for (const [, major, minor] of versions) {
      expect(Number(major)).toBe(22)
      expect(Number(minor)).toBeGreaterThanOrEqual(19)
    }
  })

  // Requirement: CI shall run every part of the split unit tests, and the app driver test again with the build.
  it('runs every unit test part, and the app driver test again after the build', () => {
    const ci = read('.github/workflows/ci.yml')
    const parts = ci.match(/shard: \[(.+)\]/)?.[1].split(',').map((part) => part.trim().replaceAll("'", ''))
    expect(parts).toStrictEqual(['1/2', '2/2'])
    expect(ci).toContain('run: npm run test -- --shard=${{ matrix.shard }}')
    const appDriver = ci.indexOf('run: npm run test -- scripts/app-driver.test.mjs')
    expect(appDriver).toBeGreaterThan(ci.indexOf('run: npm run build'))
    expect(ci).toContain("EXPECT_BUILT_APP: '1'")
  })
})
