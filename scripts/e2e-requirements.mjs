import { existsSync, readFileSync, realpathSync, statSync } from 'node:fs'
import path from 'node:path'
import { REQUIREMENT } from './eslint-rules/e2e-test-body.mjs'

const reqIds = (line) => [...new Set(line.match(/\bREQ-[\w.-]+(?=[\s,):|\]]|$)/g) ?? [])]
function acIds(line) {
  const ids = new Set()
  for (const match of line.matchAll(/\b(?:AC[ -]?|c)(\d+)(?:\s*[-–]\s*(?:AC[ -]?|c)?(\d+))?\b/gi)) {
    const start = Number(match[1])
    const end = Number(match[2] ?? start)
    if (end - start > 30) continue
    for (let index = start; index <= end; index++) ids.add(`AC${index}`)
  }
  return [...ids]
}
const rowParts = (line) => line.trim().split(/(?<!\\)\|/).slice(1, -1).map((cell) => cell.trim().replace(/^[*`]+|[*`]+$/g, ''))

export function requirementSection(text, id) {
  const lines = text.split(/\r?\n/)
  const table = lines.find((line) => rowParts(line)[0] === id)
  for (const [i, line] of lines.entries()) {
    const heading = line.match(/^(#{1,6})\s+(.*)/)
    if (!heading || !reqIds(heading[2]).includes(id)) continue
    const end = lines.findIndex((next, index) => index > i && new RegExp(`^#{1,${heading[1].length}}\\s`).test(next))
    return lines.slice(i, end < 0 ? lines.length : end).join('\n').trim()
  }
  const inline = lines.find((line) => /^\s*[-*]\s+/.test(line) && line.replace(/^\s*[-*]\s+[*`]*/, '').startsWith(id + ' '))
  return table?.trim() ?? inline?.trim() ?? null
}

function criterionTexts(section) {
  if (!section) return new Map()
  const explicit = new Map()
  for (const line of section.split('\n')) {
    const labeled = line.match(/^\s*(?:[-*]\s+)?\**AC[ -]?(\d+)\**[:.)\s–—-]+\s*(.+)/i)
    if (labeled) explicit.set(`AC${labeled[1]}`, labeled[2].replace(/^\*+/, '').trim())
  }
  const block = section.split(/(?:^|\n)\**Acceptance criteria\b[^\n]*\n/i)[1]
  if (block && explicit.size === 0) {
    const items = [...block.matchAll(/^ *(?:[-*]|\d+[.)]) +([^\n]+(?:\n {2,}[^\n]+)*)/gm)]
    items.forEach((match, index) => explicit.set(`AC${index + 1}`, match[1].replace(/\s+/g, ' ')))
  }
  return explicit
}

function statementOf(id, criterion) {
  const text = criterion.replaceAll('**', '').replace(/^[–—: ]+/, '').trim().replace(/[.;]+$/, '')
  if (REQUIREMENT.test(`${id}: ${text}.`)) return `${id}: ${text}.`
  const given = text.match(/^(?:Given .+?, )?when (.+?), then (.+)$/i)
  if (given) return `${id}: When ${given[1]}, the app shall ensure that ${given[2]}.`
  const condition = text.match(/^Given (.+?), then (.+)$/i)
  if (condition) return `${id}: When the stated condition applies (${condition[1]}), the app shall ensure that ${condition[2]}.`
  if (/^The .+? (?:MUST|must) /i.test(text)) return `${id}: ${text.replace(/\bmust\b/i, 'shall')}.`
  return null
}

export function draftRequirements(caseId, plan, requirements, borrowedRequirements = new Map()) {
  const lines = plan.split(/\r?\n/)
  const index = lines.findIndex((line) => rowParts(line)[0] === caseId)
  if (index < 0) return { drafts: [], needs: 'No plan case row.' }
  const row = lines[index]
  const mappings = lines.filter((line) => rowParts(line)[0] !== caseId &&
    rowParts(line).some((cell) => cell.split(/[ ,;]+/).includes(caseId)) && reqIds(line).length && acIds(line).length)
  const heading = lines.slice(0, index).reverse().find((line) => /^#+\s/.test(line) && reqIds(line).length) ?? ''
  const ids = reqIds([row, ...mappings].join(' '))
  const targets = ids.length ? ids : reqIds(heading)
  const criterionIds = acIds([row, ...mappings].join(' '))
  const drafts = []
  const criteria = []
  const manual = []
  for (const id of targets) {
    const section = borrowedRequirements.has(id) ? borrowedRequirements.get(id) : requirementSection(requirements, id)
    const available = criterionTexts(section)
    const selections = criterionIds.length ? criterionIds : available.size === 1 ? [...available.keys()] : []
    for (const criterion of selections) {
      const text = available.get(criterion)
      if (!text) {
        manual.push(`${id} ${criterion}`)
        continue
      }
      criteria.push({ requirement: id, criterion, text })
      const statement = statementOf(id, text)
      if (statement && REQUIREMENT.test(statement)) drafts.push({ status: 'draft', requirement: id, criterion, statement })
      else manual.push(`${id} ${criterion}`)
    }
  }
  if (manual.length) return { criteria, drafts, needs: `Confirm or draft EARS statements for ${manual.join(', ')}.` }
  return drafts.length ? { criteria, drafts } : { criteria, drafts, needs: 'Confirm the acceptance criterion or draft its EARS statement manually.' }
}

export function requirementReader(planReader, docsRoot) {
  const cache = new Map()
  return (plan) => {
    if (cache.has(plan)) return cache.get(plan)
    const text = planReader(plan)
    const linked = text.match(/^spec_doc:\s*['"]?([^\r\n'"]+\.md)['"]?\s*$/m)?.[1]
    const sibling = plan.replace(/ Test Plan\.md$/, ' Requirements.md')
    for (const candidate of [linked && path.resolve(path.dirname(plan), linked), sibling]) {
      if (candidate?.startsWith(docsRoot + path.sep) && !candidate.split(path.sep).includes('archive') &&
          existsSync(candidate) && realpathSync(candidate) === candidate && statSync(candidate).isFile()) {
        const content = candidate === plan ? text : readFileSync(candidate, 'utf8')
        cache.set(plan, content)
        return content
      }
    }
    cache.set(plan, text)
    return text
  }
}


export function draftStatusRows(records) {
  return records.filter((record) => Array.isArray(record.tests)).flatMap((record) => record.tests.map((test) => {
    const cases = test.context?.cases ?? []
    const drafts = cases.flatMap((item) => item.drafts ?? [])
    const needs = cases.map((item) => item.needs).filter(Boolean)
    return {
      test: test.test, title: test.title, drafts,
      needs: cases.length === 0 ? ['No traceable plan case. Draft and confirm a statement from the issue or contract.'] : needs,
    }
  }))
}
