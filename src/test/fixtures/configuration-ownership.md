# Configuration ownership

Setting ownership rows for the settingSides test.

## App settings, section by section

| Section | Setting | Side |
|---|---|---|
| General | Your name and color | S, 5 (Q-23) |
| General | Warn before quit; let other computers connect to this one (the server switch, Always-On Server REQ-029, 2026-12-08); notifications and "only when not in front"; privacy notice; first-run onboarding; receive beta builds | D, 2 (about this installation and the screen I'm at) |
| General | Open Files for new workspaces | S, 5 |
| Connections | AI model sign-ins and keys; custom endpoints and local model servers; GitHub token | S, 1 (sign-ins: "The agent's provider sign-ins" above) |
| Connections | Speech keys (Deepgram, Groq) | Each side its own copy, with an offer to copy (Q-1, decided 2026-11-27) |
| Appearance | Which theme, the light and dark pair, toolbar position, interface size, tab and canvas text sizes, editor, preview and terminal fonts, caption size and contrast | D-override, 2 and 5 |
| Appearance | My own themes (their definitions) | S, 5: every device can pick them |
| AI | Default model, default thinking level, how long an idle agent waits before sleeping, global skills, Timeline, Timeline model | S, 1 |
| AI | Web search provider and key | S, 1: the agent searches where it works (Q-3) |
| AI | Collapse finished work, Details, Width | D-override, 2 |
| Voice | Voice model, send immediately | D-override, 5: about me, used on the device (Q-7) |
| Voice | Speech services (the Primary and its fallbacks) | D, 2: speech is sent from this computer, and an entry names this computer's own custom endpoints (Voice Models Plan §3) |
| Voice | Show words as you speak | D, 2: follows this computer's Primary, which only this computer's speech services decide (Voice Models Plan §3) |
| Voice | Input device, play sounds, chimes, the voice deck folded | D, 2 |
| Canvas | Zoom speed, minimap, snap to grid, auto-focus largest panel, suggest where new panels go, show worktree territory | D-override, 2 |
| Browser | Homepage, search engine, new tab opens, open links from terminals | S, 5 (Q-9) |
| Browser | Proxy | S, 1: the browser uses the server's network (Q-9) |
| Browser | History, bookmarks, cookies, saved sign-ins, the AI's browser data | S, 1 (Q-2, Q-12, Q-14) |
| Extensions | Installed and enabled extensions, their approvals | S, 1 (Q-8) |
| External tools | Tools the agent may use, built-in tools, their keys, MCP servers imported from other apps | S, 1 (Q-4). Imports read the server's other apps |
| Keyboard shortcuts | Custom shortcuts | S, kept per platform (Mac, Linux) (Q-6) |
| Terminal | Default shell, how many lines it keeps, suspend idle background terminals | S, 1: terminals run on the server and keep their history for every screen |
| Terminal | Scroll speed, text contrast, blinking cursor, Option as Meta | D-override, 2 |
| Terminal agents | Let terminal agents control CoOperate, each permission | S, Q-15 |
| Sidebar | Show the file tree on launch | D-override, 2 |
| Files | Show dot files | D-override, 2 |
| Files | Show last-updated times | D, 2 |
| Advanced | Worktree territories, close panels when discarding a worktree | S, 1 |
| Advanced | Disable GPU text rendering | D, 2 |
| Advanced | Optimization capture on this computer | D, 2 |
| Advanced | Open settings.json | Two files, one per side (Q-25) |

## Lists and history

| Item | Stored today | Side (2026-12-07) |
|---|---|---|
| Recent workspaces | Each app (`recent-projects.json`) | **Server** for its own workspaces (N-6); the device remembers its own local ones and its servers |
| Saved remote connections | Connecting computer (`remote-workspaces.json`) | **Device** (my list of servers) |
| Sidebar arrangement | Each app (`sidebar.json`; which side each view sits on is now the `sidebarLayout` setting) | **Server**, device may override (Q-10), the same rule as the theme; built in sub-phase 2 |
| The navigation area's sections, width, what's hidden, and whether it's popped out | Each app (`sidebar.json`; the pop-out in `navigator.json`) | **Device** (up to the computer in front of the person) |
| Saved window layouts | Each app (`layouts.json`) | **Server**, device may override (Q-11) |
| Where I'm looking on the canvas, window placement on monitors | Each window | **Device** (Q-10, Q-11) |
| Minimap position and size, other placement (`ui-state.json`) | Each app | **Device** (how this screen is arranged) |
| Agent activity history | Each app (`agent-overview/`) | **Server.** The record of the work |
| Interrupted and paused work | Each app (`agent/interrupts.json`) | **Server.** Resumed there |
| Attached chats | Each app | **Server.** Agent work |
| Browser history, bookmarks and cookies | Each app (`browser-history.json`, `browser-bookmarks.json`, browser stores) | **Server** (Q-12) |
| Terminal logs | Each app (`TerminalLogs/`) | **Server** (Q-13) |
| Canvas wallpaper images | Each app (`canvas-backgrounds/`) | **Server**, with the workspace setting that uses them |
| Update state, usage analytics state, settings "new" markers | Each app | **Device** (about this installation) |
