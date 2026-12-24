// =============================================================================
// Names of the environment variables the app hands to the processes it starts
// (terminals, the agent, hooks, extension servers, skills checks, the pi
// launcher, SSH) and that those processes read back. One place, every name
// built from the registry's env prefix.
//
// Developer and test switches (CATE_E2E*, CATE_PERF*, CATE_LIVE_*, …) are not
// handed-over names and are not in this list.
//
// Bundled agent add-ons import this file; the installer inlines it (see
// src/agent/main/inlineBrand.ts), so keep it a plain object of strings.
// =============================================================================

import { BRAND } from './brand'

const P = BRAND.pinned.envPrefix

export const ENV_NAMES = {
  /** First-party endpoint URL a terminal / agent / extension server calls. */
  API: `${P}API`,
  /** Bearer token for API. */
  TOKEN: `${P}TOKEN`,
  /** The pty id; hooks echo it back so events correlate to the terminal. */
  TERMINAL_ID: `${P}TERMINAL_ID`,
  /** The CLI session a terminal's calls belong to. */
  CLI_SESSION_ID: `${P}CLI_SESSION_ID`,
  /** Credential that identifies the calling actor (sent as the actor header). */
  ACTOR_TOKEN: `${P}ACTOR_TOKEN`,
  /** Current bash tool call, scoped to one command environment. */
  TOOL_CALL_ID: `${P}TOOL_CALL_ID`,
  /** Owning panel of a terminal or agent. */
  PANEL_ID: `${P}PANEL_ID`,
  /** Placement group of a terminal. */
  PLACEMENT_GROUP: `${P}PLACEMENT_GROUP`,
  /** Agent hook ingestion endpoint and per-terminal token. */
  HOOK_ENDPOINT: `${P}HOOK_ENDPOINT`,
  HOOK_TOKEN: `${P}HOOK_TOKEN`,
  /** Credential broker handshake with the pi launcher. */
  AUTH_TOKEN: `${P}AUTH_TOKEN`,
  AUTH_PARENT: `${P}AUTH_PARENT`,
  AUTH_PARENT_TOKEN: `${P}AUTH_PARENT_TOKEN`,
  AUTH_VERSION: `${P}AUTH_VERSION`,
  /** Test override for the extensions folder (never set in production). */
  EXTENSIONS_ROOT: `${P}EXTENSIONS_ROOT`,
  /** Test override for the agent's MCP config file (never set in production). */
  MCP_CONFIG: `${P}MCP_CONFIG`,
  /** Worker agents: the tools a worker may call, and the kind of hand-off. */
  ALLOWED_TOOLS: `${P}ALLOWED_TOOLS`,
  HANDOFF_KIND: `${P}HANDOFF_KIND`,
  /** Voice sessions. */
  VOICE_MAX_OUTPUT_TOKENS: `${P}VOICE_MAX_OUTPUT_TOKENS`,
  VOICE_LAST_GUARDED: `${P}VOICE_LAST_GUARDED`,
  /** Input of the disposable skills-check pi process. */
  SKILLS_CHECK_INPUT: `${P}SKILLS_CHECK_INPUT`,
  /** SSH key passphrase handed to the askpass helper, and the helper's path. */
  SSH_PASSPHRASE: `${P}SSH_PASSPHRASE`,
  SSH_ASKPASS_SCRIPT: `${P}SSH_ASKPASS_SCRIPT`,
  /** The socket a sign-in's askpass helper asks its questions over (askpassRelay.ts). */
  SSH_ASKPASS_RELAY: `${P}SSH_ASKPASS_RELAY`,
  /** Set on the local runtime daemon: the login shell env is already applied. */
  LOGIN_ENV_RESOLVED: `${P}LOGIN_ENV_RESOLVED`,
} as const

export type EnvNameKey = keyof typeof ENV_NAMES

/** ssh `SendEnv=-<pattern>`: never forward the SSH_* names to the remote host. */
export const SSH_ENV_PATTERN = `${P}SSH_*`
