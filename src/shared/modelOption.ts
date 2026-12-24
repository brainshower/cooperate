import type { CodingModelDescriptor, ConnectionMethod } from './types'
import { paidModelLabel } from './modelPaymentLabel'
export interface ModelOption {
  provider:string
  model:string
  label?:string
  endpointName?:string
  method?:ConnectionMethod
}
export function toModelOption(model:CodingModelDescriptor):ModelOption {
  return {provider:model.provider,model:model.id,label:paidModelLabel(model),method:model.method,endpointName:model.endpointName}
}
