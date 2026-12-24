// The CRM's actions, over its contacts sheet (a file connector) and its own call records
// (the records connector). Each returns a plan and a result; nothing here touches a file.
import { ActionError } from '../../kit/actions.mjs'

async function contact(contacts, email) {
  const c = (await contacts.read()).find(r => r.id === email)
  if (!c) throw new ActionError('not-found', `There's no contact ${email} in the sheet.`)
  return c
}

export default {
  async 'add-contact'({ name, email, company, status, tag }, { contacts }) {
    if ((await contacts.read()).some(r => r.id === email)) throw new ActionError('duplicate-email', 'A contact with that email is already in the sheet.')
    const fields = { name, email, company: company ?? null, status, tags: tag ?? null }
    return { plan: { contacts: [{ op: 'add', fields }] }, result: fields }
  },
  async 'update-contact'({ contact: email, company, status, 'deal-value': dealValue, tag }, { contacts }) {
    const changes = Object.fromEntries(Object.entries({ company, status, dealValue, tags: tag }).filter(([, v]) => v !== undefined))
    if (!Object.keys(changes).length) throw new ActionError('nothing-to-change', 'Give at least one thing to change.')
    await contact(contacts, email)
    return { plan: { contacts: [{ op: 'set', id: email, fields: changes }] }, result: { email, ...changes } }
  },
  async 'log-call'({ contact: email, on, notes }, { contacts, call }) {
    await contact(contacts, email)
    // Two sources, in a fixed order: the CRM's own record first, then the sheet (§3.6).
    return { plan: {
      call: [{ op: 'add', kind: 'call', fields: { contact: email, on }, body: notes ?? '' }],
      contacts: [{ op: 'set', id: email, fields: { lastContacted: on } }],
    }, result: { contact: email, on } }
  },
  async 'find-contacts'({ status, company, tag }, { contacts }) {
    const rows = (await contacts.read()).filter(r =>
      (!status || r.fields.status === status) &&
      (!company || (r.fields.company ?? '').toLowerCase().includes(company.toLowerCase())) &&
      (!tag || (r.fields.tags ?? []).includes(tag)))
    return { result: rows }
  },
  async 'remove-contact'({ contact: email }, { contacts }) {
    await contact(contacts, email)
    return { plan: { contacts: [{ op: 'remove', id: email }] }, result: null }
  },
}
