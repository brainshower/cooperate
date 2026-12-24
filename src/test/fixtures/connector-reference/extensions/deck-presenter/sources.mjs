import { join } from 'node:path'
import { documentConnector } from '../../kit/document-connector.mjs'
import { contract, parse } from './sources/deck.mjs'

export default ({ work }) => ({ deck: documentConnector(join(work, 'review.pptx'), contract, parse) })
