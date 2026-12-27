// Unit-test lint rules — the header, case-ID and requirement-statement checks, and the project config for mocks
// NO-TRACE: review tooling with no Test Plan; specified by the Unit Test Review Plan §6.2 and
// .agents/skills/unit-tests/references/standard.md §4–§5.
import { Linter } from 'eslint'
import tseslint from 'typescript-eslint'
import { describe, expect, it } from 'vitest'
import caseId from './eslint-rules/unit-case-id.mjs'
import purposeHeader from './eslint-rules/unit-purpose-header.mjs'
import requirement from './eslint-rules/unit-requirement.mjs'

const linter = new Linter()
const lint = (code, rule) =>
  linter.verify(code, {
    files: ['**/*.ts'],
    languageOptions: { parser: tseslint.parser },
    plugins: { unit: { rules: { 'case-id': caseId, 'purpose-header': purposeHeader, requirement } } },
    rules: { [`unit/${rule}`]: 'warn' },
  }, 'src/sample.test.ts').map((message) => message.messageId)

const TRACED = '// Locks — who may take a held lock\n// Test Plan: lock-store §2.1\n\n'
const UNTRACED = '// Locks — who may take a held lock\n// NO-TRACE: a helper with no plan case\n\n'
const REQ = '// Requirement: REQ-012: When a second session requests a held lock, the lock store shall reject it.\n'

describe('unit/case-id', () => {
  it.each(['T-U-030 x', 'T-I-12 x', 'T-U-3.2.01 x', 'T-U-5B.2.48 x', 'T-I-12.D2.05 x', 'T-U-12.1.W1.01 x', 'T-U-3.3.30b x', 'AUX-24.1.02 x', 'rejects a held lock'])('accepts the title "%s": an ID shape in the grammar, or no ID', (title) => {
    expect(lint(`it('${title}', () => {})`, 'case-id')).toStrictEqual([])
  })

  it('checks it, test and describe with their modifiers, and templates by their literal start', () => {
    expect(lint("describe('T-U-030: a group', () => {})", 'case-id')).toStrictEqual(['colon'])
    expect(lint("test.skip('T-U-030: x', () => {})", 'case-id')).toStrictEqual(['colon'])
    expect(lint("it.skipIf(slow)('T-U-030: x', () => {})", 'case-id')).toStrictEqual(['colon'])
    expect(lint("it.each([1, 2])('T-U-030: %s', (n) => {})", 'case-id')).toStrictEqual(['colon'])
    expect(lint('it(`T-U-030: ${kind}`, () => {})', 'case-id')).toStrictEqual(['colon'])
    expect(lint('it(`${kind} T-U-030 x`, () => {})', 'case-id')).toStrictEqual([])
  })

  it('fixes a colon after the ID to a single space, in strings and templates', () => {
    const fix = (code) => linter.verifyAndFix(code, {
      files: ['**/*.ts'], languageOptions: { parser: tseslint.parser }, plugins: { unit: { rules: { 'case-id': caseId } } }, rules: { 'unit/case-id': 'warn' },
    }, 'src/sample.test.ts').output
    expect(fix("it('T-U-030: rejects a held lock', () => {})")).toBe("it('T-U-030 rejects a held lock', () => {})")
    expect(fix('describe("T-U-23.1.05:  refuses", () => {})')).toBe('describe("T-U-23.1.05 refuses", () => {})')
    expect(fix('it(`T-U-030:${kind} rejects`, () => {})')).toBe('it(`T-U-030 ${kind} rejects`, () => {})')
    expect(fix("it('T-U-031/032 rejects', () => {})")).toBe("it('T-U-031/032 rejects', () => {})")
  })

  it('flags a colon after the ID, paired IDs and a second ID', () => {
    expect(lint("it('T-U-030: rejects a held lock', () => {})", 'case-id')).toStrictEqual(['colon'])
    expect(lint("it('T-U-031/032 rejects a held lock', () => {})", 'case-id')).toStrictEqual(['paired'])
    expect(lint("it('T-U-031 T-U-032 rejects a held lock', () => {})", 'case-id')).toStrictEqual(['several'])
  })

  it.each(['T-E-001 x', 'T-S-010 x', 'REQ-012 x', 'A-U-03 x', 'C-4 x', 'T-U-3.2 x', 'T-U-030'])('flags "%s": an ID outside the unit grammar (another layer, a requirement ID or a bare ID)', (title) => {
    expect(lint(`it('${title}', () => {})`, 'case-id')).toStrictEqual(['shape'])
  })

  it('ignores calls that are not tests: other functions, and a test with no title literal', () => {
    expect(lint("expect('T-U-030: x').toBe('T-U-030: x')", 'case-id')).toStrictEqual([])
    expect(lint('it(title, () => {})', 'case-id')).toStrictEqual([])
  })

  it('accepts a Covers line that lists case IDs in the grammar, separated by commas', () => {
    expect(lint("// Covers: T-U-031, T-U-23.1.05\nit('rejects a held lock', () => {})", 'case-id')).toStrictEqual([])
  })

  it.each(['// Covers: T-U-031 and T-U-032', '// Covers: T-E-001', '// Covers:', '// Covers: T-U-031,T-U-032'])('flags the Covers line "%s"', (line) => {
    expect(lint(`${line}\nit('rejects a held lock', () => {})`, 'case-id')).toStrictEqual(['coversShape'])
  })
})

describe('unit/purpose-header', () => {
  it('accepts a traced, an untraced and a mixed file with the lines each needs', () => {
    expect(lint(`${TRACED}it('T-U-030 rejects a held lock', () => {})`, 'purpose-header')).toStrictEqual([])
    expect(lint(`${UNTRACED}it('rejects a held lock', () => {})`, 'purpose-header')).toStrictEqual([])
    const both = '// Locks — who may take a held lock\n// Test Plans: lock-store §2.1, lock-ui §3\n// NO-TRACE: the parser cases have no plan case\n\n'
    expect(lint(`${both}it('T-U-030 x', () => {})\nit('parses a holder', () => {})`, 'purpose-header')).toStrictEqual([])
  })

  it('counts a test as traced when an enclosing describe carries the ID', () => {
    expect(lint(`${TRACED}describe('T-U-030 a held lock', () => { it('is refused', () => {}) })`, 'purpose-header')).toStrictEqual([])
  })

  it('counts a test that cites a case on a Covers line, or sits in a describe that does, as traced', () => {
    expect(lint(`${TRACED}// Covers: T-U-030\nit('shows the refusal', () => {})`, 'purpose-header')).toStrictEqual([])
    expect(lint(`${TRACED}// Covers: T-U-030\ndescribe('a held lock', () => { it('is refused', () => {}) })`, 'purpose-header')).toStrictEqual([])
    expect(lint(`${UNTRACED}// Covers: T-U-030\nit('shows the refusal', () => {})`, 'purpose-header')).toStrictEqual(['plan'])
  })

  it('reads only a "Covers:" line as a citation, not prose that starts with the word', () => {
    expect(lint(`${UNTRACED}// Covers the empty case too\nit('rejects an empty name', () => {})`, 'purpose-header')).toStrictEqual([])
    expect(lint(`${UNTRACED}// Covers the empty case too\nit('rejects an empty name', () => {})`, 'case-id')).toStrictEqual([])
  })

  it('allows the environment directive and a disable comment before the header', () => {
    expect(lint(`// @vitest-environment jsdom\n${UNTRACED}it('x', () => {})`, 'purpose-header')).toStrictEqual([])
  })

  it('flags a file with no header, or a header without a subject line', () => {
    expect(lint("import { it } from 'vitest'\nit('x', () => {})", 'purpose-header')).toStrictEqual(['missing'])
    expect(lint("// NO-TRACE: a helper\nit('x', () => {})", 'purpose-header')).toStrictEqual(['subject'])
  })

  it('flags a traced test without a Test Plan line and an untraced test without NO-TRACE', () => {
    expect(lint(`${UNTRACED}it('T-U-030 x', () => {})`, 'purpose-header')).toStrictEqual(['plan'])
    expect(lint(`${TRACED}it('x', () => {})`, 'purpose-header')).toStrictEqual(['noTrace'])
  })

  it('flags a Test Plan line that is not key §section, and a NO-TRACE with no reason', () => {
    expect(lint(`// Locks — x\n// Test Plan: Lock Store Test Plan.md\n\nit('T-U-030 x', () => {})`, 'purpose-header')).toStrictEqual(['planShape'])
    expect(lint(`// Locks — x\n// Test Plan §4.1.1: docs/Lock Store Test Plan.md\n\nit('T-U-030 x', () => {})`, 'purpose-header')).toStrictEqual(['planShape'])
    expect(lint(`// Locks — x\n// NO-TRACE:\n\nit('x', () => {})`, 'purpose-header')).toStrictEqual(['noTraceShape'])
  })
})

describe('unit/requirement', () => {
  it('accepts a statement directly above the traced test, confirmed or draft, with or without REQ IDs', () => {
    expect(lint(`${TRACED}${REQ}it('T-U-030 x', () => {})`, 'requirement')).toStrictEqual([])
    expect(lint(`${TRACED}// Requirement (draft): While offline, the lock store shall refuse new locks.\nit('T-U-030 x', () => {})`, 'requirement')).toStrictEqual([])
    expect(lint(`${TRACED}// Requirement: The lock store shall reject a held lock.\nit('T-U-030 x', () => {})`, 'requirement')).toStrictEqual([])
  })

  it('accepts a design-gap statement, draft or confirmed against its Design Gaps entry', () => {
    expect(lint(`${TRACED}// Requirement (draft): DGAP-039: The trust dialog's path shall read at least 4.5 : 1.\nit('T-U-030 x', () => {})`, 'requirement')).toStrictEqual([])
    expect(lint(`${TRACED}// Requirement: DGAP-039: The trust dialog's path shall read at least 4.5 : 1.\nit('T-U-030 x', () => {})`, 'requirement')).toStrictEqual([])
  })

  it('reads a statement wrapped over several comment lines, beside a Covers line', () => {
    const wrapped = '// Covers: T-U-031\n// Requirement: REQ-012: When a second session requests a held lock,\n//   the lock store shall reject it with the holder\'s name.\n'
    expect(lint(`${TRACED}${wrapped}it('T-U-030 x', () => {})`, 'requirement')).toStrictEqual([])
  })

  it('takes the statement from the describe that carries the ID', () => {
    expect(lint(`${TRACED}${REQ}describe('T-U-030 a held lock', () => { it('is refused', () => {}) })`, 'requirement')).toStrictEqual([])
    expect(lint(`${TRACED}describe('T-U-030 a held lock', () => { it('is refused', () => {}) })`, 'requirement')).toStrictEqual(['missing'])
  })

  it('asks a test that only cites a case on a Covers line for its own statement', () => {
    expect(lint(`${TRACED}// Covers: T-U-030\nit('shows the refusal', () => {})`, 'requirement')).toStrictEqual(['missing'])
    expect(lint(`${TRACED}// Covers: T-U-030\n${REQ}it('shows the refusal', () => {})`, 'requirement')).toStrictEqual([])
    expect(lint(`${TRACED}// Covers: T-U-030\n${REQ}describe('a held lock', () => { it('is refused', () => {}) })`, 'requirement')).toStrictEqual([])
  })

  it('flags a traced test with no statement, or one separated from it by a blank line', () => {
    expect(lint(`${TRACED}it('T-U-030 x', () => {})`, 'requirement')).toStrictEqual(['missing'])
    expect(lint(`${TRACED}${REQ}\nit('T-U-030 x', () => {})`, 'requirement')).toStrictEqual(['missing'])
  })

  it('flags a statement that is not in the EARS template', () => {
    expect(lint(`${TRACED}// Requirement: locks work\nit('T-U-030 x', () => {})`, 'requirement')).toStrictEqual(['shape'])
    expect(lint(`${TRACED}// Requirement: When a lock is held the store rejects it\nit('T-U-030 x', () => {})`, 'requirement')).toStrictEqual(['shape'])
  })

  it('leaves untraced tests alone', () => {
    expect(lint(`${UNTRACED}it('rejects a held lock', () => {})`, 'requirement')).toStrictEqual([])
  })
})

describe('the project config for vitest/prefer-import-in-mock', () => {
  // A partial mock's factory doesn't match the module's type once the path is import('…'), so
  // --fix must leave the call alone; the warning stays for the reviewer to convert it by hand.
  // The real config, without type information: this rule doesn't use it, and loading it for the
  // whole project takes about 2 GB, which timed the test out on small CI machines.
  it('flags a string-path vi.mock but leaves it for the reviewer under --fix', { timeout: 60_000 }, async () => {
    const { ESLint } = await import('eslint')
    const eslint = new ESLint({
      cwd: process.cwd(),
      fix: true,
      overrideConfig: { languageOptions: { parserOptions: { projectService: false } } },
      ruleFilter: ({ ruleId }) => ruleId === 'vitest/prefer-import-in-mock',
    })
    const code = "import { vi } from 'vitest'\nvi.mock('./store', () => ({ load: () => 1 }))\n"
    const [result] = await eslint.lintText(code, { filePath: 'src/shared/agentErrorMessage.test.ts' })
    expect(result.output).toBeUndefined()
    expect(result.messages.map((message) => message.ruleId)).toStrictEqual(['vitest/prefer-import-in-mock'])
  })
})
