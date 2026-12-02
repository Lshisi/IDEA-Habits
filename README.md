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
- The `Commit` and `Shelf` tabs share a header. The Commit toolbar has Refresh, Rollback, Shelve Silently, View Options, Expand All and Collapse All. Open Git Stash from the `…` menu.
- Click `…` for VS Code’s native Git menu. Submenus such as **Commit** and **Branch** open beside their parent, beyond the sidebar when needed. Git actions use the built-in repository picker and confirmations. **View and Sort** orders the Commit tree by name, path or status.
- Shelve Silently saves the checked changes to an IDEA changelist in each selected repository’s `.idea/shelf` and opens Shelf. With no checkboxes set, the highlighted file or group is used. Expand a list to diff or unshelve individual files. The context menu supports rename, recycle, restore, patch import and export. Use **Import Patch** for standalone `.patch` files.
- Stash is `git stash`: create (with untracked files, or only the checked files), apply, pop, drop; expand a list to diff each file.

### Git Log — ⌘9

- The Git log includes a searchable branch tree, commit graph and filters. In Local, `master` stays first with a filled yellow tag. Branches checked out in any repository have an outlined yellow tag and come first within their folder, followed by favourites and the remaining entries.
- Scroll horizontally inside the branch tree to see long names and repository lists without widening the pane or moving the commit table.
- The log shows repository colors, author, commit graph, subject, refs and date. Merge edges follow each repository’s parents. The detail pane groups changed files into compact directories and supports Expand All and Collapse All. Click a file to open its diff.
- Click a branch to select it. Double-click or press Enter to filter the log to that branch. Use Checkout to switch the working tree.
- Local branches show incoming (`↙`) and outgoing (`↗`) commits relative to their last fetched upstream. Counts add up across the repositories in view. Hover for the per-repository breakdown. **Update** fetches the upstream and fast-forwards the selected local branch. A divergent branch needs a merge or rebase.
- Right-click a local branch and choose **Push** to send that branch’s commits while you work on another branch. The confirmation lists the local and remote branch for each repository. The menu also offers checkout, new branch, compare, rebase, merge, rename and delete. Select a branch and press ⌘C to copy its full name.
- Right-click a commit: copy hash, copy message, checkout revision, reset current branch here.
- Command palette: `IDEA Habits: Rollback checked changes`, `IDEA Habits: Update Project…` (merge / rebase / fetch, optionally stashing local changes first).

<p><img src="docs/branch-menu.png" width="620" alt="Branch context menu"></p>

### File context menus and diffs

- Files in the Commit window, Explorer and editor share a `Git` submenu in the native VS Code context menu. Commit also offers Rollback, Shelve Changes, patch actions, Show Diff, Show Diff in New Tab and Jump to Source.
- Historical diffs are read-only. In a working-tree diff, use the gutter checkboxes to include individual changes to a tracked text file in the commit. The arrow restores that change from the left side. Additions, deletions and binary changes can be selected as whole files.
- The side-by-side diff uses the editor’s syntax theme, independent line numbers and optional synchronized scrolling. F7 and Shift+F7 navigate between changes. Press F4 or double-click a line on either side to open the corresponding location in the working-tree source, including from a historical diff.
- Compare with revision / branch or tag opens the picked version against the working file in the shared diff tab; Show History narrows the Git Log to that file, with a `File: <name>` filter chip in its toolbar (× lifts it).

### Maven tool window

- The toolbar uses IDEA’s light and dark icons in their original order. `⟳` syncs projects and `▾` offers Sync All / Reload All. Generate Sources, Download Sources/Docs, Add / Unlink, Run Build, Execute Command, Offline and Skip Tests follow. With Skip Tests on, the button stays pressed and the `test` phase is struck through. On the right, the magnifier opens the project's dependency tree, the paired chevrons expand or collapse the whole tree, and the gear opens Maven settings.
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

- In Java, JavaScript and TypeScript (including JSX/TSX), Ctrl+click a declaration to list usages; click a reference with the same modifier to navigate to its definition. On macOS the default modifier is ⌘; if `editor.multiCursorModifier` is `ctrlCmd`, use Alt/Option instead. Declaration links rely on the language server identifying declarations.
- The list shows file, line and source on each row, current file first, with a symbol title and usage count. It uses VS Code’s native Quick Pick rather than an inline Peek editor; VS Code controls the popup position.
- ↑↓ preview the usage in the editor behind the list, Enter opens it, Esc returns the cursor and scroll position exactly where they were. Typing filters by code, file name or line number.
- Toolbar buttons: project files / all locations, editor preview, include declarations (off by default), read/write filters and the References view. Occurrences not classified by the language provider stay visible.
- Takes over `Ctrl+Alt+F7` (`⌃⌥F7`), which IntelliJ IDEA Keybindings maps to the peek widget; also in the editor's context menu and the command palette. Turn off with `ideaHabits.usages.replacePeekReferences`.
- `IDEA Habits: 跳转设置` switches the current supported language between declaration links and VS Code's native references Peek. Explicit editor or workspace link/Peek settings take precedence over the extension's defaults.

## Keyboard

| Action | macOS | Windows / Linux |
|---|---|---|
| Commit tool window | ⌘K | Ctrl+K (not bound by default) |
| Git Log | ⌘9 | Alt+9 |
| Go to source from a diff | F4 (fn+F4 on media keys) | F4 |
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
npm run package      # writes the VSIX and CHANGELOG.md to releases/v<version>/
```

Before packaging a new version, write its GitHub Release notes in `docs/releases/v<version>.md`. The packager uses the version from `package.json` and copies those notes next to the VSIX. The root `CHANGELOG.md` remains the full Marketplace history; `dist/` holds only the extension runtime.

Webviews are split per tool window: `media/ui.js` is only a loader that injects `<view>.css`, `common.js` (shared helpers on `window.ideaKit`) and `<view>.js` according to `<body data-view>`; Commit lives in `commit.js` / `commit.css`, Git Log in `history.js` / `history.css`, Maven in `maven.js` / `maven.css`.

## 中文说明

[README.zh-CN.md](README.zh-CN.md) 是完整的中文介绍；[docs/agent-prompt.md](docs/agent-prompt.md) 可以直接发给 Agent，一次性配好字体、插件、设置、快捷键和多仓库工作区。

[MIT](LICENSE)
