// Projects' actions. Each returns { plan, result } and never writes: CoOperate applies the
// plan through the source's engine, on a copy, checked, then swapped in.
import { ActionError } from '../../kit/actions.mjs'

const lc = (v) => String(v).trim().toLowerCase()

// Find one row by its identifier, typed in any case, or fail with not-found. Plans then name the
// row by its real identifier, row.id.
async function one(source, id, what) {
  const row = (await source.read()).find(r => lc(r.id) === lc(id))
  if (!row) throw new ActionError('not-found', `There's no ${what} ${id}.`)
  return row
}

// The day `days` after an ISO date, as an ISO date.
const addDays = (iso, days) => new Date(Date.parse(`${iso}T00:00:00Z`) + days * 86400000).toISOString().slice(0, 10)

// New milestones for a project, checked against the names already used and against each other.
async function newMilestones(milestones, project, list) {
  const used = new Map((await milestones.read()).map(r => [lc(r.id), r]))
  const steps = []
  for (const { milestone, due } of list) {
    const name = milestone.trim()
    if (!name) throw new ActionError('invalid-input', 'A milestone needs a name.')
    const taken = used.get(lc(name))
    if (taken) throw new ActionError('duplicate-milestone', `There's already a milestone called ${taken.id}${taken.fields ? ` (on ${taken.fields.project})` : ''}. Give this one another name.`)
    used.set(lc(name), { id: name })
    steps.push({ op: 'add', fields: { project, milestone: name, due, done: 'No' } })
  }
  return steps
}

export default {
  async 'add-project'({ code, name, owner, status, due, milestones: first = [] }, { projects, milestones }) {
    const id = code.trim()
    if (!id || !name.trim()) throw new ActionError('invalid-input', 'A project needs a code and a name.')
    const taken = (await projects.read()).find(r => lc(r.id) === lc(id))
    if (taken) throw new ActionError('duplicate-project', `There's already a project ${taken.id} (${taken.fields.name}). Give this one another code.`)
    const fields = { code: id, name: name.trim(), owner: owner?.trim() || null, status, due }
    const plan = { projects: [{ op: 'add', fields }] }
    if (first.length) plan.milestones = await newMilestones(milestones, id, first)
    return { plan, result: { id, fields, milestones: first.map(m => m.milestone.trim()) } }
  },

  async 'add-milestone'({ project, milestone, due }, { projects, milestones }) {
    const p = await one(projects, project, 'project')
    const steps = await newMilestones(milestones, p.id, [{ milestone, due }])
    return { plan: { milestones: steps }, result: { id: steps[0].fields.milestone, fields: steps[0].fields } }
  },

  async 'mark-milestone-done'({ milestone }, { milestones }) {
    const m = await one(milestones, milestone, 'milestone')
    return { plan: { milestones: [{ op: 'set', id: m.id, fields: { done: 'Yes' } }] }, result: { id: m.id, fields: { ...m.fields, done: 'Yes' }, already: m.fields.done === 'Yes' } }
  },

  async 'set-project-status'({ project, status }, { projects }) {
    const p = await one(projects, project, 'project')
    return { plan: { projects: [{ op: 'set', id: p.id, fields: { status } }] }, result: { id: p.id, fields: { ...p.fields, status } } }
  },

  // Projects not Done and milestones not done whose due date is on or before the last day of
  // the window, earliest first. Overdue ones are included: they're still to do.
  async 'due-soon'({ days }, { projects, milestones }, { today }) {
    const until = addDays(today, days)
    const inWindow = (due) => due && due <= until
    const allProjects = await projects.read()
    const nameOf = Object.fromEntries(allProjects.map(p => [lc(p.id), p.fields.name]))
    const items = [
      ...allProjects.filter(p => p.fields.status !== 'Done' && inWindow(p.fields.due))
        .map(p => ({ id: p.id, kind: 'project', name: p.fields.name, due: p.fields.due, fields: p.fields })),
      ...(await milestones.read()).filter(m => m.fields.done !== 'Yes' && inWindow(m.fields.due))
        .map(m => ({ id: m.id, kind: 'milestone', name: m.fields.milestone, project: m.fields.project, projectName: nameOf[lc(m.fields.project)] ?? null, due: m.fields.due, fields: m.fields })),
    ].map(x => ({ ...x, overdue: x.due < today }))
    items.sort((a, b) => a.due.localeCompare(b.due) || String(a.id).localeCompare(String(b.id)))
    return { result: items }
  },
}
