// Re-saves the made-up drafts in the corpus folder through real Excel, so the corpus holds files
// in Excel's own storage (its shared strings, styles, calcChain and part order). Alerts are off and
// the work happens in Excel's own sandbox folder; Excel is never pointed at anything else. Run from
// cate/ after make-spreadsheet-fixtures.mjs:  node scripts/make-excel-fixtures.mjs
// Any prompt or a run over 60 seconds ends the script; the files already saved stay.
import { execFileSync } from 'node:child_process'
import { copyFileSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import JSZip from 'jszip'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const corpus = join(root, 'src/main/sources/engines/stress/corpus/spreadsheet')
const box = join(homedir(), 'Library/Containers/com.microsoft.Excel/Data/corpus-fixtures')
const drafts = { 'contacts-companies.xlsx': 'excel-contacts-companies.xlsx', 'list-with-features.xlsx': 'excel-list-with-features.xlsx', 'scripts-list.xlsx': 'excel-scripts-list.xlsx', 'list-1904-dates.xlsx': 'excel-list-1904-dates.xlsx' }
mkdirSync(box, { recursive: true })
try {
  for (const [from, to] of Object.entries(drafts)) {
    copyFileSync(join(corpus, from), join(box, 'draft-' + from))
    execFileSync('osascript', ['-e', `tell application "Microsoft Excel"
  set display alerts to false
  open (POSIX file "${join(box, 'draft-' + from)}")
  repeat 20 times
    if (count of workbooks) > 0 then
      if (name of every workbook) contains "draft-${from}" then exit repeat
    end if
    delay 0.5
  end repeat
  save workbook as workbook "draft-${from}" filename (POSIX file "${join(box, to)}" as string) file format Excel XML file format
  close workbook "${to}" saving no
end tell`], { stdio: 'inherit', timeout: 60000 })
    // Excel writes its own author fields and may write the save path; set them to a synthetic name.
    const zip = await JSZip.loadAsync(readFileSync(join(box, to)))
    await scrub(zip)
    writeFileSync(join(corpus, to), await zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' }))
    console.log('wrote', to)
  }
} finally {
  rmSync(box, { recursive: true, force: true })
}

export async function scrub(zip) {
  const AUTHOR = 'Synthetic spreadsheet fixtures'
  const core = zip.file('docProps/core.xml')
  if (core) zip.file('docProps/core.xml', (await core.async('string')).replace(/(<dc:creator>)[^<]*/, '$1' + AUTHOR).replace(/(<cp:lastModifiedBy>)[^<]*/, '$1' + AUTHOR), { createFolders: false })
  const app = zip.file('docProps/app.xml')
  if (app) zip.file('docProps/app.xml', (await app.async('string')).replace(/(<Company>)[^<]*/, '$1').replace(/(<Manager>)[^<]*/, '$1'), { createFolders: false })
  const book = zip.file('xl/workbook.xml')
  if (book) zip.file('xl/workbook.xml', (await book.async('string')).replace(/(<mc:AlternateContent[^>]*><mc:Choice[^>]*><x15ac:absPath [^>]*url=")[^"]*/, '$1synthetic/'), { createFolders: false })
}
