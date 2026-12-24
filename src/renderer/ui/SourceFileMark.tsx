import { FileCsv, FileText, FileXls } from '@phosphor-icons/react'

export function SourceFileMark({ path, className }: { path: string; className?: string }) {
  const Mark = /\.(xlsx|ods)$/i.test(path) ? FileXls : /\.(csv|tsv)$/i.test(path) ? FileCsv : FileText
  return <Mark size={16} aria-hidden className={className} />
}
