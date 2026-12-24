// The skills CoOperate seeds into every workspace for its own agent, by slug. The seeder
// installs each one; the journal names them `built-in` (Optimization Capture REQ-020 AC4).
// `cli` is also seeded for terminal agents; the rest only for the built-in agent.

export const SEEDED_SKILL_SLUGS = ['cli', 'research', 'artifact', 'design', 'build-extension', 'pptx'] as const
