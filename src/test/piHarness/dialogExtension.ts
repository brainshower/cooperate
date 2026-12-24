export default function (pi: any) {
  pi.registerTool({
    name: 'generic_dialog', label: 'Generic dialog', description: 'Select a value',
    parameters: { type: 'object', properties: {} },
    async execute(_id: string, _args: unknown, _signal: unknown, _update: unknown, ctx: any) {
      const value = await ctx.ui.select('Pick one', ['Alpha', 'Beta'])
      return { content: [{ type: 'text', text: value === undefined ? 'not answered' : value }], details: {} }
    },
  })
}
