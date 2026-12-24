import iconButtonTitle from './scripts/eslint-rules/icon-button-title.mjs'
import iconCeiling from './scripts/eslint-rules/icon-button-title-ceilings.json' with { type: 'json' }
import { readFileSync } from 'node:fs'
// =============================================================================
// ESLint flat config.
//
// Goal: catch genuine bugs (React hooks misuse, unreachable code, fallthroughs)
// without drowning a large existing codebase in stylistic noise. Style-only and
// intentional-pattern rules (explicit `any`, empty `catch {}` blocks) are
// relaxed; correctness rules stay as errors so CI fails on real problems.
// =============================================================================

import js from '@eslint/js'
import tseslint from 'typescript-eslint'
import reactHooks from 'eslint-plugin-react-hooks'
import globals from 'globals'
import i18next from 'eslint-plugin-i18next'
import noHardcodedBrand from './scripts/eslint-rules/no-hardcoded-brand.mjs'
import noHardcodedMessage from './scripts/eslint-rules/no-hardcoded-message.mjs'
import playwright from 'eslint-plugin-playwright'
import e2eCaseId from './scripts/eslint-rules/e2e-case-id.mjs'
import e2eTestBody from './scripts/eslint-rules/e2e-test-body.mjs'
import e2ePurposeHeader from './scripts/eslint-rules/e2e-purpose-header.mjs'
import unitCaseId from './scripts/eslint-rules/unit-case-id.mjs'
import unitPurposeHeader from './scripts/eslint-rules/unit-purpose-header.mjs'
import unitRequirement from './scripts/eslint-rules/unit-requirement.mjs'
import vitest from '@vitest/eslint-plugin'
import testingLibrary from 'eslint-plugin-testing-library'
import { engineTestFiles, stressTestFiles } from './scripts/engineTests.mjs'

// Phase 20 REQ-017: text that may spell a renamed name (an old value) because it
// is something else with the same spelling. One list, shared with the residue
// check; each entry there says why.
const BRAND_ALLOW = JSON.parse(readFileSync(new URL('./scripts/brand-residue-allow.json', import.meta.url), 'utf8'))
  .entries.filter((entry) => entry.text && !entry.path && !entry.word).map((entry) => entry.text)

// Every rule in a config at warning level, keeping its options.
const asWarnings = (rules) => Object.fromEntries(Object.entries(rules).map(([name, setting]) =>
  [name, Array.isArray(setting) ? ['warn', ...setting.slice(1)] : setting === 'off' || setting === 0 ? setting : 'warn']))

// Unit tests (.agents/skills/unit-tests/references/standard.md §10). Every rule of the Vitest
// plugin is on, as warnings, unless listed here with the reason
// (Unit Test Review Plan §4.3).
// The tests change to meet the rules, not the other way round.
const VITEST_OFF = {
  'prefer-expect-assertions': 'Vitest documents expect.assertions for callback code, not every test; expect-expect covers assertion-free tests',
  'require-test-timeout': 'Vitest has a suite-wide testTimeout; its docs do not ask for one per test',
  'max-expects': 'no basis in the Vitest docs',
  'require-top-level-describe': 'no basis in the Vitest docs',
  'prefer-lowercase-title': 'titles start with a Test Plan case ID',
  'no-hooks': 'the Vitest docs use hooks',
  'no-importing-vitest-globals': 'contradicts prefer-importing-vitest-globals; the suite imports them',
  'prefer-to-be-truthy': 'contradicts prefer-strict-boolean-matchers, the stronger of the pair',
  'prefer-to-be-falsy': 'contradicts prefer-strict-boolean-matchers, the stronger of the pair',
  'prefer-called-times': 'contradicts prefer-called-once',
  'no-large-snapshots': 'the suite has no snapshot tests',
  'prefer-snapshot-hint': 'the suite has no snapshot tests',
  'consistent-test-filename': 'the Vitest config include globs decide which files are tests',
  'unbound-method': 'needs type information: on in the type-aware block below',
}
const VITEST_FORMATTING = /^padding-around-/ // whitespace only; ESLint deprecated its own formatting rules
const vitestRules = {
  ...Object.fromEntries(Object.keys(vitest.rules)
    .filter((rule) => !VITEST_OFF[rule] && !VITEST_FORMATTING.test(rule))
    .map((rule) => [`vitest/${rule}`, 'warn'])),
  // Vitest takes a failure message as expect's second argument.
  'vitest/valid-expect': ['warn', { maxArgs: 2 }],
  // prefer-describe-function-title asks for describe(fn); without type information valid-title
  // can't tell fn is a function, so it lets describe names be any value (its documented option).
  'vitest/valid-title': ['warn', { ignoreTypeOfDescribeName: true }],
  // Its fix turns vi.mock('x', factory) into vi.mock(import('x'), factory), which types the factory
  // against the module: a partial mock then fails the type check (B.1 let 234 through). The
  // warning stays, for the reviewer to convert with a factory of the right type (its documented option).
  'vitest/prefer-import-in-mock': ['warn', { fixable: false }],
}
const unitTestFiles = ['src/**/*.test.{ts,tsx,mjs}', 'src/**/*.itest.ts', 'scripts/**/*.test.mjs', 'e2e/fixtures/**/*.test.ts']
// The engine suites (`npm run test:engines`) are the unit test review's last batch (plan
// B.4): until then they keep their earlier lint settings, without the unit-test rules.
const engineFiles = [...engineTestFiles, ...stressTestFiles]

const i18nLiteralOptions = {
  mode: 'jsx-only',
  'jsx-attributes': { include: ['title', 'aria-label', 'aria-description', 'placeholder', 'alt', 'label', 'description', 'tooltip'] },
}

export default tseslint.config(
  {
    // Build output, deps, generated assets, and the runtime bundle.
    ignores: [
      'dist/**',
      'release/**',
      'build/**',
      'out/**',
      'node_modules/**',
      'coverage/**',
      '.stryker-tmp/**',
      'reports/engines/**',
      'reports/mutation/**',
      'test-results/**',
      '**/*.config.js',
      '**/*.config.ts',
      '**/*.config.mjs',
      'electron-builder.cjs',
      // The scripts' files, but not their folders, so the unit tests among them can be
      // linted with the unit-test rules (ESLint can't re-include a file in an ignored folder).
      'scripts/**/*',
      '!scripts/**/*.test.mjs',
      // The engine mutation suite was linted at the root, its configs aside; it keeps that under scripts/.
      '!scripts/mutation/**',
      'scripts/mutation/**/*.config.ts',
      // The skill's reference extension is a template: it names the extension
      // global through {{brand.pinned.*}} tokens filled at install, so its raw
      // source doesn't parse. Its filled output is tested
      // (src/skills/main/buildExtensionSkill.test.ts, src/main/extensionData/referenceUpgrade.integration.test.ts).
      'resources/skills/*/reference/**',
      'scripts/eslint-rules/**',
      // Sample extensions are their own JS/TS projects, not app source; don't
      // lint them with the app config.
      'examples/**',
      // Frozen source-engine and journal reference programs have their own toolchains.
      'src/test/fixtures/{connector-reference,journal-reference}/**',
      // Gitignored generated output / local worktrees — never app source.
      'dist-runtime/**',
      '.cooperate/**',
      '.dev-logs/**',
      'daemon-ws-*/**',
    ],
  },
  js.configs.recommended,
  ...tseslint.configs.recommended,
  {
    // The codebase carries many intentional `eslint-disable @typescript-eslint/
    // no-explicit-any` (and similar) directives for rules relaxed below. Leave
    // them in place instead of reporting/stripping them as "unused".
    linterOptions: { reportUnusedDisableDirectives: 'off' },
  },
  {
    files: ['src/**/*.{ts,tsx}', 'e2e/**/*.ts'],
    languageOptions: {
      ecmaVersion: 2022,
      sourceType: 'module',
      globals: { ...globals.browser, ...globals.node },
    },
    plugins: { 'react-hooks': reactHooks },
    rules: {
      // ---- Correctness (errors) ----
      ...reactHooks.configs.recommended.rules,
      'no-fallthrough': 'error',
      'no-cond-assign': ['error', 'except-parens'],
      'no-unsafe-optional-chaining': 'error',
      // Terminal/PTY/ANSI code legitimately matches control characters
      // (\x00, \x1b, \x07) in regexes — this is intentional, not a typo.
      'no-control-regex': 'off',

      // ---- Relaxed: intentional patterns in this codebase ----
      // `any` is used deliberately at native/electron/webview boundaries.
      '@typescript-eslint/no-explicit-any': 'off',
      // Empty `catch {}` / `catch { /* noop */ }` is a deliberate best-effort idiom.
      'no-empty': ['warn', { allowEmptyCatch: true }],
      '@typescript-eslint/no-empty-function': 'off',
      '@typescript-eslint/no-empty-object-type': 'off',
      // ts-expect-error / ts-ignore comments are used at typed-boundary casts.
      '@typescript-eslint/ban-ts-comment': 'off',
      // Non-null assertions appear at DOM/getElementById and known-present maps.
      '@typescript-eslint/no-non-null-assertion': 'off',
      // require() appears in a few native-module lazy loads.
      '@typescript-eslint/no-require-imports': 'off',

      // ---- Hygiene (warnings — visible, non-blocking) ----
      '@typescript-eslint/no-unused-vars': [
        'warn',
        { argsIgnorePattern: '^_', varsIgnorePattern: '^_', caughtErrors: 'none' },
      ],
      'react-hooks/exhaustive-deps': 'warn',
      'no-console': 'off',
    },
  },
  {
    // E2E tests lean on mocks/any and intentionally throw — relax further. (Unit tests
    // no longer do: an empty catch in a test swallows a failure.)
    files: ['e2e/**/*.ts'],
    ignores: ['e2e/fixtures/**/*.test.ts'],
    rules: {
      '@typescript-eslint/no-unused-vars': 'off',
      'no-empty': 'off',
    },
  },
  {
    // The engine suites' tests keep the relaxation all tests had before.
    files: engineFiles.map((glob) => [glob, '**/*.{ts,tsx}']),
    rules: {
      '@typescript-eslint/no-unused-vars': 'off',
      'no-empty': 'off',
    },
  },
  {
    // Unit, integration and harness tests (Vitest): the unit-tests standard. Warnings
    // while the suite is reviewed (the unit test review plan); they become errors once
    // every file lints clean. A deliberate exception is a line-level disable that says
    // why: `// eslint-disable-next-line vitest/<rule> -- <reason>`.
    files: unitTestFiles,
    ignores: engineFiles,
    languageOptions: { globals: { ...globals.browser, ...globals.node } },
    linterOptions: { reportUnusedDisableDirectives: 'warn' },
    plugins: { vitest, unit: { rules: { 'case-id': unitCaseId, 'purpose-header': unitPurposeHeader, requirement: unitRequirement } } },
    rules: {
      ...vitestRules,
      // The header, case-ID and requirement-statement rules (standard §4–§5).
      'unit/purpose-header': 'warn',
      'unit/case-id': 'warn',
      'unit/requirement': 'warn',
      '@typescript-eslint/no-unused-vars': ['warn', { argsIgnorePattern: '^_', varsIgnorePattern: '^_', caughtErrors: 'none' }],
      'no-empty': ['warn', { allowEmptyCatch: false }],
      // No loops around assertions (standard §6): several inputs are it.each / it.for rows.
      'no-restricted-syntax': ['warn',
        ...['ForStatement', 'ForOfStatement', 'ForInStatement', 'WhileStatement', 'DoWhileStatement'].map((loop) => ({
          selector: `${loop} CallExpression[callee.name='expect']`,
          message: 'An assertion inside a loop: make each input an it.each / it.for row (.agents/skills/unit-tests/references/standard.md §6).',
        })),
        {
          selector: "CallExpression[callee.property.name='forEach'] CallExpression[callee.name='expect']",
          message: 'An assertion inside forEach: make each input an it.each / it.for row (.agents/skills/unit-tests/references/standard.md §6).',
        },
      ],
    },
  },
  {
    // Unit tests with type information: a promise a test doesn't await can let it pass
    // without checking anything.
    files: ['src/**/*.test.{ts,tsx}', 'src/**/*.itest.ts'],
    // Each of these two shares its name with a .test.ts beside it, so TypeScript keeps only
    // the .ts one and the project service can't find them; a review finding renames them.
    ignores: [...engineFiles, 'src/preload/extensionHost.test.tsx', 'src/renderer/context/contributors/kanban.test.tsx'],
    languageOptions: { parserOptions: { projectService: true, tsconfigRootDir: import.meta.dirname } },
    rules: {
      '@typescript-eslint/no-floating-promises': 'warn',
      '@typescript-eslint/await-thenable': 'warn',
      '@typescript-eslint/no-misused-promises': 'warn',
      'vitest/unbound-method': 'warn',
    },
  },
  {
    files: ['e2e/fixtures/**/*.test.ts'],
    languageOptions: { parserOptions: { project: './config/tsconfig.e2e.json', tsconfigRootDir: import.meta.dirname } },
    rules: {
      '@typescript-eslint/no-floating-promises': 'warn',
      '@typescript-eslint/await-thenable': 'warn',
      '@typescript-eslint/no-misused-promises': 'warn',
      'vitest/unbound-method': 'warn',
    },
  },
  {
    // Component tests: Testing Library's rules (standard §8).
    files: ['src/**/*.test.tsx'],
    plugins: { 'testing-library': testingLibrary },
    rules: asWarnings(testingLibrary.configs['flat/react'].rules),
  },
  {
    // The E2E standard (.agents/skills/e2e-tests/references/standard.md §8): the Playwright
    // recommended set, no-floating-promises (a missing await silently skips a check)
    // and the project's case-ID and header rules. Warnings while the suite is
    // reviewed (e2e-review); they become errors once every file is
    // reviewed and lints clean. A deliberate exception is a line-level disable that
    // says why: `// eslint-disable-next-line playwright/<rule> -- <reason>`.
    files: ['e2e/**/*.ts'],
    // The Vitest files among the fixtures have the unit-test rules instead.
    ignores: ['e2e/fixtures/**/*.test.ts'],
    languageOptions: { parserOptions: { project: './config/tsconfig.e2e.json', tsconfigRootDir: import.meta.dirname } },
    plugins: { playwright, e2e: { rules: { 'case-id': e2eCaseId, 'purpose-header': e2ePurposeHeader, ...e2eTestBody } } },
    rules: {
      ...asWarnings(playwright.configs['flat/recommended'].rules),
      // The plugin's opt-in rules: on unless Playwright's own docs contradict them
      // (E2E Traceability Plan §4.2).
      // The tests change to meet them, not the other way round. Off, with the reason:
      // no-hooks and require-soft-assertions (the docs use hooks and make soft
      // assertions optional), no-template-literal-title (the docs' parameterized
      // tests build titles that way), prefer-lowercase-title (titles start with a
      // case ID), require-tags (the docs tag exceptions, not every test),
      // require-top-level-describe and max-expects (no basis in the docs; a journey
      // asserts at each step), no-slowed-test (test.slow is a documented annotation).
      ...asWarnings(Object.fromEntries([
        'no-commented-out-tests', 'no-export', 'no-get-by-title', 'no-test-return-statement',
        'require-annotation-reason', 'prefer-ending-with-an-expect', 'require-hook',
        'prefer-native-locators', 'prefer-comparison-matcher', 'prefer-equality-matcher',
        'prefer-to-be', 'prefer-to-contain', 'require-to-pass-timeout', 'require-to-throw-message',
        'no-nth-methods', 'no-raw-locators', 'prefer-strict-equal', 'no-magic-timeouts',
        'no-action-timeout',
      ].map((rule) => [`playwright/${rule}`, 'error']))),
      '@typescript-eslint/no-floating-promises': 'warn',
      'e2e/case-id': 'warn',
      'e2e/purpose-header': 'warn',
      ...Object.fromEntries(Object.keys(e2eTestBody).map((rule) => [`e2e/${rule}`, 'warn'])),
    },
  },
  {
    // Brand centralization: the product name comes from resources/brand/brand.json.
    // Tests are exempt — they name their own data and assert rendered English.
    files: ['src/**/*.{ts,tsx}'],
    ignores: ['**/*.test.{ts,tsx}', '**/*.itest.ts', '**/__tests__/**', '**/__fixtures__/**', '**/*.test-support.ts', '**/test-support/**', 'src/test/**'],
    plugins: { brand: { rules: { 'no-hardcoded-brand': noHardcodedBrand } } },
    rules: {
      // Phase 20 REQ-017: also every renamed name (Requirements §7.1), old and
      // new spelling. Each allow entry says why the text may spell one.
      'brand/no-hardcoded-brand': ['error', {
        renamedNames: true,
        allow: BRAND_ALLOW,
      }],
    },
  },
  {
    // The change-author kind 'cate' is stored in extension data files and in
    // declarations ("setBy": "cate"): a stored id (Requirements §3.2 item 2).
    files: ['src/shared/extensionData.ts', 'src/shared/extensionDeclaration.ts', 'src/shared/dataFormat.ts', 'src/shared/extension-host-api.d.ts',
      'src/main/extensionData/{changeDelivery,extensionDataService,fieldChecks,types,upgrades}.ts'],
    rules: {
      'brand/no-hardcoded-brand': ['error', { renamedNames: true, allow: [...BRAND_ALLOW, '^cate$', '"setBy" can only be "cate"'] }],
    },
  },
  {
    // Phase 4 REQ-018 (Ask Channel): an agent's ask gets its OS banner from main, one per ask
    // record (src/main/ipc/notifications.ts). The agent chat's renderer must not bring back its
    // own waiting banner (the pre-Phase 4 notifyWaiting / waitingNotified span producer), nor
    // send any OS banner itself. Tests are left out: this block's options would replace the
    // unit-test block's loop rule there.
    files: ['src/agent/renderer/**/*.{ts,tsx}'],
    ignores: ['**/*.test.{ts,tsx}', '**/*.itest.ts', '**/__tests__/**', '**/*.test-support.ts', '**/test-support/**'],
    rules: {
      'no-restricted-syntax': ['error',
        {
          selector: "Identifier[name=/^(notifyWaiting|waitingNotified)$/]",
          message: 'The agent chat no longer sends its own waiting banner: main delivers one OS banner per ask record (Phase 4 REQ-018; src/main/ipc/notifications.ts).',
        },
        {
          selector: "Identifier[name='sendOsNotification']",
          message: 'The agent chat sends no OS banner of its own: an ask\'s banner comes from main (Phase 4 REQ-018; src/main/ipc/notifications.ts).',
        },
      ],
    },
  },
  {
    // i18n (phase 3 complete): hardcoded UI text is an error in every renderer
    // folder. Text comes from src/shared/i18n/locales/en. The per-folder
    // ceilings in scripts/eslint-rules/i18n-literal-ceilings.json are all 0 and are
    // checked by `npm run lint:i18n-ceilings`.
    files: ['src/renderer/**/*.tsx', 'src/agent/renderer/**/*.tsx'],
    ignores: ['**/*.test.tsx', '**/__tests__/**'],
    plugins: { i18next, ui: { rules: { 'icon-button-title': iconButtonTitle } } },
    rules: { 'i18next/no-literal-string': ['error', i18nLiteralOptions], 'ui/icon-button-title': iconCeiling.maximum === 0 ? 'error' : 'warn' },
  },
  {
    // i18n outside JSX: a message a person, an agent or extension code reads (an error, a
    // refusal, an issue, a band line, an actor's name) comes from src/shared/i18n. Warnings,
    // metered per file by `npm run lint:i18n-ceilings` against
    // scripts/eslint-rules/i18n-message-ceilings.json: a file may not gain one. Log lines and the
    // agent's tool-schema descriptions are not checked.
    files: ['src/{main,shared,cli,preload,runtime}/**/*.ts', 'src/agent/{main,extensions}/**/*.ts', 'src/skills/main/**/*.ts', 'src/renderer/**/*.ts', 'src/agent/renderer/**/*.ts'],
    ignores: ['**/*.test.ts', '**/*.itest.ts', '**/*.d.ts', '**/__tests__/**', '**/__fixtures__/**', '**/*.test-support.ts', '**/test-support/**', '**/testServers/**', 'src/main/sources/engines/stress/**'],
    plugins: { messages: { rules: { 'no-hardcoded-message': noHardcodedMessage } } },
    rules: { 'messages/no-hardcoded-message': 'warn' },
  },
)
