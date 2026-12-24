// Test Plan: optimization-capture §4.1.1
import { readdir, readFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import path from 'node:path'
import ts from 'typescript'
import { expect, test } from 'vitest'

test('T-U-24.1.03 keeps journal source free of network clients and telemetry sends', async () => {
  const root = fileURLToPath(new URL('.', import.meta.url))
  const forbiddenImport = /^(?:node:)?(?:net|https?|fetch)(?:\/|$)|analytics|telemetry|sentry/i
  const violations: string[] = []
  for (const filename of await readdir(root)) {
    if (!filename.endsWith('.ts') || filename.endsWith('.test.ts')) continue
    const source = ts.createSourceFile(filename, await readFile(path.join(root, filename), 'utf8'), ts.ScriptTarget.Latest, true)
    function inspect(node: ts.Node) {
      if ((ts.isImportDeclaration(node) || ts.isExportDeclaration(node))
        && node.moduleSpecifier && ts.isStringLiteral(node.moduleSpecifier) && forbiddenImport.test(node.moduleSpecifier.text)) {
        violations.push(filename + ' imports ' + node.moduleSpecifier.text)
      }
      if (ts.isCallExpression(node)) {
        const name = ts.isPropertyAccessExpression(node.expression) ? node.expression.name.getText(source) : node.expression.getText(source)
        const argument = node.arguments[0]
        if (name === 'fetch' || name === 'sendEvent'
          || ((name === 'require' || name === 'import') && argument && ts.isStringLiteral(argument) && forbiddenImport.test(argument.text))) {
          violations.push(filename + ' calls ' + name)
        }
      }
      ts.forEachChild(node, inspect)
    }
    inspect(source)
  }
  expect(violations).toStrictEqual([])
})
