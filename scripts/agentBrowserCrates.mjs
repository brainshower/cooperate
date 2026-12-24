// =============================================================================
// agent-browser's Rust crates. The npm package agent-browser ships ready-built
// programs (node_modules/agent-browser/bin), compiled from Rust with crates
// whose license notices the package doesn't carry. The crate list, each
// crate's license and its texts are fetched once per agent-browser version by
// scripts/agent-browser-crates.mjs (npm run licenses:agent-browser) into
// resources/licenses/agent-browser/; third-party-notices.mjs reads them from there with
// no network. The pure parts live here.
// =============================================================================

import path from 'node:path'
import { PERMISSIVE } from './thirdPartyNotices.mjs'

/** The crate list, from the app root. */
export const CRATE_LIST_FILE = 'resources/licenses/agent-browser/crates.json'

const CRATES_IO = /^(registry\+https:\/\/github\.com\/rust-lang\/crates\.io-index|sparse\+https:\/\/index\.crates\.io\/)$/

/** The crates in a Cargo.lock: `crates` from crates.io (with their checksums),
 *  `others` from anywhere else. The workspace's own crates have no source and are left out. */
export function parseCargoLock(text) {
  const crates = []
  const others = []
  for (const block of text.split(/^\[\[package\]\]$/m).slice(1)) {
    const field = name => block.match(new RegExp(`^${name} = "([^"]*)"`, 'm'))?.[1]
    const [name, version, source, checksum] = ['name', 'version', 'source', 'checksum'].map(field)
    if (!source) continue
    if (CRATES_IO.test(source)) crates.push({ name, version, checksum })
    else others.push({ name, version, source })
  }
  return { crates, others }
}

// --- License expressions -----------------------------------------------------

/** An SPDX expression as its alternatives, each the list of licenses that apply
 *  together. The old slash form (`MIT/Apache-2.0`) reads as OR. */
export function licenseAlternatives(expression) {
  const tokens = String(expression).replace(/\//g, ' OR ').replace(/([()])/g, ' $1 ').trim().split(/\s+/)
  let at = 0
  const orExpr = () => {
    let out = andExpr()
    while (tokens[at] === 'OR') { at += 1; out = [...out, ...andExpr()] }
    return out
  }
  const andExpr = () => {
    let out = atom()
    while (tokens[at] === 'AND') {
      at += 1
      const right = atom()
      out = out.flatMap(left => right.map(r => [...left, ...r]))
    }
    return out
  }
  const atom = () => {
    if (tokens[at] === '(') {
      at += 1
      const inner = orExpr()
      at += 1
      return inner
    }
    let id = tokens[at++]
    if (tokens[at] === 'WITH') { id = `${id} WITH ${tokens[at + 1]}`; at += 2 }
    return [[id]]
  }
  return orExpr()
}

const baseOf = term => term.split(' WITH ')[0]

/** Licenses that a license text is, recognized by wording from its body, not
 *  its name alone: a file that only names a license ("licensed under the
 *  Apache License, Version 2.0 or the MIT license") is no license text. */
const SIGNATURES = [
  ['MIT', /Permission is hereby granted, free of charge, to any person obtaining a copy of this software/i],
  ['Apache-2.0', /Apache License,? Version 2\.0.*TERMS AND CONDITIONS FOR USE, REPRODUCTION, AND DISTRIBUTION/i],
  ['Unlicense', /free and unencumbered software released into the public domain/i],
  ['Zlib', /provided ['‘"]as-is['’"], without any express or implied warranty.*Altered source versions must be plainly marked/i],
  ['BSL-1.0', /Permission is hereby granted, free of charge, to any person or organization obtaining a copy of the software and accompanying documentation covered by this license/i],
  ['CC0-1.0', /CC0 1\.0 Universal.*Statement of Purpose/i],
  ['Unicode-3.0', /UNICODE LICENSE V3|UNICODE, INC\. LICENSE AGREEMENT/i],
  ['CDLA-Permissive-2.0', /Community Data License Agreement.*Permissive.*Version 2\.0/i],
  ['NCSA', /NCSA Open Source License.*Developed by/i],
  ['MPL-2.0', /Mozilla Public License,? Version 2\.0.*1\. Definitions/i],
  ['LGPL', /GNU LESSER GENERAL PUBLIC LICENSE.*Everyone is permitted to copy and distribute verbatim copies/],
  ['GPL', /GNU GENERAL PUBLIC LICENSE.*Everyone is permitted to copy and distribute verbatim copies/],
]
const ISC_OR_0BSD = /Permission to use, copy, modify, and(?:\/or)? distribute this software for any purpose/i
const BSD = /Redistribution and use in source and binary forms/i

export function licensesInText(text) {
  // Line comment marks (`//`, `#`, ` * `) are dropped, for texts written as source comments.
  const flat = text.replace(/^[ \t]*(?:\/\/+|#+|\*+(?!\/))/gm, '').replace(/\s+/g, ' ')
  const found = new Set(SIGNATURES.filter(([, pattern]) => pattern.test(flat)).map(([id]) => id))
  if (ISC_OR_0BSD.test(flat)) found.add(/provided that the above copyright notice/i.test(flat) ? 'ISC' : '0BSD')
  if (BSD.test(flat)) found.add(/endorse or promote/i.test(flat) ? 'BSD-3-Clause' : 'BSD-2-Clause')
  return found
}

/**
 * The license a crate is taken under. Of the alternatives whose licenses are all
 * in `preference` (fewest obligations first), take one whose texts the crate
 * ships, else any; the best ranked wins. `standard` names the taken licenses
 * the crate ships no text for.
 */
export function chooseLicense(expression, files, preference) {
  const alternatives = licenseAlternatives(expression)
  const inFiles = new Set(files.flatMap(file => [...licensesInText(file.text)]))
  const rank = term => (preference.includes(baseOf(term)) ? preference.indexOf(baseOf(term)) : Infinity)
  const score = alt => [Math.max(...alt.map(rank)), alt.reduce((sum, term) => sum + rank(term), 0)]
  const covered = alt => alt.every(term => inFiles.has(baseOf(term)))
  const ranked = alternatives.filter(alt => Number.isFinite(score(alt)[0]))
  const candidates = ranked.length ? ranked : alternatives
  const pool = candidates.some(covered) ? candidates.filter(covered) : candidates
  const best = [...pool].sort((a, b) => score(a)[0] - score(b)[0] || score(a)[1] - score(b)[1])[0]
  return { license: best.join(' AND '), choice: alternatives.length > 1, standard: best.map(baseOf).filter(id => !inFiles.has(id)) }
}

/** The names of the files a crate carries under `license`: every file except
 *  the texts of licenses it isn't taken under. */
export function selectFiles(files, license) {
  const taken = new Set(license.split(' AND ').map(baseOf))
  return files.filter((file) => {
    const found = licensesInText(file.text)
    return !found.size || [...found].some(id => taken.has(id))
  }).map(file => file.name)
}

// --- The notices entries -------------------------------------------------------

const EXCEPTIONS = new Set(['LLVM-exception'])
const isPermissive = term => {
  const [base, exception] = term.split(' WITH ')
  return PERMISSIVE.has(base) && (!exception || EXCEPTIONS.has(exception))
}

/** The notices entries of the crates in `list` (CRATE_LIST_FILE's content).
 *  `decisions`: third-party-notices.json's `crates`; `read(file)`: a file's text, from the app root. */
export function crateEntries(list, { decisions, read }) {
  const entries = []
  const problems = []
  for (const crate of list.crates) {
    const who = `${crate.name} ${crate.version}, a Rust crate in agent-browser`
    const decision = decisions[`${crate.name}@${crate.version}`] ?? {}
    if (!licenseAlternatives(crate.offered).some(alt => alt.join(' AND ') === crate.license)) {
      problems.push(`${who}, takes ${crate.license}, which is not one of ${crate.offered}.`)
      continue
    }
    if (!crate.license.split(' AND ').every(isPermissive) && !decision.approved) {
      problems.push(`${who}, is under ${crate.license}, which needs a decision before it ships: record it under crates in scripts/third-party-notices.json.`)
      continue
    }
    const files = []
    for (const file of crate.files) {
      let text
      try {
        text = read(file)
      } catch {
        problems.push(`${who}: ${file} is missing. Run npm run licenses:agent-browser.`)
        continue
      }
      if (file.includes('/standard/')) {
        const authors = crate.authors?.length ? `named in its Cargo.toml: ${crate.authors.join(', ')}` : '(its Cargo.toml names none)'
        text = `Copyright (c) the ${crate.name} authors ${authors}\n\n${text}`
      }
      const inCrate = `/crates/${crate.name}-${crate.version}/`
      files.push({ name: file.includes(inCrate) ? file.slice(file.indexOf(inCrate) + inCrate.length) : path.basename(file), text })
    }
    if (files.length < crate.files.length) continue
    const notes = [`Rust crate in agent-browser ${list.agentBrowser}`]
    if (crate.standard?.length) {
      const ids = crate.standard.join(' and ')
      notes.push(`it ships no ${ids} text, so the standard ${ids} text is given`)
    }
    for (const [id, from] of Object.entries(crate.textFrom ?? {})) notes.push(`it ships no ${id} text: the ${id} text is ${from}`)
    if (decision.approved) notes.push(decision.approved)
    entries.push({
      name: crate.name,
      version: crate.version,
      license: crate.license,
      ...(crate.offered !== crate.license ? { offered: crate.offered } : {}),
      note: notes.join('; '),
      sources: ['agent-browser\'s programs'],
      files,
    })
  }
  for (const key of Object.keys(decisions)) {
    if (!list.crates.some(crate => `${crate.name}@${crate.version}` === key)) {
      problems.push(`scripts/third-party-notices.json has a crate decision for ${key}, which is not in the agent-browser crate list.`)
    }
  }
  return { entries, problems }
}

/** Why the crate list doesn't fit the installed agent-browser, or null. */
export function crateListProblem(list, installedVersion) {
  const refresh = 'run npm run licenses:agent-browser, then npm run licenses:write.'
  if (!list) return `${CRATE_LIST_FILE} is missing: ${refresh}`
  if (list.agentBrowser !== installedVersion) return `agent-browser is now ${installedVersion}, but ${CRATE_LIST_FILE} lists the Rust crates of ${list.agentBrowser}: ${refresh}`
  return null
}
