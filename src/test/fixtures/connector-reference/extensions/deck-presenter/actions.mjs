// Deck Presenter's actions on its deck, a read-only document. Presenting itself (the slide on
// screen, builds, speed) is the panel's own state, not data, so it isn't an action.
import { ActionError } from '../../kit/actions.mjs'
export default {
  async 'list-slides'(input, { deck }) {
    const [d] = await deck.read()
    return { result: d.fields.titles.map((t, i) => ({ id: String(i + 1), title: t })) }
  },
  async 'deck-info'(input, { deck }) {
    const [d] = await deck.read()
    return { result: [{ id: d.id, ...d.fields }] }
  },
}
