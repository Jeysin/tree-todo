<div align="center">
  <img src="assets/icon-1024.png" width="88" alt="Tree Todo" />

  <h1>Tree Todo</h1>

  <p><b>Structure your to-dos as a tree. Let progress propagate on its own.</b></p>

  <p>
    Unlimited nesting · Automatic status propagation · Tree &amp; flat views · <b>AI Agent collaboration</b> · Local-first<br />
    A Windows / macOS / Linux desktop app (Tauri 2 + Rust + React)
  </p>

  <p>
    <a href="LICENSE"><img src="https://img.shields.io/badge/License-MIT-blue.svg" alt="License: MIT" /></a>
    <img src="https://img.shields.io/badge/platform-Windows%20%7C%20macOS%20%7C%20Linux-lightgrey" alt="Platform" />
    <img src="https://img.shields.io/badge/Tauri-2-24C8DB" alt="Tauri 2" />
    <a href="https://github.com/Jeysin/tree-todo/releases/latest"><img src="https://img.shields.io/github/v/release/Jeysin/tree-todo?display_name=tag&sort=semver" alt="release" /></a>
  </p>
</div>

<div align="center">
  <b>English</b> &nbsp;|&nbsp; <a href="./README.zh-CN.md">简体中文</a>
</div>

<br />

![Tree view: a to-do tree where finished branches turn grey](assets/screenshots/tree.png)

> The task tree in the screenshots is demo data.

## What it is

Past a few dozen items, a flat list stops telling you what belongs to what. A mind map fixes the structure but leaves nodes without state: finish a subtask and you have to tick the parent by hand, add a new subtask and you have to remember to set it back to pending.

Tree Todo does both at once. Tasks are organised as a tree, and state propagates along it. You only tick tasks; whether a category is finished is worked out by the tree.

Any task can also be handed to an AI Agent. Copy a prompt, the Agent reports back when it starts and when it finishes, and the tree shows which node is running and which is waiting for you. An Agent can only push a task to "Awaiting review" — ticking it off is your call.

## Features

### 1. Tree view

Root on the left, subtasks growing rightward, no depth limit, long text wraps. Two-finger pan and pinch zoom on a trackpad, `Shift+1` fits the whole tree.

### 2. Status propagates on its own

A node with children is a category; a node without children is a task. You tick tasks, the tree works out the categories:

| What you do | What happens |
| --- | --- |
| Tick a parent | The whole branch completes with it |
| All subtasks complete | The parent completes and it propagates upward |
| Add a subtask under a finished node | That node goes back to pending |
| Untick any subtask | All of its ancestors go back to pending |

Finished branches get a strikethrough and turn grey. Propagation and the write happen in one transaction, so rapid clicking never leaves the UI and the database out of step.

### 3. Flat view

![Flat view: what's left on the left, what's done on the right, each row with its path](assets/screenshots/flat.png)

Tasks only, no categories. What's left follows the tree's order on the left, what's done is sorted by completion time on the right. Every row carries its path; click one to jump back to the node.

### 4. Hide done

![Hide done: finished branches collapse away](assets/screenshots/hide-done.png)

The eye icon in the top bar tucks away every finished branch, and the switch is remembered per document. On a big tree it is the fastest way to focus.

### 5. Search

![Search overlay: matches task content and notes](assets/screenshots/search.png)

`⌘F` searches task content and notes. Pick with the arrow keys, press `Enter`, and the tree expands the ancestors, scrolls the node into view and highlights it.

### 6. Stats

![Stats view: completion rate of leaf tasks and completions over the last 7 days](assets/screenshots/stats.png)

How many tasks the current document has, how many are done, the completion rate, and how many were finished on each of the last 7 days. Categories are not counted, so the percentage is not diluted.

### 7. AI Agent collaboration

![AI Agent collaboration: dispatch → execute → review](assets/screenshots/agent-flow.png)

Right-click a task, choose "Copy Prompt (with receipt)", and paste it into any MCP-capable Agent — Trae, Claude Code, Codex. The Agent calls `tree_todo_start` before it begins, and the node lights up as "Running" with a timer; it calls `tree_todo_complete_tasks` when done, and the node becomes "Awaiting review".

![Execution badges: Trae is running, Codex handed back two tasks awaiting review](assets/screenshots/agent-badge.png)

The running / awaiting-review counters in the top bar open the run drawer for that round: who ran it, how long it took, each node's receipt and the prompt it was given. Accepting and rejecting happen there too.

![Run drawer: Agent, elapsed time, per-node receipts and prompt snapshot](assets/screenshots/agent-run-drawer.png)

### 8. Documents and folders

![Sidebar: nestable folders, right-click to manage documents and folders](assets/screenshots/sidebar.png)

Each document is its own tree in its own SQLite file. Folders nest, drag to reorder or move into a folder, right-click to create, export or rename.

### 9. Keyboard first

![Shortcuts panel](assets/screenshots/shortcuts.png)

`N` for a new task, `Tab` for a subtask, `Enter` for a sibling, `S` to tick it off — a whole thread without touching the mouse. `⌘1`–`⌘4` switch between tree, flat, stats and overview.

### 10. Light and dark themes

![Light and dark theme side by side](assets/screenshots/theme.png)

Follow the system, or pick light or dark.

### 11. Overview

![Overview: completions across all documents on one calendar heatmap](assets/screenshots/overview.png)

Completions and creations from every document, archived ones included, on a single calendar heatmap with a per-day bar chart underneath. Click a day to see what was done, click a row to jump back to the node. Current streak, longest streak and daily average sit on top.

### 12. Backup to your own WebDAV

![Data backup settings: WebDAV endpoint, interval, retention and the backup items](assets/screenshots/settings-backup.png)

Put a WebDAV address in Settings — Jianguoyun, Nextcloud, Synology, a box of your own — and the app uploads a snapshot as often as you ask, with the contents you tick. Restoring is manual: pick a snapshot, confirm it once more. The app never pulls anything from the remote on startup.

### 13. Data stays on your disk

One SQLite file per document, written on every action, so there is no "Save" button. No account, no telemetry, no network by default; the only server it talks to is the WebDAV one you configure. A document, a folder or everything can be exported to a single `.json` and imported back as it was.

## Working with AI Agents

1. Settings → MCP Integration → Copy MCP config, and paste it into your Agent's MCP settings:

```json
{
  "mcpServers": {
    "tree-todo": {
      "url": "http://127.0.0.1:39401/mcp",
      "headers": {
        "Authorization": "Bearer <the token shown in Settings>",
        "X-Tree-Todo-Agent": "Trae"
      }
    }
  }
}
```

2. Right-click a task in the tree → "Copy Prompt (with receipt)", and paste it into the Agent. With several nodes selected, the whole batch goes into one prompt.

3. When the Agent is done, open "Awaiting review" in the top bar and accept or reject in the drawer. Rejecting takes a short reason and puts the node back to pending.

The MCP toolset has exactly two tools, `tree_todo_start` and `tree_todo_complete_tasks`, and neither can change task state. No MCP? Right-click "Copy Prompt" for a plain-text version — you just lose the running and awaiting-review lights.

## Download

Grab the installer for your platform from [Releases](https://github.com/Jeysin/tree-todo/releases):

| Platform | File |
| --- | --- |
| macOS (Universal, Apple Silicon + Intel) | `Tree Todo_<version>_universal.dmg` |
| Windows (x64) | `Tree Todo_<version>_x64-setup.exe` |
| Ubuntu / Debian (x64) | `*.deb` |
| Fedora / RHEL (x64) | `*.rpm` |
| Linux portable (x64) | `*.AppImage` |

> The installers are not code-signed or notarized yet: on macOS, right-click → "Open" the first time, or allow it in "System Settings → Privacy & Security"; on Windows, if SmartScreen warns, click "More info → Run anyway".
>
> Ubuntu 24.04 ships without FUSE2, so the AppImage needs `libfuse2t64` installed, or run it with `--appimage-extract-and-run`; the `.deb` is the safer choice.

## Build from source

You need Node.js ≥ 22, pnpm ≥ 9 and Rust stable. On macOS install the Xcode Command Line Tools, on Windows the MSVC Build Tools and WebView2, on Linux the WebKitGTK 4.1 dev packages.

```bash
git clone https://github.com/Jeysin/tree-todo.git
cd tree-todo

pnpm install        # install frontend dependencies
pnpm tauri dev      # dev mode (frontend hot reload)
pnpm tauri build    # build an installer for the current platform
```

> Bundling needs `TAURI_SIGNING_PRIVATE_KEY` (see `docs/08-auto-update.md` §4.4); to build without bundling use `pnpm tauri build --no-bundle`. Artifacts land in `src-tauri/target/release/bundle/`.

<details>
<summary>Build dependencies on Ubuntu 22.04+</summary>

```bash
sudo apt install libwebkit2gtk-4.1-dev build-essential curl wget file \
  libxdo-dev libssl-dev libayatana-appindicator3-dev librsvg2-dev \
  patchelf rpm libfuse2
```

</details>

## Keyboard shortcuts

Use `⌘` on macOS and `Ctrl` on Windows and Linux.

| Action | Key | Action | Key |
| --- | --- | --- | --- |
| New task under root | `N` | New subtask | `Tab` |
| New sibling task | `Enter` | Edit node | `F2` / double-click |
| Complete / uncomplete | `S` | Delete node | `Delete` |
| Undo / redo | `⌘Z` / `⇧⌘Z` | Search | `⌘F` |
| Tree / Flat / Stats / Overview | `⌘1` / `⌘2` / `⌘3` / `⌘4` | Fit to view | `⇧1` |
| Collapse / expand node | `⌘.` | Move sibling up / down | `Alt+↑` / `Alt+↓` |
| Copy Prompt | `⌘⇧C` | Copy Prompt (with receipt) | `⌘⇧R` |
| Node details | `Alt+Enter` | Pan the canvas | `Space` + drag |

## Where data is stored

| Platform | Path |
| --- | --- |
| macOS | `~/Library/Application Support/com.jeysin.treetodo/` |
| Windows | `%APPDATA%\com.jeysin.treetodo\` |
| Linux | `~/.local/share/com.jeysin.treetodo/` |

`documents.json` is the document index, `docs/<id>.db` holds each document's data, and `global.db` is the aggregate behind the overview — delete it and it is rebuilt on the next launch.

## Tech stack

| Layer | Choice |
| --- | --- |
| Desktop framework | Tauri 2 |
| Frontend | React 19 + TypeScript + Vite + Tailwind CSS 4 + Zustand 5 |
| Tree rendering | Mind Elixir 5 |
| Backend | Rust + rusqlite (bundled SQLite) |
| Core logic | `src-tauri/src/propagate.rs`, a pure propagation engine unit-tested across every rule and edge case |

## Contributing

- Found a bug or have an idea? Open an [Issue](../../issues).
- Before a PR, read [`AGENTS.md`](AGENTS.md) and [`docs/02-data-model.md`](docs/02-data-model.md).
- Make sure these pass locally before submitting:

```bash
cargo test                                   # propagation engine unit tests must all pass
cargo clippy --all-targets -- -D warnings    # zero warnings
pnpm build                                   # type check + frontend build
```

## License

[MIT](LICENSE) © 2026 jeysin

<p align="center">
  <a href="./README.md">English</a> &nbsp;|&nbsp; <a href="./README.zh-CN.md">简体中文</a>
</p>
