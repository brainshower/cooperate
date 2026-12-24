import { ActionError } from 'cooperate'

function chart(source) {
  const [record] = source.read()
  if (!record) throw new ActionError('not-found', 'This diagram has no chart yet.')
  return record
}
export default {
  'show-chart'(_, { chart }) { return {result: chart.read()} },
  'set-source'({ source }, { chart }) {
    const [existing] = chart.read()
    const step = existing ? {op: 'set', id: existing.id, body: source} : {op: 'add', kind: 'chart', fields: {}, body: source}
    return {plan: {chart: [step]}, result: {source}}
  },
  'select-elements'({ selected }, sources) {
    const record = chart(sources.chart)
    return {plan: {chart: [{op: 'set', id: record.id, fields: {selected}}]}, result: {selected}}
  },
}
