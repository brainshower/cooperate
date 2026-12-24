import remarkGfm from 'remark-gfm'
import remarkBreaks from 'remark-breaks'

/** Bodies and append-only comments share the same notes-oriented markdown. */
export const markdownConfig = { remarkPlugins: [remarkGfm, remarkBreaks] }
export { BODY_PREVIEW_LINES, DETAIL_MIN_WIDTH } from './pane'
