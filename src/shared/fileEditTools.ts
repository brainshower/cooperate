/** Tool names we render as file edits (diff/preview) rather than generic args. */
export const EDIT_NAMES: ReadonlySet<string> = new Set([
  'edit', 'write', 'multi_edit', 'multiedit', 'multiEdit', 'MultiEdit',
  'str_replace', 'str_replace_based_edit_tool', 'str_replace_editor',
  'apply_patch', 'edit_file', 'editFile',
])
