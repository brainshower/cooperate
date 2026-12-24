// The states every view has: loading, failed, nothing yet, a save that was
// refused, and a link whose target is gone.
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Empty, EmptyDescription, EmptyHeader, EmptyTitle } from "@/components/ui/empty"
import { Skeleton } from "@/components/ui/skeleton"

export function Loading() {
  return (
    <div className="space-y-2 p-3" aria-busy="true">
      <Skeleton className="h-9 w-full" />
      <Skeleton className="h-14 w-full" />
      <Skeleton className="h-14 w-full" />
    </div>
  )
}

export function Failed({ message, onRetry }) {
  return (
    <div className="p-3">
      <Alert variant="destructive">
        <AlertTitle>This couldn't be loaded</AlertTitle>
        <AlertDescription>{message}</AlertDescription>
      </Alert>
      <Button variant="outline" size="sm" className="mt-3" onClick={onRetry}>Try again</Button>
    </div>
  )
}

export function Nothing({ title, children }) {
  return (
    <Empty>
      <EmptyHeader>
        <EmptyTitle>{title}</EmptyTitle>
        <EmptyDescription>{children}</EmptyDescription>
      </EmptyHeader>
    </Empty>
  )
}

export function Refused({ message }) {
  if (!message) return null
  return (
    <Alert variant="destructive" className="mb-3">
      <AlertDescription>{message}</AlertDescription>
    </Alert>
  )
}

// A link whose target was archived or deleted is said plainly, never hidden.
export function MissingLink({ children }) {
  return <Badge variant="outline" className="text-destructive">{children}</Badge>
}
