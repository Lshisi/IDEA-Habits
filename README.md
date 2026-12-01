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

### Git Log — ⌘9

- A bottom panel like IDEA's Git tool window: branch tree (`HEAD`, Local, Remote, Tags; favorites marked), a graph + message + time table, and filters for text/hash, branch, author, date and repository.
- Select a commit to read its message and open the diff of any changed file.
- Right-click a branch: checkout, new branch from, compare with current, rebase, merge, update, push, rename, delete. Select a branch and press ⌘C to copy its full name.
- Right-click a commit: copy hash, copy message, checkout revision, reset current branch here.

<p><img src="docs/branch-menu.png" width="620" alt="Branch context menu"></p>

### Maven tool window

- Profiles, projects, Lifecycle (clean … deploy), Plugins with their goals, Repositories — including inherited plugins and nested modules.
- Run any phase or goal, execute a custom command, rerun recent commands, open the effective POM.
- Skip Tests and Offline toggles on the toolbar. Everything runs through Maven for Java's terminal, so your `mvn`, `settings.xml` and options apply.

### IDEA-style layout

- The Explorer keeps the file tree and timeline; Maven gets its own activity bar entry; the native Git views are hidden because the commit panel and log replace them.
- One shared diff tab: clicking another file replaces the previous diff instead of piling up tabs.
- The layout is applied once per workspace. `IDEA Habits: Restore default VS Code layout` puts everything back.

### Project switching

- Click the workspace name in the status bar to open recent projects — including the ones IntelliJ IDEA and WebStorm remember — in this window or a new one.

## Keyboard

| Action | macOS | Windows / Linux |
|---|---|---|
| Commit tool window | ⌘K | Ctrl+K (not bound by default) |
| Git Log | ⌘9 | Alt+9 |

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

## 中文说明

[README.zh-CN.md](README.zh-CN.md) 是完整的中文介绍；[docs/agent-prompt.md](docs/agent-prompt.md) 可以直接发给 Agent，一次性配好字体、插件、设置、快捷键和多仓库工作区。

[MIT](LICENSE)
