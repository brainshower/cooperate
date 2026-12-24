// T-U-166: the field matrix (../fieldMatrix.mjs) over the spreadsheet engine, in a plain sheet. Other
// kinds of list and the fields' rules are in fieldMatrixLists.test.mjs.
import { fieldMatrix } from '../fieldMatrix.mjs'
import { sheetEngine } from './fieldMatrixSheets.mjs'

fieldMatrix(sheetEngine({ name: 'Spreadsheet' }))
