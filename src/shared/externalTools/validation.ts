import { AjvJsonSchemaValidator } from '@modelcontextprotocol/sdk/validation/ajv'
import type { ActionInfo } from './types'

export function toolArgumentError(schema: ActionInfo['inputSchema'], value: unknown): string | undefined {
  try {
    return new AjvJsonSchemaValidator().getValidator(schema)(value).errorMessage
  } catch {
    return '$schema'
  }
}
