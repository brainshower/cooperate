// One set of actions for build 3's three people extensions. Only the contract differs.
import { ActionError } from '../../kit/actions.mjs'

const one = async (people, email) => {
  const p = (await people.read()).find(r => r.id === email)
  if (!p) throw new ActionError('not-found', `There's no ${email}.`)
  return p
}
export default {
  async 'add-person'({ name, email, company, status }, { people }) {
    if ((await people.read()).some(r => r.id === email)) throw new ActionError('duplicate-email', 'That email is already there.')
    const fields = { name, email, company: company ?? null, status: status ?? null }
    return { plan: { people: [{ op: 'add', fields }] }, result: fields }
  },
  async 'set-status'({ person, status }, { people }) {
    await one(people, person)
    return { plan: { people: [{ op: 'set', id: person, fields: { status } }] }, result: { email: person, status } }
  },
  async 'remove-person'({ person }, { people }) {
    await one(people, person)
    return { plan: { people: [{ op: 'remove', id: person }] }, result: null }
  },
  async 'find-people'({ status }, { people }) {
    return { result: (await people.read()).filter(r => !status || r.fields.status === status) }
  },
}
