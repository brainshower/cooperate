/** A structured delivery prefix, never inferred from human-readable prose. */
export const workerResultMarker = (actorId: string) => `<cate-worker-result actor="${actorId.replaceAll('&', '&amp;').replaceAll('"', '&quot;').replaceAll('<', '&lt;')}"/>`
export const isWorkerResultDelivery = (text: string): boolean => /^<cate-worker-result actor="[^"<>]+"\/>\r?\n/.test(text)
