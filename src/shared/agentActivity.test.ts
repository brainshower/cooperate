// Test Plans: pi-agent-panel §4.1.13, video-support §4.5.5, pptx-presentations §4.5.1, external-tools §4.4.4
import { describe, expect, it, test } from 'vitest'
import { deckSlidesPhrase, describeToolActivity, toolActivity } from './agentActivity'
test('T-U-027 T-U-029 formats built-ins from metadata, relative paths and bounded arguments', () => {
  expect(toolActivity('read', { path: '/work/a.md' }, '/work')).toStrictEqual({ activity: 'Reading a.md', activityKind: 'file' })
  expect(toolActivity('write', { path: '/outside/a', content: 'SECRET' }, '/work')).toStrictEqual({ activity: 'Writing /outside/a', activityKind: 'file' })
  expect(toolActivity('bash', { command: 'x'.repeat(100) })).toStrictEqual({ activity: `Running ${'x'.repeat(60)}`, activityKind: 'terminal' })
  expect(toolActivity('grep', { pattern: 'needle' })).toStrictEqual({ activity: 'Searching for "needle"', activityKind: 'search' })
  expect(toolActivity('unknown', { text: 'SECRET' })).toStrictEqual({ activity: 'Using unknown', activityKind: 'tool' })
})

test('T-U-027 fills edit/find/ls and limits the final line to 200 code points', () => {
  expect(toolActivity('edit', { path: '/work/a' }, '/work')).toStrictEqual({ activity: 'Editing a', activityKind: 'file' })
  expect(toolActivity('find', { pattern: '*.ts' })).toStrictEqual({ activity: 'Finding files *.ts', activityKind: 'search' })
  expect(toolActivity('ls', { dir: 'src' })).toStrictEqual({ activity: 'Listing src', activityKind: 'search' })
  expect(toolActivity('read', { path: 'x'.repeat(250) }).activity).toBe('Reading ' + 'x'.repeat(191) + '…')
  expect(toolActivity('board_list').activity).toBe(toolActivity('board_list').activity.trim())
  expect(toolActivity('map_list').activity).toBe(toolActivity('map_list').activity.trim())
})

test('T-U-116 agent_wait and spawn_agent resolve to the wait kind at template level', () => {
  expect(toolActivity('agent_wait', { workerIds: ['w1', 'w2'] })).toStrictEqual({ activity: 'Waiting on 2 sub-agents', activityKind: 'wait' })
  expect(toolActivity('spawn_agent', { workers: [{ name: 'a' }, { role: 'b' }] })).toStrictEqual({ activity: 'Waiting on 2 sub-agents · a, b', activityKind: 'wait' })
})
test('T-U-12.1.W1.06 workspace tools show the query or the file name in the activity line', () => {
  expect(toolActivity('workspace_search', { query: 'late payment' })).toStrictEqual({ activity: 'Searching workspace for "late payment"', activityKind: 'search' })
  expect(toolActivity('workspace_read', { path: '/ws/docs/Contract.pdf', section: 'p2' }, '/ws')).toStrictEqual({ activity: 'Reading Contract.pdf', activityKind: 'file' })
  expect(toolActivity('workspace_outline', { path: 'docs/Deck.pptx' })).toStrictEqual({ activity: 'Outlining Deck.pptx', activityKind: 'file' })
})

// Video Support Test Plan §4.5.5 (REQ-021 AC4): media activity rows.
test('T-U-046 (Video Support) media tools use their verbs, the media family and the file base name', async () => {
  const { describeToolActivity } = await import('./agentActivity')
  const { cateActivityTemplates } = await import('./agentActivityTemplates')
  for (const name of ['media_open', 'media_control', 'media_play_range', 'media_state', 'media_transcript', 'media_frame']) {
    expect(cateActivityTemplates[name]?.family, name).toBe('media')
  }
  const cases: Array<[string, Record<string, unknown>, unknown, string, string]> = [
    ['media_open', { path: 'recordings/Client review call.mp4' }, { panelId: 'p', created: true, state: { path: '/ws/recordings/Client review call.mp4' } }, 'Opening', 'Opened'],
    ['media_control', { panelId: 'p', action: 'seek', value: 4 }, { state: { path: 'cooperate-runtime://srv/home/me/call.mp4' } }, 'Controlling', 'Controlled'],
    ['media_play_range', { path: 'call.mp4', from: '0:13:50', to: '0:15:10' }, { state: { path: '/ws/call.mp4' } }, 'Playing', 'Played'],
    ['media_state', { path: 'audio/memo.m4a' }, { path: '/ws/audio/memo.m4a', open: false }, 'Checking', 'Checked'],
  ]
  for (const [name, args, result, running, done] of cases) {
    const row = describeToolActivity(name, args, result)
    expect(row.family, name).toBe('media')
    expect(row.runningVerb, name).toBe(running)
    expect(row.doneVerb, name).toBe(done)
    expect(row.subject, name).not.toContain('/')
  }
  expect(describeToolActivity('media_open', cases[0][1], cases[0][2]).subject).toBe('Client review call.mp4')
  expect(describeToolActivity('media_control', cases[1][1], cases[1][2]).subject).toBe('call.mp4')
  expect(describeToolActivity('media_play_range', cases[2][1], cases[2][2]).meta).toBe('0:13:50 – 0:15:10')
  // Before a result arrives the subject comes from the path argument.
  expect(describeToolActivity('media_open', { path: 'recordings/call.mp4' }).subject).toBe('call.mp4')
  expect(describeToolActivity('media_state', { panelId: 'p' }).subject).toBe('media')
  expect(toolActivity('media_open', { path: 'recordings/call.mp4' }).activity).toBe('Opening call.mp4')
  // A call that names a panel, not a file, still reads as a sentence (REQ-021 AC4).
  expect(toolActivity('media_state', { panelId: 'p' }).activity).toBe('Checking the player')
  expect(toolActivity('media_control', { panelId: 'p', action: 'pause' }).activity).toBe('Controlling the player')
  expect(toolActivity('media_play_range', { panelId: 'p', from: 1, to: 2 }).activity).toBe('Playing a range in the player')
  expect(toolActivity('media_open', { panelId: 'p' }).activity).toBe('Opening the player')
  // media_transcript (C-16): "Read <transcript> · <range|"query">", never the media file once the transcript is known.
  const read = describeToolActivity('media_transcript', { path: 'rec/call.mp4', query: 'export button' }, { transcriptPath: '/ws/rec/call.vtt', hits: [] })
  expect([read.runningVerb, read.doneVerb, read.subject, read.meta]).toStrictEqual(['Reading', 'Read', 'call.vtt', '“export button”'])
  expect(describeToolActivity('media_transcript', { path: 'rec/call.mp4', from: '0:10', to: '0:20' }, { transcriptPath: '/ws/rec/call.vtt', cues: [] }).meta).toBe('0:10 – 0:20')
  expect(describeToolActivity('media_transcript', { path: 'rec/call.mp4' }).subject).toBe('call.mp4')
  expect(describeToolActivity('media_play_range', { path: 'call.mp4', from: 830, to: 910 }).meta).toBe('13:50 – 15:10')
  // Seconds read as times (DGAP-021); a failed media call has its own verb (DGAP-023); the transcript row reads a text file (DGAP-020).
  expect(describeToolActivity('media_frame', { path: 'call.mp4', at: [1] }).failedVerb).toBe('Capture failed')
  expect(describeToolActivity('media_transcript', { path: 'call.mp4', from: 1, to: 2 })).toMatchObject({ meta: '0:01 – 0:02', iconFamily: 'file' })
  expect(toolActivity('media_transcript', { path: 'rec/call.mp4' }).activity).toBe('Reading the transcript of call.mp4')
  expect(toolActivity('media_transcript', { panelId: 'p' }).activity).toBe('Reading a transcript')
  // media_frame (C-15): "Captured" with the frame count, on the media file.
  const shot = describeToolActivity('media_frame', { path: 'rec/call.mp4', at: [1, 2, 3] }, { frames: [{}, {}, {}] })
  expect([shot.runningVerb, shot.doneVerb, shot.subject, shot.meta]).toStrictEqual(['Capturing', 'Captured', 'call.mp4', '3 frames'])
  expect(toolActivity('media_frame', { path: 'rec/call.mp4' }).activity).toBe('Capturing frames of call.mp4')
})

// PPTX Presentations Test Plan §4.5 (REQ-017): deck tool rows.
describe('agentActivity — deck tool rows (PPTX Presentations REQ-017)', () => {
  const row = (name: string, args: Record<string, unknown>, result?: unknown) =>
    describeToolActivity(name, args, result === undefined ? undefined : JSON.stringify(result))

  it('T-U-074 deckSlidesPhrase names one slide, a range and a list', () => {
    expect(deckSlidesPhrase([4])).toBe('slide 4')
    expect(deckSlidesPhrase([3, 4, 5])).toBe('slides 3–5')
    expect(deckSlidesPhrase([5, 3, 4])).toBe('slides 3–5')
    expect(deckSlidesPhrase([2, 4, 7])).toBe('slides 2, 4 and 7')
    expect(deckSlidesPhrase([7, 2])).toBe('slides 2 and 7')
  })

  it('T-U-074 pptx_outline reads "Read <deck>" with the deck as the path', () => {
    const r = row('pptx_outline', { path: 'decks/Q3 Review.pptx' }, { deck: '/ws/decks/Q3 Review.pptx', slides: [] })
    expect([r.family, r.runningVerb, r.doneVerb, r.subject, r.path, r.failedVerb]).toStrictEqual(['file', 'Reading', 'Read', 'Q3 Review.pptx', '/ws/decks/Q3 Review.pptx', 'Read failed'])
    // Before the result arrives, the path argument names the deck.
    expect(row('pptx_outline', { path: 'decks/Q3 Review.pptx' }).subject).toBe('Q3 Review.pptx')
  })

  it('T-U-074 pptx_run names the changed slides, or says nothing changed', () => {
    const run = (changedSlides: number[], wrote = true) => row('pptx_run', { path: 'Deck.pptx', script: 'deck.slides[3].title = "SECRET"' }, { deck: '/ws/Deck.pptx', changedSlides, slideCount: 9, wrote })
    const edited = run([4])
    expect([edited.doneVerb, edited.subject, edited.path, edited.meta, edited.failedVerb]).toStrictEqual(['Edited', 'Deck.pptx', '/ws/Deck.pptx', 'slide 4', 'Edit failed'])
    expect(run([3, 4, 5]).meta).toBe('slides 3–5')
    expect(run([2, 4, 7]).meta).toBe('slides 2, 4 and 7')
    // Nothing written: the row says so instead of "Edited".
    const unchanged = run([], false)
    expect([unchanged.doneVerb, unchanged.subject, unchanged.meta]).toStrictEqual(['No changes to', 'Deck.pptx', undefined])
    // Written, but no slide changed (notes, a layout, the theme): "Edited", no slide named.
    const notesOnly = run([])
    expect([notesOnly.doneVerb, notesOnly.meta]).toStrictEqual(['Edited', undefined])
    // The script never reaches the row.
    expect(JSON.stringify(edited)).not.toContain('SECRET')
    // Still running: no meta yet.
    expect(row('pptx_run', { path: 'Deck.pptx' }).meta).toBeUndefined()
  })

  it('T-U-074 pptx_run that created a deck reads "Created", from a template or blank', () => {
    const fromTemplate = row('pptx_run', { path: 'Pitch.pptx' }, { deck: '/ws/Pitch.pptx', created: true, from: '/ws/templates/brand.potx', slideCount: 10, changedSlides: [1, 2] })
    expect([fromTemplate.runningVerb, fromTemplate.doneVerb, fromTemplate.subject, fromTemplate.path, fromTemplate.meta]).toStrictEqual(['Creating', 'Created', 'Pitch.pptx', '/ws/Pitch.pptx', 'from brand.potx: 10 slides'])
    const blank = row('pptx_run', { path: 'Pitch.pptx' }, { deck: '/ws/Pitch.pptx', created: true, slideCount: 4 })
    expect([blank.doneVerb, blank.meta]).toStrictEqual(['Created', '4 slides'])
    expect(row('pptx_run', { path: 'One.pptx' }, { deck: '/ws/One.pptx', created: true, slideCount: 1 }).meta).toBe('1 slide')
  })

  it('T-U-074 pptx_render counts the slides drawn and has no path', () => {
    const slides = [1, 2, 3].map(slide => ({ slide, path: '/ws/.cooperate/slides/c1/Deck-' + slide + '.png' }))
    const r = row('pptx_render', { path: 'Deck.pptx', slides: [1, 2, 3, 4] }, { deck: '/ws/Deck.pptx', slides: [...slides, { slide: 4, error: 'no such slide' }] })
    expect([r.runningVerb, r.doneVerb, r.subject, r.meta, r.failedVerb]).toStrictEqual(['Rendering', 'Rendered', 'Deck.pptx', '3 slides', 'Render failed'])
    expect(r.path).toBeUndefined()
    expect(row('pptx_render', { path: 'Deck.pptx' }).meta).toBeUndefined()
  })

  it('T-U-075 pptx_pdf is "Saved <pdf name>" with the PDF as the path', () => {
    const r = row('pptx_pdf', { path: 'decks/Deck.pptx' }, { deck: '/ws/decks/Deck.pptx', pdf: '/ws/decks/Deck.pdf', pages: 9 })
    expect([r.family, r.runningVerb, r.doneVerb, r.subject, r.path, r.failedVerb]).toStrictEqual(['file', 'Saving', 'Saved', 'Deck.pdf', '/ws/decks/Deck.pdf', 'Save failed'])
    // Before the PDF exists, the row names the deck and links nothing.
    const pending = row('pptx_pdf', { path: 'decks/Deck.pptx' })
    expect([pending.subject, pending.path]).toStrictEqual(['Deck.pptx', undefined])
  })
})

test('T-U-21a.4.02 an external tool uses details for service and action and distinguishes scripts in the meta', () => {
  const externalTool = { toolId: 'sample', service: 'Sample service', action: 'search_records', group: 'reads',
    via: 'tool', outcome: 'ok', subject: 'Open records', meta: '4 found' }
  const row = describeToolActivity('unrelated_tool_name', {}, { externalTool })
  expect(row).toMatchObject({ doneVerb: 'Sample service · search records', subject: 'Open records', meta: '4 found' })
  expect(describeToolActivity('unrelated_name', {}, { externalTool: { ...externalTool, via: 'script' } }).meta).toBe('4 found · from a script')
})
