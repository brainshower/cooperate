// A button with an icon or an accessible label uses the shared tooltip.
export default {
  meta: {
    type: 'problem',
    schema: [],
    messages: { native: 'Use Tooltip for an icon button instead of the native title.' },
  },
  create(context) {
    return {
      JSXElement(node) {
        const { name, attributes } = node.openingElement
        if (name.name !== 'button') return
        const title = attributes.find(attr => attr.name?.name === 'title')
        if (!title) return
        if (node.children.some(child => child.type === 'JSXText' && /[a-zA-Z]/.test(child.value))) return
        // A clipped text row can expose its full path or workspace name on hover.
        if (node.children.some(child => child.type === 'JSXElement' &&
          child.openingElement.attributes.some(attr => attr.name?.name === 'className' &&
            /\btruncate\b/.test(context.sourceCode.getText(attr))))) return
        context.report({ node: title, messageId: 'native' })
      },
    }
  },
}
