// PPTX Presentations REQ-012: the bundled cooperate-pptx skill. Test Plan §4.2.9.
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { applyBrandTokens } from '../../shared/brand'

const SKILL = join(__dirname, '../../../resources/skills/cooperate-pptx')
const skill = applyBrandTokens(readFileSync(join(SKILL, 'SKILL.md'), 'utf8'))
/** Our own design guide; the other reference files are condensed from pptx-ts's docs. */
const DESIGN = 'slide-design.md'

describe('cooperate-pptx skill (REQ-012)', () => {
  it('T-U-062 has its frontmatter, the workflow sections and the reference files', () => {
    expect(skill).toMatch(/^---\nname: cooperate-pptx\ndescription: .*PowerPoint.*\n---/)
    for (const section of ['## The loop', '## Starting a deck', '## Scripts', '## Editing without breaking things', '## A PDF page the user points at', '## Errors', '## Showing a deck']) {
      expect(skill).toContain(section)
    }
    for (const topic of ['keepSlides', 'appendSlides', 'pptx_render', '… v2.pptx', 'EMU', 'pptx/open-in-powerpoint']) expect(skill).toContain(topic)
    const references = readdirSync(join(SKILL, 'reference')).sort()
    expect(references).toStrictEqual(['build-on-a-template.md', 'copy-between-decks.md', 'layout-units.md', 'read-and-edit.md', 'slide-design.md', 'tables.md', 'writing-slides.md'])
    for (const file of references) {
      const text = readFileSync(join(SKILL, 'reference', file), 'utf8')
      expect(text.split('\n').length, file).toBeLessThan(400)
      if (file !== DESIGN) expect(text, file).toMatch(/^<!-- Source: pptx-ts 5\.0\.0, docs\//)
    }
    expect(readdirSync(join(SKILL, 'scripts')).sort()).toStrictEqual(['add-slide-on-layout.ts', 'fill-a-list.ts', 'fill-from-examples.ts'])
  })

  it('T-U-062 every reference example is a pptx_run script: no file reads or writes of its own, and each file says how scripts work', () => {
    for (const file of readdirSync(join(SKILL, 'reference'))) {
      const text = readFileSync(join(SKILL, 'reference', file), 'utf8')
      expect(text, file).not.toMatch(/node:fs/)
      expect(text, file).not.toMatch(/\breadFile\(/)
      expect(text, file).not.toMatch(/\.writeFile\(\{/)
      // A script can't import; type-only imports are stripped before the check, so they may stay.
      expect(text, file).not.toMatch(/^\s*import (?!type\b)/m)
      // The design guide has no library examples, so it has no note on how scripts work.
      if (file !== DESIGN) expect(text, file).toContain('**In `pptx_run`.**')
    }
  })

  it('T-U-078 the design guide covers planning, decks read on screen, layout choice, fit and the render checklist, and the skill sends the agent to it', () => {
    const design = readFileSync(join(SKILL, 'reference', DESIGN), 'utf8')
    // Names both adapted sources and their licenses; the notices ship in resources/licenses/.
    expect(design).toMatch(/^<!-- Sources, adapted and changed[^\n]*anthropics\/skills[^\n]*Apache License 2\.0[^\n]*mblode\/agent-skills[^\n]*MIT License/)
    for (const section of ['**The template wins.**', '## Who reads it, and how', '## Plan before you build', '## One message per slide', '## Pick the layout for the job', '## Text that fits', '## Checking each render']) {
      expect(design, section).toContain(section)
    }
    // Decks are read on screen and sent, not printed: nothing the reader needs lives only in the notes.
    expect(design).toMatch(/Nothing the reader needs goes only in notes/)
    expect(design).not.toMatch(/\bprint(ed|ing)? (it|the deck|handouts?)\b/i)
    // Matt's taste: slides are not documents, and they get room; both are checked on every render.
    expect(design).toMatch(/\*\*A slide is not a page of a document\.\*\*/)
    expect(design).toMatch(/\*\*Give everything room\.\*\*[^\n]*never close the gaps/)
    expect(design).toMatch(/- \[ \] \*\*Room:\*\*/)
    expect(design).toMatch(/- \[ \] \*\*No paragraphs:\*\*/)
    expect(skill).toMatch(/\*\*Give everything room\.\*\*/)
    // A real deck names who wrote or presents it; a build never drops those names quietly.
    expect(design).toMatch(/\*\*Who it's from\.\*\*[^\n]*never quietly drop them/)
    expect(design).toMatch(/- \[ \] Some slide names who wrote or presents the deck/)
    expect(skill).toMatch(/\*\*Say who it's from\.\*\*/)
    expect(skill).toContain('reference/slide-design.md')
    expect(skill).toContain('## Designing slides')
  })

  it('T-U-079 reviewing a deck: read-only until the user picks, every slide rendered, checked against the design guide, ranked findings with exact fixes, applied to a copy', () => {
    const review = skill.slice(skill.indexOf('## Reviewing a deck'), skill.indexOf('## Designing slides'))
    expect(review, 'the section exists before Designing slides').toMatch(/^## Reviewing a deck/)
    expect(skill).toMatch(/^description: .*review a presentation/m)
    expect(review).toMatch(/\*\*Change nothing\*\* until the user says which recommendations to apply/)
    expect(review).toMatch(/`pptx_render` every slide, 10 per call/)
    expect(review).toContain('reference/slide-design.md')
    expect(review).toMatch(/most important first/)
    expect(review).toMatch(/where the image may differ from PowerPoint/i)
    expect(review).toMatch(/… v2\.pptx/)
    expect(review).toMatch(/names no author or presenter anywhere is a finding/)
    const design = readFileSync(join(SKILL, 'reference', DESIGN), 'utf8')
    expect(design).toContain('## Writing up a review')
    expect(design).toMatch(/top 3–5 changes/)
  })

  it('T-U-065 tells the agent never to report library problems anywhere, and never mentions installing the upstream skill', () => {
    expect(skill).toMatch(/Never file, post or send a report/)
    const everything = [skill, ...readdirSync(join(SKILL, 'reference')).map(f => readFileSync(join(SKILL, 'reference', f), 'utf8'))].join('\n')
    expect(everything).not.toMatch(/pptx-ts-upstream/)
  })
})
