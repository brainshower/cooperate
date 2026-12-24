import type { MapConfig, MapNodeRecord } from '../../shared/maps'
export const timestamp = '2026-09-16T12:00:00.000Z'
export const config = (): MapConfig => ({ id: 'map_000001', name: 'Research', slug: 'research', owner: 'human:matt', created_by: 'human:matt', created_at: timestamp, updated_at: timestamp, archived_at: null, visibility: 'private', participants: [] })
// eslint-disable-next-line messages/no-hardcoded-message -- this test fixture names a sample node
export const node = (id = 'nod_000001', parent: string | null = null): MapNodeRecord => ({ id, parent, order: 'a1', title: 'Research topic', links: [], created_at: timestamp, updated_at: timestamp, archived_at: null, description: 'Details', comments: [], filename: '' })
export const event = { actor: 'human:matt', action: 'node-created' as const }
