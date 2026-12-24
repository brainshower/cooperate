// Generated PDF whose pages each put two columns beside something
// that is not wrapped prose. Independent synthetic text only; no business-corpus
// content is embedded. Columns are 36 Courier characters at x=40 and x=268.
//
// Page 1: figure labels sit above the left column's prose, beside the right
//         column. `lant-`/`ern` (left) and `har-`/`bour` (right) share rows.
// Page 2: a large-type pull quote is the whole right column.
// Page 3: reference entries whose short last lines halve the average line length.
//         `naviga-`/`tion` (left) and `estu-`/`aries` (right) share rows.
// Page 4: words set as separate runs closer together than a geometric word space,
//         above two columns so that the page takes the pdf.js path. The
//         left column breaks `state-of-the-`/`art` (real) and `keeper-guid-`/`ed` (soft).
//         A raised 6pt citation marker `20` starts where `Verdigris` ends;
//         `GRID` and `7` are full-size runs on one baseline, an identifier.
import { buildPdf } from './hyphenatedPdf'

const text = (line: string, x: number, y: number, size = 10, font = 'F1') => `BT /${font} ${size} Tf 1 0 0 1 ${x} ${y} Tm (${line}) Tj ET`
const column = (lines: string[], x: number, top = 700) => lines.map((line, row) => text(line, x, top - row * 14)).join('\n')

const labels = ['Lamp', 'Lens', 'Gallery', 'Watch room', 'Stairwell', 'Oil store', 'Door', 'Keeper', 'Tower', 'Rock']
const figure = labels.map((label, row) => text(label, 60 + (row % 3) * 50, 703 - row * 9, 7)).join('\n')
const leftProse = [
  'The keeper trimmed the brass lant-',
  'ern before each long winter night.',
  'Storm shutters rattled until dawn.',
  'A relief boat called every month.',
  'Supplies were winched up the rock.',
]
const rightProse = [
  'Charts of the reef were redrawn in',
  'the spring after every hard gale.',
  'Pilots learned the narrow channel',
  'by sounding it at the lowest tide.',
  'Fog signals carried for many miles',
  'across the flat and silent water.',
  'A red sector marked the sandbank.',
  'Boats waited outside the old har-',
  'bour until the ebb had fully run.',
  'Then they crossed the bar in line.',
  'The last vessel lit a stern lamp.',
  'Its wake faded over the shallows.',
]

const besideQuote = [
  'Signal stations once relayed news',
  'along the coast by flag and lamp.',
  'Each station kept a tall sema-',
  'phore mast on the highest ground.',
  'Watchers logged every passing hull',
  'and its heading in a bound ledger.',
  'Messages reached the port within',
  'the hour when the air was clear.',
  'Telegraph wires ended the system.',
  'The masts were felled for timber.',
]
const quote = ['Lighthouses are', 'patient, steady', 'neighbours to a', 'restless ocean.']
  .map((line, row) => text(line, 268, 689 - row * 19, 18)).join('\n')

const leftReferences = [
  'Marlow, P. Notes on coastal naviga-',
  'tion, 1998.',
  'Quill, R. Tending the northern lamp',
  'rooms, 2001.',
  'Sorrel, A. Rock stations in winter',
  'gales, 2010.',
]
const rightReferences = [
  'Tansy, B. A survey of tidal estu-',
  'aries, 2004.',
  'Umber, C. Fog signals and their',
  'reach, 1987.',
  'Vetch, D. Keepers and their relief',
  'boats, 1993.',
]

// A font change makes each word its own run. The 1.2pt gaps are under the
// geometric word-space threshold; pdf.js reports each as a space item.
const tight = [text('radio', 40, 700), text('beacon', 71.2, 700, 10, 'F2'), text('repairs', 108.4, 700)].join('\n')

// Courier advances 0.6em: 24 characters at 10pt end at x=184, where the marker begins.
const cited = [text('Notes cite the Verdigris', 40, 686), text('20', 184, 689, 6), text('signal survey of GRID', 197, 686),
  text('7', 323, 686)].join('\n')

const below = [
  'Spare parts arrived by the tender.',
  'The mechanic rewired the old mast.',
  'Tests ran through the whole night.',
  'By morning the signal was steady.',
]

const hyphenated = [
  'Crews praised the state-of-the-',
  'art lamp and the keeper-guid-',
  'ed tours of the tower each June.',
  'The art of the lamp is patience.',
]

export function columnShapesPdf(): Buffer {
  return buildPdf([
    `${figure}\n${column(leftProse, 40, 602)}\n${column(rightProse, 268)}`,
    `${column(besideQuote, 40)}\n${quote}`,
    `${column(leftReferences, 40)}\n${column(rightReferences, 268)}`,
    `${tight}\n${cited}\n${column(hyphenated, 40, 660)}\n${column(below, 268, 660)}`,
  ])
}
