// T-U-166: the field matrix (../fieldMatrix.mjs) for the document engine, which is read and never
// written: every operation, of every type and value, is refused.
import { Buffer } from 'node:buffer'
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { readOnlyMatrix } from '../fieldMatrix.mjs'
import { documentConnector } from './documentConnector'

readOnlyMatrix({
  name: 'Document',
  make: dir => writeFileSync(join(dir, 'made-up.md'), '# Made up\n'),
  open: dir => documentConnector(join(dir, 'made-up.md'), { format: 'md', summarize: doc => ({ text: doc }) }, bytes => Buffer.from(bytes).toString()),
})
