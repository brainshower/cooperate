import { isDeepStrictEqual } from 'node:util'

/** The proposed contract can omit or rename fields. Sample the producer's original
 * keys, including lists and nested objects, so discovery can propose those fields. */
export function discoverRecordFields(records: Record<string,unknown>[]) {
  const types: Record<string,string> = Object.create(null)
  const samples: Record<string,unknown[]> = Object.create(null)
  for (const record of records) for (const [key,value] of Object.entries(record)) {
    const values = samples[key] ??= []
    types[key] ??= 'unknown'
    if (value == null || value === '') continue
    if (values.length < 5 && !values.some(sample=>isDeepStrictEqual(sample,value))) values.push(value)
    let type = 'text'
    if (Array.isArray(value)) type = 'list'
    else if (typeof value === 'object') type = 'object'
    else if (typeof value === 'number') type = 'number'
    else if (typeof value === 'boolean') type = 'yesno'
    else if (typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value)) type = 'date'
    types[key] = types[key] === 'unknown' || types[key] === type ? type : 'mixed'
  }
  return {columns:Object.keys(samples),types,samples}
}
