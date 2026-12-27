import { KeyedLock } from './keyedLock'

// Repairs and ordinary chat writes change the same registry.
export const chatWrites = new KeyedLock()
