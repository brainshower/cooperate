// @vitest-environment node
// Test Plan: map-panel §4.2
import { readFileSync, readdirSync } from 'node:fs'
import { expect, test } from 'vitest'
const source = (file: string) => readFileSync(new URL(file, import.meta.url), 'utf8')
test('T-U-5B.2.36 no canvas link or face related mark', () => { expect(source('./NodeFace.tsx')).not.toMatch(/(?:node\.(?:related|links)|data-related|LinkSimple|Bezier|<line)/); expect(source('./MapView.tsx')).not.toMatch(/<line|data-related-edge/) })
test('T-U-5B.2.52 no body mark on the face', () => { expect(source('./NodeFace.tsx')).not.toMatch(/node\.description|hasBody|body.mark|FileText/) })
test('T-U-5B.2.65 title bar has no up-chevron', () => { for (const file of ['./Breadcrumb.tsx', './MapView.tsx', '../panels/MapPanel.tsx']) expect(source(file)).not.toMatch(/CaretUp|ChevronUp|ArrowUp.*size=/) })
test('T-U-5B.2.121 view state never writes browser storage or settings', () => { const files = readdirSync(new URL('.', import.meta.url)).filter(file => /\.tsx?$/.test(file) && !file.includes('.test')); expect(files.length).toBeGreaterThan(7); for (const file of files) expect(source(`./${file}`)).not.toMatch(/localStorage|sessionStorage|setSetting\(|settingsSet|persist\(/) })
