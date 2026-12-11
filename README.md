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
- Requires VS Code 1.148+ and the built-in Git extension. Install [Maven for Java](https://marketplace.visualstudio.com/items?itemName=vscjava.vscode-maven) for Maven settings, project import, and dependency analysis.
- Pairs well with [IntelliJ IDEA Keybindings](https://marketplace.visualstudio.com/items?itemName=k--kato.intellij-idea-keybindings) and an IntelliJ theme such as Islands Dark.

## Features

### Commit tool window — ⌘K

- Changelist / `Unversioned Files` → repository → file, with checkboxes at every level across the workspace. Create, rename and delete lists, move files, choose the default list, and keep a separate commit message for each list.
- Click a changelist's title (or press Enter on it) to make it the active list; the message area switches to that list's message and the active title is bold.
- Shift-click or Shift+Up/Down selects a range; Cmd/Ctrl-click toggles rows and Cmd/Ctrl+A selects all. Right-clicking inside the selection keeps it intact for batch commit, rollback, shelve, stash, stage, ignore, delete and patch actions. Space toggles inclusion, Shift+F10 opens the menu, and Cmd/Ctrl+C copies selected paths.
- Highlighted rows and commit checkboxes are independent. Context menus act on highlighted files; the footer's Commit buttons act on checked changes.
- One message, one click: each repository gets its own commit. Unselected files are left exactly as they are.
- Commit, Commit and Push, Amend, recent messages. Click a file to open its diff; Cmd/Ctrl+D opens the diff of the highlighted or checked file.
- Checking **Amend** (⌥⌃M / Ctrl+Alt+M) fills the message area with the message of the commit being replaced; unchecking it or switching lists brings the list's own message back. Amend applies to the single repository whose files are checked; its tooltip names the commit.
- Without a Git repository the Commit window offers **Initialize Repository** and **Clone…**.
- Switch between `Commit` and `Shelf` using the text buttons in the native view title bar, with the current page highlighted. The panel starts directly with the action toolbar. The Commit toolbar includes Refresh, Rollback, Shelve Silently, Fetch, Update Project, Push, New Changelist and view options. Open Git Stash from the title bar's `…` menu. Hovering an icon shows an IDEA-style tooltip with its name and shortcut after 0.5 s, including on greyed-out buttons.
- The native `…` menu, toolbar and file menus share Git operations. Project actions explicitly choose their repositories, independently of the log filter. Network operations use VS Code Git's authentication.
- Shelve Silently uses highlighted files or groups, then checked files when no rows are highlighted, and saves an IDEA changelist in each repository’s `.idea/shelf`. Expand a list to diff or unshelve individual files. The context menu supports rename, recycle, restore, patch import and export. Use **Import Patch** for standalone `.patch` files.
- Stash is `git stash`: create (with untracked files, or only the checked files), apply, pop, drop; expand a list to diff each file.

### Git Log — ⌘9

- A `Git` item sits at the left of the status bar, next to the project name; click it to open or hide the log, like IDEA's Git tool window button.
- The Git log includes a searchable branch tree, commit graph and filters. Local `master` / `main` branches stay first with a filled yellow tag. Checked-out branches have an outlined yellow tag, followed by favourites and ordinary entries within each folder.
- The `Recent` group at the top of the branch tree lists the local branches checked out last in the repositories in scope, newest first and once per branch; each repository remembers its last five.
- Cmd/Ctrl+F goes to a hash, branch or tag: pick one from the list or type a hash or a revision such as `HEAD~3`. On a commit row, → goes to its parent and ← to its child, loading more pages when the target is not loaded yet.
- Scroll horizontally inside the branch tree to see long names and repository lists without widening the pane or moving the commit table.
- The log shows repository colors, author, commit graph, subject, refs and date. Merge edges follow each repository’s parents; hovering a row shows the message body, author, date and hash. The detail pane groups changed files into compact directories and supports Expand All and Collapse All. Click a file to open its diff; right-click it for Show Diff with Local, Jump to Source, Show History up to that commit, open or annotate the file at that revision, apply or revert its change, get that version, create a patch, Reveal in Finder / Open in File Manager and Copy Path.
- Click a branch to select it. Double-click or press Enter to filter the log to that branch. Use Checkout to switch the working tree.
- Local branches show incoming (`↙`) and outgoing (`↗`) counts relative to the last fetched upstream. Fetch reports changes per repository and remote. Cancel stops subsequent requests after the current request finishes. Refresh only rereads local data.
- The right-hand `Git Stat` status bar item shows the total changed-file count (`Δ`) and ahead/behind counts, with per-repository details on hover. Click to refresh local status, fetch all repositories or update the project. Select a repository for its actions, or use its inline Fetch button. The menu uses VS Code's native Quick Pick and Back button. `no upstream` means the current branch does not track an upstream branch.
- Git Stat replaces the native Git Sync button, so `git.enableStatusBarSync` defaults to off. VS Code leaves every other status bar entry to its owner and to you: hide `Source Control Checkout` and `Source Control Provider` once from the status bar's context menu.
- Update Project fetches once, then merges or rebases using remembered preferences. Local changes can be stashed, kept through unresolved conflicts, and restored after continuing or aborting. Updating a non-checked-out branch remains fast-forward only.
- Push opens a shared review window with editable remote targets, set-upstream and push-tags options, outgoing commits (body on hover), file diffs and per-repository results. Push non-current local branches too; rejected pushes of the current branch can merge or rebase and retry, or force-push with `--force-with-lease` when VS Code allows it (`git.allowForcePush`).
- Branch actions include smart checkout, handling existing local branches, real working-tree comparisons, new branch, update, push, rebase, merge, rename, set or unset upstream and delete. A partially failed multi-repository checkout offers to restore successful repositories' previous branches.
- Text, author and date filters query the full selected history before pagination. The date column is the author date, which a rebase leaves unchanged, as in IDEA.
- With a commit selected, Cmd/Ctrl+C copies `author subject Today 10:57` in IDEA's format (`author subject 2026/12/4 16:21` for older commits); Option+Shift+Cmd+C / Ctrl+Alt+Shift+C copies the full revision number. The menu calls these Copy Commit Summary and Copy Revision Number; Shift+F10 opens the commit menu.
- The commit menu follows IDEA: Checkout Revision, Show Repository at Revision, Compare with Local, Reset Current Branch to Here, Revert, Undo Commit, Edit Commit Message (F2), Fixup, Squash Into, Drop Commit, Interactively Rebase from Here, Push All up to Here, New Branch, New Tag, Create Patch, Cherry-pick, and Go to Parent / Child Commit. Show Repository at Revision lists every file of the commit in the detail pane, coloured where it differs from the working copy; Compare with Local lists only the files that differ. Click a file to diff that revision against the working file.
- The actions that rewrite history work on the checked-out branch. Fixup and Squash Into fold every tracked local change into the selected commit, Squash Into with both messages; Edit Commit Message and Drop Commit rebase; Interactively Rebase from Here opens the todo list in an editor that accepts pick, reword, squash, fixup and drop. When a merge commit follows the selected one only the interactive rebase is offered, and it keeps the merges. Undo Commit puts the changes of the newest commit back into the Commit window, in a changelist named after the commit and with its message. Push All up to Here reviews and pushes the current branch only up to the selected commit. When a remote branch already has the commit, the confirmation says the next push must be forced.
- Running Git tasks show progress in the native notification and Git Stat status bar. Commit and Log reserve their operation rows for conflicts and recovery. **Resolve Conflicts** opens IDEA's Conflicts dialog: the conflicted files with per-file Yours / Theirs buttons, Resolve Automatically, Resolve Manually and Accept and Finish. The merge window is IDEA's three-sided view — Yours | Merge Result | Theirs — with non-conflicting changes applied automatically, per-change accept / append / ignore, the magic wand, Revert Resolution, F7 navigation, and Apply (Ctrl+Enter) or Accept Left / Right. Sides swap during a rebase; undo a resolution with Revert Resolved (`git checkout -m`), then continue, skip or abort and restore saved local changes. A stash that conflicts while restoring remains available for inspection.
- The Commit window's `…` menu applies a patch from a file or the clipboard (`git apply`; nothing changes unless the whole patch fits).

<p><img src="docs/branch-menu.png" width="620" alt="Branch context menu"></p>

### File context menus and diffs

- Files in the Commit window, Explorer and editor share a `Git` submenu in the native VS Code context menu. Commit also offers Rollback, Shelve Changes, patch actions, Show Diff, Show Diff in New Tab, Jump to Source and Reveal in Finder (Open in File Manager on Windows and Linux); the shelf and stash file menus offer the same.
- Historical diffs are read-only. In a working-tree diff, use the gutter checkboxes to include individual changes to a tracked text file in the commit. The arrow restores that change from the left side. Additions, deletions and binary changes can be selected as whole files.
- In a working-file comparison, the left revision is read-only and the right current file is directly editable, with IME input, word/range selection, clipboard operations, undo/redo, indentation and search. Changes synchronize with the VS Code document. Cmd/Ctrl+S or the Save button writes the file; changes made in the source editor synchronize back.
- The side-by-side diff uses the editor’s syntax theme, independent line numbers and optional synchronized scrolling. F7 and Shift+F7 navigate between changes. Press F4 or the toolbar button to open the corresponding location in the working-tree source, including from a historical diff. Double-click selects text.
- Compare with revision / branch or tag opens the picked version against the working file in the shared diff tab; Show History narrows the Git Log to that file, with a `File: <name>` filter chip in its toolbar (× lifts it).
- File history follows renames: commits before a rename are listed under the name the file had then. **Show All Affected Files** in the file menu expands the whole commit.
- See [Git behavior references](docs/git-behavior.md) for the IDEA source and GitToolBox status-bar references.

### Maven tool window

- The toolbar uses IDEA’s light and dark icons in their original order. `⟳` syncs projects and `▾` offers Sync All / Reload All. Generate Sources, Download Sources/Docs, Add / Unlink, Run Build, Execute Command, Offline and Skip Tests follow. With Skip Tests on, the button stays pressed and the `test` phase is struck through. On the right, the magnifier opens the project's dependency tree, the paired chevrons expand or collapse the whole tree, and the gear opens Maven settings.
- Profiles, projects, Lifecycle (clean … deploy), Plugins with their goals, Repositories — including inherited plugins and nested modules; node titles follow the VS Code display language.
- Click to select a phase or goal and double-click to run it. Shift-click selects a range. Run the selected goals with Enter, the Run button, or the context menu. Goals selected for the same POM run in one Maven invocation in tree order.
- Builds run as VS Code tasks using your Maven executable or wrapper, settings file, and options. Each workspace folder accepts one build at a time. Execute Command accepts custom and recent commands. Workspaces without any pom.xml get no Maven entry in the activity bar.

### Build before launch — IDEA's Before launch: Build

- IDEA compiles the modules a run configuration uses before every run; the `ideaHabits.build` task brings that step to VS Code. Reloading the Maven projects in the language server empties `target/classes`, and with VS Code's own automatic build switched off nothing refills it, so the launch fails with `NoClassDefFoundError`. The build before launch fills the gap (it needs the Extension Pack for Java: Language Support for Java and Debugger for Java).
- Add one task per main class to `tasks.json` or the `tasks` of the `.code-workspace` file, with the `mainClass` and `projectName` of its launch configuration, and point the configuration's `preLaunchTask` at the task's `label`. VS Code tells these tasks apart by `mainClass` and `projectName` and keeps only one of two that differ in `label` alone, so launch configurations that share a main class share one task:

```json
{ "label": "Build OrderApplication", "type": "ideaHabits.build", "mainClass": "com.example.shop.OrderApplication", "projectName": "shop-service" }
```

- The scope follows the real launch classpath: the task asks the Java language server for the same classpath the debugger launches with and runs `mvn -pl :module,… -am compile` in the Maven root of every workspace output folder on it. Projects loaded from a jar in the local repository are not built; a test output folder switches the step to `test-compile`.
- Like IDEA's compiler the build writes debug information (`-Dmaven.compiler.debug=true`); an explicit `maven.compiler.debug` in `maven.executable.options` wins. The Maven executable, settings file, Skip Tests, Offline and profiles are shared with the Maven tool window.
- A passing build only shows progress in the status bar. A failing one exits non-zero, VS Code aborts the launch and opens the step's terminal. Configurations of a compound launch queue their builds per folder and compile a shared module once. The × on the status bar entry or closing the task terminal cancels it and stops Maven.
- A main class in test sources needs the tests compiled; with `-Dmaven.test.skip=true` the task asks to turn Skip Tests off first.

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
| Diff from the Commit window / Git Log | ⌘D | Ctrl+D |
| Rollback (highlighted or checked files in Commit) | ⌥⌘Z | Ctrl+Alt+Z |
| Amend commit | ⌥⌃M | Ctrl+Alt+M |
| Go to hash / branch / tag in the Git Log | ⌘F | Ctrl+F |
| Copy the selected commit's summary in the Git Log | ⌘C | Ctrl+C |
| Copy the selected commit's revision number in the Git Log | ⌥⇧⌘C | Ctrl+Alt+Shift+C |
| Edit commit message in the Git Log | F2 | F2 |
| Update Project | ⌘T | Ctrl+T |
| Push | ⌘⇧K | Ctrl+Shift+K |
| Go to source from a diff | F4 (fn+F4 on media keys) | F4 |
| Next / previous change in the merge window | F7 / ⇧F7 | F7 / Shift+F7 |
| Apply the merge result | ⌘↵ | Ctrl+Enter |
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

Webviews are split per tool window: `media/ui.js` is only a loader that injects `<view>.css`, `tooltip.js` (IDEA-style tooltips on `window.ideaTip`, also loaded by the diff view), `common.js` (shared helpers on `window.ideaKit`) and `<view>.js` according to `<body data-view>`; Commit lives in `commit.js` / `commit.css`, Git Log in `history.js` / `history.css`, Maven in `maven.js` / `maven.css`.

## 中文说明

[README.zh-CN.md](README.zh-CN.md) 是完整的中文介绍；[docs/agent-prompt.md](docs/agent-prompt.md) 可以直接发给 Agent，一次性配好字体、插件、设置、快捷键和多仓库工作区。

[MIT](LICENSE)
