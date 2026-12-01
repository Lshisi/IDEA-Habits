<h1 align="center">IDEA Habits</h1>
<p align="center">Keep your IntelliJ IDEA habits in VS Code.</p>
<p align="center"><b>English</b> | <a href="README.zh-CN.md">简体中文</a></p>
<p align="center"><a href="#install">Install</a> · <a href="#features">Features</a> · <a href="#keyboard">Keyboard</a> · <a href="#remote-development">Remote</a> · <a href="docs/agent-prompt.md">Set up with an agent</a></p>

<p align="center"><img src="docs/commit.png" width="260" alt="Commit tool window"> <img src="docs/git-log.png" width="620" alt="Git Log"></p>

You know IntelliJ IDEA. Now you want (or have) to work in VS Code — for Remote SSH, for a lighter editor, for the AI agent that lives there — and you keep reaching for ⌘K to commit, ⌘9 for the Git log, the Maven tool window, the changelist tree, the branch tree with your favorites. IDEA Habits brings those tool windows to VS Code, so changing editors doesn't mean changing muscle memory.

Other extensions cover one piece: a Git graph, a keymap. IDEA Habits covers the set you use all day — Commit, Git Log, Maven, the layout, and project switching — and makes them work together across every repository in your workspace.

## Install

- **Marketplace**: [IDEA Habits](https://marketplace.visualstudio.com/items?itemName=lshisi.idea-habits), or search for "IDEA Habits" in the Extensions view.
- **From a release**: download the `.vsix` from [Releases](https://github.com/Lshisi/IDEA-Habits/releases) and run `code --install-extension idea-habits-<version>.vsix`.
- Requires VS Code 1.148+ and the built-in Git extension. Maven actions go through [Maven for Java](https://marketplace.visualstudio.com/items?itemName=vscjava.vscode-maven) (part of the Extension Pack for Java).
- Pairs well with [IntelliJ IDEA Keybindings](https://marketplace.visualstudio.com/items?itemName=k--kato.intellij-idea-keybindings) and an IntelliJ theme such as Islands Dark.

## Features

### Commit tool window — ⌘K

- `Changes` / `Unversioned Files` → repository → file, with checkboxes at every level, across all repositories in the workspace.
- One message, one click: each repository gets its own commit. Unselected files are left exactly as they are.
- Commit, Commit and Push, Amend, recent messages. Click a file to open its diff.
- Three tabs like IDEA's Commit tool window — `Commit` / `Shelve` / `Stash` — and its toolbar: Rollback, Update Project, Show Diff, Add to VCS, Shelve.
- Shelve stores the checked changes as `<repo>/.idea/shelf/<name>.patch`, the directory IDEA's Shelf reads. Unshelve (`git apply --3way`), rename, delete to "recycled", restore; expand a list to diff each file.
- Stash is `git stash`: create (with untracked files, or only the checked files), apply, pop, drop; expand a list to diff each file.

### Git Log — ⌘9

- A bottom panel like IDEA's Git tool window: a vertical toolbar (new branch, checkout, delete, compare, rebase, favourites only, collapse/expand), a searchable branch tree (`HEAD`, Local, Remote, Tags; favourites carry a ★ and sort first), a graph + message + author + time (`2026/11/28 19:26`) table, and filters for text/hash (match case), branch, user, date and repository.
- Select a commit to read its message and open the diff of any changed file.
- Right-click a branch: checkout, new branch from, compare with current, rebase, merge, update, push, rename, delete. Select a branch and press ⌘C to copy its full name.
- Right-click a commit: copy hash, copy message, checkout revision, reset current branch here.
- Command palette: `IDEA Habits: Rollback checked changes`, `IDEA Habits: Update Project…` (merge / rebase / fetch, optionally stashing local changes first).

<p><img src="docs/branch-menu.png" width="620" alt="Branch context menu"></p>

### File context menu — IDEA's Git(G)

- Right-click a file in the Commit tool window: Commit File…, Rollback…, Show Diff, Show Diff in New Tab, Jump to Source, Delete…, Add to VCS (unversioned files), Create Patch from Local Changes…, Copy as Patch to Clipboard, Shelve Changes…, Refresh, and IDEA's `Git(G)` submenu in the same order.
- Right-click a file in the Explorer or the editor → `Git (IDEA)`: Commit File…, Add, Annotate with Git Blame, Show Diff, Compare with Revision…, Compare with Branch or Tag…, Show History, Show Current Revision, Rollback…, Push…, Pull…, Fetch, Merge…, Rebase…, Branches…, New Branch…, New Tag…, Reset HEAD…, Stash Changes…, Unstash Changes…, Manage Remotes…, Clone….
- Compare with revision / branch or tag opens the picked version against the working file in the shared diff tab; Show History narrows the Git Log to that file, with a `File: <name>` filter chip in its toolbar (× lifts it).

### Maven tool window

- Toolbar in IDEA's order: `⟳▾` Sync (▾ opens Sync All / Reload All), Generate Sources, Download Sources/Docs, Add / Unlink projects, Run Build, Execute Command, Offline, Skip Tests (pressed button and a struck-through `test` phase while on), Settings.
- Profiles, projects, Lifecycle (clean … deploy), Plugins with their goals, Repositories — including inherited plugins and nested modules; node titles follow the VS Code display language.
- Click a phase or goal to run it; Execute Command accepts a new command or one of the recent ones; right-click a project: run, open pom.xml, effective POM, unlink (writes `maven.excludedFolders`; "Add Maven Projects" brings it back).
- Everything runs through Maven for Java's terminal, so your `mvn`, `settings.xml` and options apply. Workspaces without any pom.xml get no Maven entry in the activity bar.

### IDEA-style layout

- The Explorer keeps the file tree and timeline (Outline, Logical Structure, Java Projects and 项目组件 are hidden); Maven gets its own activity bar entry; the native Git views, including the Graph, are hidden because the commit panel and log replace them. VS Code and other extensions register these views late, so the layout keeps hiding them after startup instead of running once.
- One shared diff tab: clicking another file replaces the previous diff instead of piling up tabs.
- The layout is applied once per workspace. `IDEA Habits: Restore default VS Code layout` puts everything back.

### Project switching

- Click the workspace name in the status bar to open recent projects — including the ones IntelliJ IDEA and WebStorm remember — in this window or a new one.

### Show Usages — Ctrl+Alt+F7

- IDEA's usages list instead of VS Code's peek widget: one row per usage with the code (symbol highlighted), `file:line`, grouped by file with the current file first; the title reads `类 com.example.Foo · 10 个用法`.
- ↑↓ preview the usage in the editor behind the list, Enter opens it, Esc returns the cursor and scroll position exactly where they were. Typing filters by code, file name or line number.
- Toolbar buttons: project files / all locations, preview on or off, include the declaration (off by default, like IDEA), open the results in VS Code's References view.
- Takes over `Ctrl+Alt+F7` (`⌃⌥F7`), which IntelliJ IDEA Keybindings maps to the peek widget; also in the editor's context menu and the command palette. Turn off with `ideaHabits.usages.replacePeekReferences`.
- Ctrl+click cannot be intercepted by an extension, but its peek widgets are VS Code settings: run `IDEA Habits: 跳转设置` once to make Ctrl+click on a declaration do nothing (instead of opening a references peek) and jump straight to the first of several definitions. You are asked once after the first Show Usages.

## Keyboard

| Action | macOS | Windows / Linux |
|---|---|---|
| Commit tool window | ⌘K | Ctrl+K (not bound by default) |
| Git Log | ⌘9 | Alt+9 |
| Show Usages | ⌃⌥F7 | Ctrl+Alt+F7 |

IntelliJ IDEA Keybindings supplies the rest of the IDEA keymap. On Windows and Linux, Ctrl+K is a chord prefix in VS Code, so IDEA Habits leaves it alone; add IDEA's defaults yourself in `keybindings.json`:

```json
{ "key": "ctrl+k", "command": "ideaHabits.open", "when": "!terminalFocus" },
{ "key": "alt+9", "command": "ideaHabits.log", "when": "!terminalFocus" }
```

## Remote development

IDEA Habits runs on the workspace side, so with Remote SSH, WSL or dev containers it sees the repositories and Maven on the remote machine. Install it on the remote host when VS Code asks.

## Set up a whole machine with an agent

[docs/agent-prompt.md](docs/agent-prompt.md) is a ready-to-send prompt for Codex, Claude Code or any coding agent. It installs the font, extensions, settings, keybindings and a multi-repository workspace template, then verifies the result — the same setup IDEA Habits was built against.

## Notes

- A multi-repository commit is one commit per repository, not one Git transaction. If one fails, the panel tells you which repositories were committed and keeps the rest.
- Nothing is committed, pushed or pulled automatically.
- The tool window UI is currently Chinese-first.
- IDEA Habits is an independent project and is not affiliated with JetBrains. IntelliJ IDEA and JetBrains are trademarks of JetBrains s.r.o., mentioned only to describe the experience this extension recreates.

## Development

```bash
npm install
npm run compile      # or press F5 to launch an Extension Development Host
npm run package      # builds idea-habits-<version>.vsix
```

Webviews are split per tool window: `media/ui.js` is only a loader that injects `<view>.css`, `common.js` (shared helpers on `window.ideaKit`) and `<view>.js` according to `<body data-view>`; Commit lives in `commit.js` / `commit.css`, Git Log in `history.js` / `history.css`, Maven in `maven.js` / `maven.css`.

## 中文说明

[README.zh-CN.md](README.zh-CN.md) 是完整的中文介绍；[docs/agent-prompt.md](docs/agent-prompt.md) 可以直接发给 Agent，一次性配好字体、插件、设置、快捷键和多仓库工作区。

[MIT](LICENSE)
