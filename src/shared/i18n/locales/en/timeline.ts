import { BRAND } from '../../../brand'
import { MAX, MIN, COMBINE_MAX } from '../../../timeline/limits'

export const person = 'Person'
export const event = `${BRAND.name} event`
export const agent = 'Agent'
export const noReply = '(no text reply)'

interface Part { start: string; label: string }
interface Summary { id: string; summary: string }

export const RULES = `A part is a stretch of the conversation about one topic or task. Start a new part only when the
topic or the task changes, not for every message: a follow-up question, a correction, "go ahead" or
a request to finish the same thing continues the part it belongs to. A pause in time does not by
itself start a new part.

A label says what the part was about or what was done in it, in plain words a person would use,
at most 6 words, with no full stop and no quotes. Name the subject ("Licensing options for the
launch"), not the activity alone ("Discussion", "Follow-up", "More research").

A part always starts at one of the person's messages, given by its id (U1, U2, …).`

export const TIMELINE = `A timeline is a list of parts, each with the id of the person's message it starts at and a short label.`

export const SIZED = (last: Part | undefined, n: number) => `Parts should usually span ${MIN} to ${MAX} of the person's messages. A part of a single message is
right only when it changes subject outright. When a part grows past ${MAX} messages, split it where it
moved to a new stage, even within one subject: a new step, question or decision (for example, from
deciding an approach to testing it).${last && n > MAX ? `

The part "${last.label}" now spans ${n} of the person's messages, more than ${MAX}. Using the one-line
summaries above, start at least one new part inside it, at the message where it moved to a new
stage, and give its label. (Its start must come after ${last.start}.)` : ''}`

export const INTENTS = `  answer — replies to, answers or approves what the agent said
  develop — continues the same task: a follow-up, a correction, more detail, or the next step of it
  introduce — starts a new task or question within the conversation's subject (for example, from
    researching something to writing it up, or to a different question about it)
  change — moves to a different subject
  event — a message ${BRAND.name} posted in the person's place (a helper's result, a brief), not the person's own words`

export function dtsPrompt({ last, lastSummaries, context, messages, lastSize }: {
  last?: Part
  lastSummaries: Summary[]
  context: string
  messages: string
  lastSize: number
}) {
  const head = last
    ? `The timeline's last part so far is "${last.label}", which started at ${last.start}. What happened in it, one line per message:
${lastSummaries.length ? lastSummaries.map(s => `- ${s.id}: ${s.summary}`).join('\n') : '- (no summaries yet)'}

${context ? `Shown again for context, the last messages already in that part:\n${context}\n\n` : ''}New messages:
${messages}`
    : `This is the start of the conversation. Messages:
${messages}`
  return `You keep a timeline of a conversation between a person and an agent. ${TIMELINE}

${head}

For each new message${context ? ', and each message shown again for context,' : ''} decide:
- summary: what the person asked or did in it, in one short sentence.
- intent: one of
${INTENTS}
- new_part: YES exactly when the intent is introduce or change; otherwise NO. Judge the intent with the 1 to 3 messages before and after it.${context ? ' A message shown again for context can start a new part, if what followed shows the topic changed there.' : ''}

${RULES}
${SIZED(last, lastSize)}

Then give ${last ? 'the new parts, each starting at a message marked YES, and "last_label": the label of the part that was last before these messages, unchanged unless it no longer describes that part. Don\'t widen a label to take in a new task: a new task is a new part.' : 'all the parts, the first starting at U1.'}

Answer with JSON only:
{"messages": [{"id": "U5", "summary": "…", "intent": "develop", "new_part": "NO"}, …],
 "parts": [{"start": "U…", "label": "…"}, …]${last ? ',\n "last_label": "…"' : ''}}`
}

export function combinePrompt(entries: (Part & { size: number; summaries: Summary[] })[]) {
  return `You keep a timeline of a conversation between a person and an agent. ${TIMELINE}

Below is the timeline so far. Under each entry is a one-line summary of each of the person's messages in it.
Some neighbouring entries may be one stage of the same work, split only because of a short aside, a commit, a status check or a follow-up. Join such neighbours into one entry. Rules:
- Only join entries that are next to each other. Never split an entry or move where one starts.
- A joined entry covers at most ${COMBINE_MAX} of the person's messages.
- Leave an entry alone when it is a stage of its own. Most entries should stay as they are.
- A joined entry gets a label that covers what it holds; an entry left alone keeps its label exactly.

${RULES}

Timeline:
${entries.map(e => `- ${e.start} (${e.size} message${e.size > 1 ? 's' : ''}): ${e.label}\n${e.summaries.map(s => `    ${s.id}: ${s.summary}`).join('\n')}`).join('\n')}

Answer with JSON only: {"parts": [{"start": "U1", "label": "…"}, …]}, in order, every start one of the starts above, the first U1.`
}
