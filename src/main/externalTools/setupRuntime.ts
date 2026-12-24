import { gallerySetup } from './gallerySetup'
import { createToolImporter } from './imports'
import { createToolProposals } from './proposals'
import { externalToolHost } from './toolHost'

export const toolImporter = createToolImporter(externalToolHost)
export const toolProposals = createToolProposals(externalToolHost, gallerySetup, toolImporter)
