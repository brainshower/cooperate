/* global window */
const host = window.cooperate
async function action(name, input = {}) {
  const reply = await host.actions.call(name, input)
  if (!reply.ok) throw Object.assign(new Error(reply.message), {code: reply.code})
  return reply
}
export async function everyRecord() { return (await action('list-notes')).result }
export async function readNote(item, id) {
  const record = (await action('read-note', {note: id})).result
  return {...record.fields, text: record.body || ''}
}
export async function data(cmd, args) {
  if (cmd === 'add') {
    const position = {color: args.set.color, x: args.set.x, y: args.set.y}
    const reply = args.body ? await action('add-note', {...position, text: args.body}) : await action('start-note', position)
    return {id: reply.changed[0]?.slice('note:'.length)}
  }
  if (cmd === 'remove') return action('remove-note', {note: args.record})
  if (cmd === 'edit') {
    const fields = {...args.set}
    for (const key of args.unset ?? []) fields[key] = null
    return action('change-note', {note: args.record, fields, ...(args.body !== undefined && {text: args.body})})
  }
  const reply = await host.data[cmd](args)
  if (reply?.ok === false) throw new Error(reply.message)
  return reply
}
