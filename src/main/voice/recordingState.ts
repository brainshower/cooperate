let query: (owner: number) => boolean = () => false
export function setVoiceRecordingQuery(next: (owner: number) => boolean): void { query = next }
export function isVoiceRecording(owner: number): boolean { return query(owner) }
