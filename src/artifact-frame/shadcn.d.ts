// The frame build resolves `artifact-shadcn/<name>` to the unmodified upstream
// shadcn sources in ./shadcn/ui, which are kept out of the type-checked program.
declare module 'artifact-shadcn/*' {
  const component: Record<string, unknown>
  export = component
}
