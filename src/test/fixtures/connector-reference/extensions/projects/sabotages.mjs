// Realistic mistakes in actions.mjs. Each should make at least one example fail.
const file = 'extensions/projects/actions.mjs'
export default [
  { name: 'add-project writes its milestones into the Projects table', file,
    find: 'if (first.length) plan.milestones = await newMilestones(milestones, id, first)',
    replace: 'if (first.length) plan.projects.push(...(await newMilestones(milestones, id, first)))' },
  { name: 'add-project drops the milestones it was given', file,
    find: 'if (first.length) plan.milestones = await newMilestones(milestones, id, first)',
    replace: '' },
  { name: 'add-milestone keeps the project code as typed, not the real one', file,
    find: 'const steps = await newMilestones(milestones, p.id, [{ milestone, due }])',
    replace: 'const steps = await newMilestones(milestones, project, [{ milestone, due }])' },
  { name: 'due-soon leaves out the last day of the window', file,
    find: 'const inWindow = (due) => due && due <= until',
    replace: 'const inWindow = (due) => due && due < until' },
  { name: 'due-soon lists projects that are Done', file,
    find: "allProjects.filter(p => p.fields.status !== 'Done' && inWindow(p.fields.due))",
    replace: 'allProjects.filter(p => inWindow(p.fields.due))' },
  { name: 'due-soon counts a milestone due today as overdue', file,
    find: 'overdue: x.due < today', replace: 'overdue: x.due <= today' },
]
