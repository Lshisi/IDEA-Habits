# Changelog

## Unreleased

## 1.1.9

- Commit window repository rows now collapse or expand when you double-click the repository name; the caret remains available for single-click toggling.
- Conflicts now follow IDEA's flow instead of VS Code's merge editor. **Resolve Conflicts** (the Commit and Log operation rows, the file menu and the new `Git: 解决冲突…` command) opens IDEA's Conflicts dialog: the conflicted files with per-file **您的版本** / **他们的版本** buttons, **自动解决** (the magic wand), **手动解决** and **接受并完成**.
- The merge window is IDEA's three-sided view — Yours | Merge Result | Theirs. Non-conflicting changes are applied automatically; each change has accept, append and ignore actions, Ctrl/Cmd+click resolves a conflict in one step, the magic wand resolves simple conflicts, and Revert Resolution restores a resolved change. F7 / Shift+F7 moves between changes, Ctrl/Cmd+Enter (or ⌘S / Ctrl+S) applies the result and stages the file, and Accept Left / Right replaces it with one side. Binary files keep the two accept buttons. Delete/modify conflicts remove the file when the deleted side wins, and the rebase sides swap as before.
- IDEA's **Before launch: Build** for Maven projects. A task of the new type `ideaHabits.build` (`mainClass`, optional `projectName`) asks the Java language server for the runtime classpath the debugger is about to launch with, maps every workspace output folder on it to its Maven module and runs `mvn -pl … -am compile` in each reactor — so a launch no longer starts on an emptied or stale `target/classes`, and only what the launch classpath needs is compiled. Reference the task as the `preLaunchTask` of the Java launch configuration with the same `mainClass`. The build writes debug information unless `maven.compiler.debug` is set in `maven.executable.options`; configurations started together queue their builds per folder and compile a shared module once; the summary terminal opens only when the build fails, and the status bar entry or the terminal's close button cancels the Maven process.

## 1.1.8

- Git Log commits: ⌘C / Ctrl+C copies the selected commit as `<author> <subject> <date>`, with `Today` and `Yesterday` for the last two days; ⌥⇧⌘C / Ctrl+Alt+Shift+C copies the revision number and F2 edits the message. The date column shows the author date, the date IDEA's log shows and a rebase leaves unchanged. A text selection in the row keeps the ordinary copy.
- The commit menu follows IDEA's order: Copy Revision Number, Copy Commit Summary, Copy Commit Message, Create Patch, Cherry-pick, Checkout Revision, Show Repository at Revision, Compare with Local, Reset Current Branch to Here, Revert Commit, Undo Commit, Edit Commit Message, Fixup, Squash Into, Drop Commit, Interactive Rebase from Here, Push All up to Here, New Branch, New Tag, Go to Child and Go to Parent. Shift+F10 and the ContextMenu key open it from the keyboard.
- Show Repository at Revision lists every file of the commit with folders closed and the files that differ from the working copy coloured; Compare with Local lists only the files that differ. A click opens the revision's file against the working file, which also fixes the empty right side of working-tree comparisons.
- Edit Commit Message, Drop Commit, Fixup, Squash Into and Interactive Rebase apply to the checked-out branch: the commit has to be one of its ancestors, and the confirmation names the remote branches that already have it. Git's rebase todo and commit messages are edited in a webview panel; closing it cancels the rebase. Undo Commit moves the newest commit's changes into a changelist named after it and restores its message. Push All up to Here opens the push window with `<commit>:refs/heads/<target>`, without force push, retry, upstream or tags; New Tag creates the tag at the commit.
- Status bar: a `Git` item left of the project name opens and hides the Git Log panel. `git.enableStatusBarSync` defaults to off, so VS Code's own Sync entry does not take its place.
- Recent branches are ordered by checkout time across repositories, five per repository. Repository-wide file lists start with folders collapsed.

## 1.1.7

- Git Log: ⌘/Ctrl+F goes to a hash, branch or tag (typed revisions such as `HEAD~3` work); → and ← on a commit row go to its parent and child, loading further pages when needed. A `Recent` group lists the last five checked-out branches per repository. Local branch menus gained Update, Push, Set Upstream and Unset Upstream. Commit tooltips include the message body.
- Git Log file history follows renames (`--follow`), lists a renamed file under the name it had in each commit and selects it. The file menu adds Show History, open and annotate at that revision, Apply / Revert Selected Changes, Get, Create Patch and Show All Affected Files; the commit menu adds Create Patch.
- Push window: per-repository **Push tags** and a **Force push** button on a rejected current branch (`--force-with-lease`, shown only when `git.allowForcePush` is on); tooltips include the message body.
- Commit window: click a changelist title to make it active (IDEA `SetDefaultChangeList`); **Amend** prefills the message of the commit being replaced and restores the list's own message afterwards; an empty state with **Initialize Repository** and **Clone…** when the workspace has no repository; conflict files can Accept Yours / Accept Theirs (sides swapped during a rebase), the operation row offers **Revert Resolved** (`git checkout -m`), and the `…` menu applies a patch from a file or the clipboard.
- Shortcuts: ⌘D / Ctrl+D diff, ⌥⌘Z / Ctrl+Alt+Z rollback, ⌘0 / Alt+0 open the Commit window, ⌥⌃M / Ctrl+Alt+M amend, ⌘F / Ctrl+F go to ref in the log (each only while the corresponding view is focused).
- IDEA-style tooltips in every tool window and in the diff view: hovering an icon for 0.5 s shows its name and, where it has one, its shortcut as a key chip. Tooltips follow the theme, appear faster while the pointer moves on from the previous one, and are shown for greyed-out buttons as well, which now use `aria-disabled` instead of the native `disabled` attribute. Tree rows, branch names, refs and commit rows use the same tooltip.
- IDEA "Open In": the Commit file menu, the Git Log's changed files and the shelf and stash file menus offer Reveal in Finder (Open in File Manager on Windows and Linux). A file deleted from the working tree reveals its folder.
- Right-click a changed file in the Git Log for Show Diff, Show Diff with Local, Jump to Source, Reveal and Copy Path; the shelf and stash file menus gained Show Diff, Reveal and Copy Path.

## 1.1.6

- The Commit footer drops the "commit message belongs to list" row and its dropdown, together with their event bindings, state references and styles.
- Includes the 1.1.5 progress fix: running operations no longer push the Commit file tree and the Git Log down.

## 1.1.5

- Fetch no longer pushes the panel content down: ordinary Git operations report progress in the native notification and the Git Stat status bar, and the Commit window and Git Log no longer insert a row for each running repository.
- Conflict handling, continue, skip, abort and the restore button for stashed local changes remain, with their disabled rules while an operation is busy.

## 1.1.4

- Working-file diffs now keep the left revision read-only and make the right current file editable, with document synchronization, undo/redo, IME input and Cmd/Ctrl+S. Double-click selects text; F4 and the toolbar retain source navigation. Existing hunk inclusion and restoration remain available.
- Added a Git Stat status bar item with changed-file totals, upstream counts, per-repository details and native Quick Pick actions for local Refresh Status, Fetch, Update and Push. Repository rows also provide a direct Fetch button.
- Commit and Shelf switches and the Git actions menu now use the native view title bar, removing the extra tab row inside the panel.
- Commit tree supports Shift ranges, Cmd/Ctrl multi-selection and batch context actions independently of commit inclusion. Keyboard selection, Space, Shift+F10 and path copying work on the same selection.
- Added changelist creation, renaming, deletion, default-list selection, file movement and per-list messages. Membership survives temporary stashing during Git operations.
- Fetch, Update, Push and branch actions share repository scope and operation state. Running tasks report progress in the native notification and Git Stat status bar, while Commit and Log reserve their operation rows for conflicts and recovery. Fetch reports remote results through VS Code Git authentication; project update fetches once and preserves local changes until conflicts are completed or aborted.
- Added a push review window with editable targets, outgoing commits, file diffs, per-repository results and merge/rebase retry after rejection.
- Added smart checkout, existing-local-branch choices, partial-checkout recovery, real working-tree comparisons and conflict continue/skip/abort controls.
- Log filtering queries full history before pagination, lists all authors in scope, and supports cherry-pick, revert and branching from commits. Project update no longer inherits the log repository filter.

## 1.1.3

- Side-by-side diffs show additions, modifications and deletions along the right edge. Click a marker to jump both panes to that change. Single-line changes and deletions at the end of a file stay visible.
- The Commit file tree uses smaller type and tighter rows. Scroll horizontally to read the full directory next to a file name.
- Right-click a file, repository or change group in the Commit tree to stage tracked or untracked changes or add their paths to the repository’s `.gitignore`. Git continues to track files already in the index.

## 1.1.2

- Modifier-click on Java, JavaScript or TypeScript declaration names opens Show Usages. References keep their native Go to Definition behavior. Usage rows now show the file and line before the code, with optional read/write filters.
- The Commit tab’s **…** opens a native VS Code menu for Git actions, Git output and file sorting. Submenus open beside the parent rather than covering it in a narrow sidebar.
- The Git Log branch tree scrolls horizontally to reveal long branch, folder and repository names without moving the commit table.

## 1.1.1

- Update and Push appear directly below the checkout and new-branch actions on local branches. The menu scrolls in a short Git panel.
- Pushing from the branch tree uses the selected local branch and shows the destination for each repository before sending any commits.

## 1.1.0

- The commit graph draws across rows in a single SVG, keeping diagonal and vertical lines continuous at fractional zoom.
- Local branches show incoming and outgoing commit counts with a per-repository breakdown. Update fetches the configured upstream and fast-forwards the selected local branch, including when working on another branch. Git reports divergence and protects branches open in other worktrees.
- The setup prompt configures automatic saving with a zero-millisecond delay. The Commit view keeps an edited file visible until Git reports its saved state.

- F4 in a diff opens the corresponding line in the working-tree source, including from a historical commit. The toolbar button and double-click use the same navigation.
- Historical diffs are read-only. Working-tree diffs use the editor theme and offer per-hunk commit selection and restoration for tracked text modifications.
- Single-click selects a branch and double-click filters the Git log. The log caches branch data and renders visible rows. The Commit view uses native Git status events and shows unsaved edits to tracked files.
- Show Usages (Ctrl+Alt+F7 / ⌃⌥F7): IDEA-style usages list — code with the symbol highlighted, `file:line`, grouped by file, preview in the editor, Esc restores the cursor — replacing the peek widget that IntelliJ IDEA Keybindings maps the key to. Editor context menu entry, three settings under `ideaHabits.usages`, and `ideaHabits.navigate` to make Ctrl+click stop opening peek windows.
- Commit and Shelf share a header. Git Stash and Update Project are in the `…` menu. The Commit toolbar has Refresh, Rollback, Shelve Silently, View Options, Expand All and Collapse All.
- Shelf reads IDEA changelist descriptors and writes the patch before reverting the selected changes. The list and file menus support unshelving, diffs and patch import/export.
- In the Git Log branch tree, local `master` is pinned first. Checked-out branches are marked with yellow tags and sort first within their own folder, ahead of favourites and ordinary entries.
- Git Log: favourites now carry a yellow ★ and sort first in every group; root groups (`本地` / `远程` / `标签`) lost their folder icon; folders and branches interleave alphabetically; vertical toolbar (new branch, checkout, delete, compare, rebase, favourites only, collapse/expand) acting on the selected branch; branch filter box; `Cc` match-case toggle; Author column; IDEA date format `YYYY/MM/DD HH:mm`; outlined selection; purple first graph lane.
- Layout: `removeView` only works while a view's container is the active one, and VS Code registers the Source Control Graph (`workbench.scm.history`), Outline, Logical Structure, Java Projects and ESP-IDF's 项目组件 late — so the layout now activates each container before hiding, waits for late views, keeps hiding them for 90 s after startup and whenever the commit panel is shown. `idfComponents` added to the hidden Explorer views; layout version 7 re-applies once.

- Maven tool window is now a webview view (`media/maven.js` + `media/maven.css`) like Commit and Git Log: IDEA's toolbar order with a `⟳▾` sync split button (Sync All / Reload All), Generate Sources, Download Sources/Docs, Add / Unlink, Run Build, Execute Command, Offline, Skip Tests with a pressed state and a struck-through `test` phase, Settings; node titles follow the IDE language; row menus (run, open pom.xml, effective POM, unlink via `maven.excludedFolders`); Execute Command offers the recent commands.
- Maven toolbar: the sync `▾` is a flat toolbar button beside the icon, no boxed group. The box was the one item that could shrink in a narrow sidebar, so the arrow was clipped down to a dot.
- The Maven toolbar uses IntelliJ IDEA’s light and dark SVGs. The dependency analyzer opens Maven for Java’s dependency tree, and Expand All and Collapse All act on the current Maven tree. The toolbar wraps in narrow sidebars.
- The Maven view is guarded by `ideaHabitsMavenProjects` (set after the pom.xml scan), so workspaces without Maven get no activity-bar entry, and the layout skips opening it. Maven commands stay out of the Command Palette in such workspaces.
- Commit, Explorer and editor file actions use VS Code’s native context menu and share a `Git` submenu.
- Git Log uses repository stripes, an author column, straight merge lanes, paired refs and a changed-file directory tree. Side-by-side diffs have independent line numbers, a connector gutter, word highlights and source navigation.
- Git Log: "Show History" of a file narrows the log to that file; a `File: <name>` chip lifts the filter.
- Webview UI split per tool window: `media/ui.js` is only a loader (`<view>.css`, then `common.js` and `<view>.js`); shared helpers live in `media/common.js` on `window.ideaKit`; Commit in `commit.js` / `commit.css`, Git Log in `history.js` / `history.css`. Popup menus support icons and nested submenus.
- Fixed four `git` calls in rollback / add to VCS that passed `readOnly` in the wrong position, and a duplicate `layout` declaration in the Commit controller.

## 1.0.0

- Commit tool window with `Changes` / `Unversioned Files` → repository → file changelists across every repository in the workspace, checkbox selection, Commit / Commit and Push / Amend, recent messages.
- Git Log in the bottom panel: branch tree with favorites, graph, commit details, filters, branch and commit context menus, copy branch name.
- Maven tool window: Profiles, projects, Lifecycle, Plugins, Repositories; run phases, goals and custom commands; Skip Tests and Offline toggles.
- IDEA-style workbench layout with a shared diff tab, and a project switcher that reads IntelliJ IDEA's recent projects.
- ⌘K / ⌘9 keybindings on macOS.
