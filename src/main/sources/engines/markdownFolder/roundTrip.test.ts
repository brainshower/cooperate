import { expect, it } from 'vitest'
import { parseMarkdown, updateMarkdown, verifyMarkdownHeader } from './markdownText'
import { englishT } from '../../../../shared/i18n'

it.each([
  ['---\r\n# note\r\nbook: First # title\r\n---\r\nBody', 'First', 'Second'],
  ['+++\nbook = "First" # keep\nunknown = [1,2]\n+++\nBody', '"First"', '"Second"'],
  ["\uFEFF+++\r\nbook = 'First' # yes\r\n+++\r\nBody", "'First'", '"Second"'],
])('preserves original field order, comments, body and delimiters in %s', (text, from, to) => {
  expect(updateMarkdown(text, {}, undefined)).toBe(text)
  expect(updateMarkdown(text, { book: 'Second' }, undefined)).toBe(text.replace(from, to))
})
it('keeps missing and empty frontmatter unchanged; a new field leaves the entire existing body untouched', () => {
  for (const text of ['Only\n```\n---\n```\n', '---\n---\nOnly\n', '+++\r\n+++\r\nOnly\r\n']) {
    const p = parseMarkdown(text)
    expect(updateMarkdown(text, {}, undefined)).toBe(text)
    const edited = updateMarkdown(text, { code: 'no' }, undefined)
    expect(parseMarkdown(edited)).toMatchObject({ body: p.body, values: { code: 'no' } })
    expect(parseMarkdown(updateMarkdown(edited, {}, 'Rewritten')).body).toBe('Rewritten')
  }
})
it('preserves quoted TOML keys and multiline unknown fields; missing ending delimiter and malformed headers report problems', () => {
  const input = '+++\n"Owner name" = "First" # title\nlist = [\n  "###",\n  "+++"\n]\n+++\nold'
  expect(updateMarkdown(input, { 'Owner name': 'Change' }, 'new')).toBe(
    input.replace('First', 'Change').replace(/old$/, 'new'),
  )
  for (const t of ['---\na: [\n---\n', '+++\na = [\n+++\n', '---\na: 1\n'])
    expect(() => parseMarkdown(t)).toThrow(expect.objectContaining({ code: 'contract' }))
})

it.each([
  ['Alpha', 'Alpha'],
  ['_name', '_name'],
  ['A-b 2', 'A-b 2'],
  ['2abc', '"2abc"'],
  ['two  ', '"two  "'],
  ['y', '"y"'],
  ['N', '"N"'],
  ['yes', '"yes"'],
  ['NO', '"NO"'],
  ['ON', '"ON"'],
  ['Off', '"Off"'],
  ['true', '"true"'],
  ['False', '"False"'],
  ['NULL', '"NULL"'],
  ['yes please', 'yes please'],
  ['~', '"~"'],
  ['say "x"', '"say \\"x\\""'],
  ['', '""'],
  ['α', '"α"'],
  [['A', false, 0], '[A, false, 0]'],
])('chooses the exact scalar encoding for %j without changing surrounding bytes', (value, lexeme) => {
  const source = '---\nvalue: old # pinned\n---\nbody'
  expect(updateMarkdown(source, { value }, undefined)).toBe(source.replace('old', String(lexeme)))
})
it.each([
  ['---\na: 1\nb: 2 # keep\n---\n', 'b', '---\na: 1\n # keep\n---\n'],
  ['+++\nb = "gone"\r\na = [1, 2]\r\n+++\r\n', 'b', '+++\na = [1, 2]\r\n+++\r\n'],
  ['---\na: 1\n...\nbody', 'absent', '---\na: 1\n...\nbody'],
])('surgically removes only the selected value and its key', (source, key, expected) => {
  expect(updateMarkdown(source, { [key]: null }, undefined)).toBe(expected)
})
it('handles leading TOML assignments beside tables, escaped quotes, literal and multiline strings and array comments', () => {
  const source =
    '+++\n' +
    'a = ["#", # a comment\n "two"]\n' +
    'b = """Hello\nworld"""\n' +
    "c = 'hi'\n" +
    'd = "quote \\" and # hash"\n' +
    '[section]\ne = "other"\n+++\nEnd'
  expect(() => updateMarkdown(source, { a: 'replaced' }, undefined)).toThrow(englishT('engines:markdown.frontmatter.cantChange', { field: 'a' }))
  expect(updateMarkdown(source, { a: null }, undefined)).toBe(source.replace('a = ["#", # a comment\n "two"]\n', ''))
  for (const [key, from] of [
    ['b', '"""Hello\nworld"""'],
    ['c', "'hi'"],
    ['d', '"quote \\" and # hash"'],
  ]) {
    expect(updateMarkdown(source, { [key]: 'replaced' }, undefined)).toBe(source.replace(from, '"replaced"'))
  }
  expect(updateMarkdown(source, { 'new key': 'value' }, undefined)).toBe(
    source.replace('+++\n', '+++\n"new key" = "value"\n'),
  )
  expect(() => updateMarkdown(source, { section: 0 }, undefined)).toThrow(
    'cannot safely change the field section in this layout.',
  )
})
it('rejects non-mapping headers and unsupported mapped values, and retains the closing fence before a new body', () => {
  expect(() => parseMarkdown('---\n- item\n---\n')).toThrow(englishT('engines:markdown.frontmatter.notMapping'))
  expect(() => parseMarkdown('---\n1: text\n---\n')).toThrow(englishT('engines:markdown.frontmatter.keyNotText'))
  expect(() => updateMarkdown('---\na: original\n---', { a: { nested: 1 } }, undefined)).toThrow(
    'value cannot be written as a scalar or list.',
  )
  expect(updateMarkdown('---\na: original\n---', {}, 'New')).toBe('---\na: original\n---\nNew')
})

it('preserves unrelated assignments while updating quoted, dashed and indented TOML keys',()=>{
  const source="+++\n# arbitrary comment\n 'two words'  =  'one' # keep\n  a-long-key\t= \"two\"\n  [other]\nnested = \"three\"\n+++\nbody"
  expect(updateMarkdown(source,{'two words':'new'},undefined)).toBe(source.replace("'one'",'"new"'))
  expect(updateMarkdown(source,{'a-long-key':'new'},undefined)).toBe(source.replace('"two"','"new"'))
  expect(updateMarkdown(source,{'two words':null},undefined)).toBe(source.replace(" 'two words'  =  'one'",''))
  // Refused on purpose: "other" is a TOML table holding "nested"; writing other = 4 over it would
  // delete the keys the table holds.
  expect(()=>updateMarkdown(source,{other:4},undefined)).toThrow(englishT('engines:markdown.frontmatter.cantChange', { field: 'other' }))
})
it('writes new plain and quoted keys after existing YAML without reordering neighboring fields, and preserves unchanged scalar spelling',()=>{
  const source='---\nexisting: "yes" # in another program\n---\nbody'
  const changes={'existing':'yes','a-long-key':'always','two words':'"hi"'}
  expect(updateMarkdown(source,changes,undefined)).toBe(source.replace('---\nbody','a-long-key: always\n"two words": "\\"hi\\""\n---\nbody'))
  expect(()=>updateMarkdown('---\nfield: &word Original\nother: *word\n---\n',{field:'Edited'},undefined)).toThrow(englishT('engines:markdown.frontmatter.altersOther'))
})
it('the first and last delimiters occupy complete lines and tolerate trailing space and a missing final newline',()=>{
  expect(parseMarkdown('+++ \r\nkey = "not +++"\r\n+++ \r\nTail').body).toBe('Tail')
  expect(parseMarkdown('---\na: "---"\n...  \nEnd').body).toBe('End')
  expect(parseMarkdown('+++suffix\ntext').format).toBe('yaml')
  for(const input of ['---','+++','---\na: 1\n---tail','+++\na = "end+++"\n+++tail']) expect(()=>parseMarkdown(input)).toThrow(englishT('engines:markdown.frontmatter.noClosingLine', { fence: input.startsWith('+++') ? '+++' : '---' }))
  expect(updateMarkdown('---\nkey: ok\n---',{},'')).toBe('---\nkey: ok\n---')
  expect(()=>parseMarkdown('---\nx: 1\nx: 2\n---\n')).toThrow(englishT('engines:markdown.frontmatter.unreadable', { detail: '' }))
})

it('only a delimiter beginning at the start of a line ends the header; a bare final delimiter still counts',()=>{
  for(const [opening,line,closing] of [['---','x: x---','---'],['+++','x = """x+++\nend"""','+++']]){
    const doc=parseMarkdown(opening+'\n'+line+'\n'+closing)
    expect(doc.body).toBe('');expect(doc.header).toBe(line+'\n')
  }
  expect(()=>parseMarkdown('+++')).toThrow(englishT('engines:markdown.frontmatter.noClosingLine', { fence: '+++' }))
})
it('replaces complete TOML inline records and nested arrays, and refuses to drop a comment inside one',()=>{
  const text='+++\nvalue = { a = "one", b = "# escaped" } # comment\nitems = [ [1,2], # comment\n  [3,4] ] # final\n+++\nbody'
  expect(updateMarkdown(text,{value:'next'},undefined)).toBe(text.replace('{ a = "one", b = "# escaped" }','"next"'))
  expect(()=>updateMarkdown(text,{items:'next'},undefined)).toThrow(englishT('engines:markdown.frontmatter.cantChange',{field:'items'}))
  const plain=text.replace('], # comment','],')
  expect(updateMarkdown(plain,{items:'next'},undefined)).toBe(plain.replace('[ [1,2],\n  [3,4] ]','"next"'))
})
it('a multiline YAML value ending in a newline is replaced without joining its neighboring key or body',()=>{
  const text='---\nx: |\n  foo\n  bar\nnext: keep\n---\nend'
  expect(updateMarkdown(text,{x:'hello'},undefined)).toBe('---\nx: hello\nnext: keep\n---\nend')
})
it('a plain word with only a yes/no suffix stays plain; a pair in an inline mapping is removed with one comma, its sibling kept',()=>{
  expect(updateMarkdown('---\nx: old\n---\n',{x:'alyes'},undefined)).toBe('---\nx: alyes\n---\n')
  // Once refused, though there's one right result: the pair goes with the comma beside it.
  expect(updateMarkdown('---\n{x: 1, y: 2}\n---\n',{x:null},undefined)).toBe('---\n{y: 2}\n---\n')
  expect(updateMarkdown('---\n{x: 1, y: 2}\n---\n',{y:null},undefined)).toBe('---\n{x: 1}\n---\n')
  expect(updateMarkdown('---\n{x: 1}\n---\n',{x:null},undefined)).toBe('---\n{}\n---\n')
  // Still refused: the comment after the comma would then start right after the brace, where
  // YAML no longer reads it as a comment.
  expect(()=>updateMarkdown('---\n{x: 1, # c\n y: 2}\n---\n',{x:null},undefined)).toThrow(englishT('engines:markdown.frontmatter.cantRemove', { field: 'x' }))
})

it('accepts implicit YAML keys as null without manufacturing a writable scalar span',()=>{
  for(const header of ['{unassigned}\n','? unassigned\n']) {
    const doc='---\n'+header+'---\nbody'
    expect(parseMarkdown(doc).values).toEqual({unassigned:null})
    // Refused on purpose: the key has no value text to replace, and a new "unassigned: new" line,
    // the only way the engine adds a value, would write the key a second time.
    expect(()=>updateMarkdown(doc,{unassigned:'new'},undefined)).toThrow(englishT('engines:markdown.frontmatter.cantChange', { field: 'unassigned' }))
  }
})
it('maps blank TOML lines, discarded assignments in comments, and repeated keys within a following table to the correct top-level span',()=>{
  for(const table of ['[vendor]','   [vendor]']){
    const doc='+++\n\nname = "first" # field\n# name = "not active"\n'+table+'\nname = "second"\n+++\nbody'
    expect(updateMarkdown(doc,{name:'edit'},undefined)).toBe(doc.replace('"first"','"edit"'))
  }
})
it('scans literal hash signs, backslashes before closing quotes, multiline literal triples and scalar signs in TOML',()=>{
  for(const raw of ["'literal # hash'","'final slash\\'","'''one # before\ntwo'''",'+19']){
    const doc='+++\nvalue = '+raw+'  # outside\nother = "untouched"\n+++\n'
    expect(updateMarkdown(doc,{value:'new'},undefined)).toBe(doc.replace(raw,'"new"'))
  }
  expect(()=>parseMarkdown('+++\na = { bad\n+++\n')).toThrow(englishT('engines:markdown.frontmatter.unreadable', { detail: '' }))
})
it('keeps a quoted unchanged scalar and a YAML block value occupying the last line can be removed',()=>{
  const text='---\nlead: 1\nx: |\n  body\n---\nAfter'
  expect(updateMarkdown(text,{x:null},undefined)).toBe('---\nlead: 1\n---\nAfter')
  const quoted='---\nx: "normal"\n---\n'
  expect(updateMarkdown(quoted,{x:'normal'},undefined)).toBe(quoted)
})
it('replaces complete TOML multiline strings whose internal quotes and hash signs look like syntax outside a triple',()=>{
  for(const [quote,inner] of [['"""','"'],["'''","'"]]){
    const raw=quote+'before '+inner+' # retained in text\nsecond'+quote
    const source='+++\nx = '+raw+' # outside\n+++\nTail'
    expect(updateMarkdown(source,{x:'new'},undefined)).toBe(source.replace(raw,'"new"'))
  }
})
it('preserves type when writing a one-element YAML string list or an explicit null element',()=>{
  const source='---\nx: [old]\n---\nTail'
  expect(updateMarkdown(source,{x:['Alpha']},undefined)).toBe(source.replace('[old]','[Alpha]'))
  expect(updateMarkdown(source,{x:[null]},undefined)).toBe(source.replace('[old]','[null]'))
})
it('removes an explicit YAML key that starts after the question mark, with its value on a separate line',()=>{
  // Once refused, though there's one right result: the "? x" line and its ": value" line go.
  const doc='---\n? x\n: value\nother: 2\n---\nTail'
  expect(updateMarkdown(doc,{x:null},undefined)).toBe('---\nother: 2\n---\nTail')
})

it('reparses both frontmatter and post-delimiter text before accepting a header-only edit',()=>{
  const candidate='---\nheading: Saved\n---\nOriginal body'
  expect(()=>verifyMarkdownHeader(candidate,{heading:'Saved'},'Original body')).not.toThrow()
  for(const changed of [candidate.replace('Saved','Other'),candidate+' ',candidate.replace('Original body','')]){
    expect(()=>verifyMarkdownHeader(changed,{heading:'Saved'},'Original body')).toThrow(englishT('engines:markdown.frontmatter.altersOther'))
  }
})
