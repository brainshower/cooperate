declare module 'write-file-atomic' {
  export function sync(path: string, data: string | Buffer, options: { mode: number; fsync: boolean }): void
}
