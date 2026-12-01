# Changelog

## Unreleased

- Show Usages (Ctrl+Alt+F7 / ⌃⌥F7): IDEA-style usages list — code with the symbol highlighted, `file:line`, grouped by file, preview in the editor, Esc restores the cursor — replacing the peek widget that IntelliJ IDEA Keybindings maps the key to. Editor context menu entry, three settings under `ideaHabits.usages`, and `ideaHabits.navigate` to make Ctrl+click stop opening peek windows.
- Commit tool window: `提交` / `搁置` / `贮藏` tabs. Shelve writes IDEA-compatible patches to `<repo>/.idea/shelf` (unshelve with `git apply --3way`, rename, recycle, restore, per-file diff); Stash wraps `git stash` (create with untracked files or only checked files, apply, pop, drop, per-file diff).
- Commit toolbar: Rollback, Update Project (merge / rebase / fetch, optional stash around the pull), Show Diff, Add to VCS, Shelve. New commands `ideaHabits.rollback` and `ideaHabits.updateProject`.
- Git Log: favourites now carry a yellow ★ and sort first in every group; root groups (`本地` / `远程` / `标签`) lost their folder icon; folders and branches interleave alphabetically; vertical toolbar (new branch, checkout, delete, compare, rebase, favourites only, collapse/expand) acting on the selected branch; branch filter box; `Cc` match-case toggle; Author column; IDEA date format `YYYY/MM/DD HH:mm`; outlined selection; purple first graph lane.
- Layout: `removeView` only works while a view's container is the active one, and VS Code registers the Source Control Graph (`workbench.scm.history`), Outline, Logical Structure, Java Projects and ESP-IDF's 项目组件 late — so the layout now activates each container before hiding, waits for late views, keeps hiding them for 90 s after startup and whenever the commit panel is shown. `idfComponents` added to the hidden Explorer views; layout version 7 re-applies once.

- Maven tool window is now a webview view (`media/maven.js` + `media/maven.css`) like Commit and Git Log: IDEA's toolbar order with a `⟳▾` sync split button (Sync All / Reload All), Generate Sources, Download Sources/Docs, Add / Unlink, Run Build, Execute Command, Offline, Skip Tests with a pressed state and a struck-through `test` phase, Settings; node titles follow the IDE language; row menus (run, open pom.xml, effective POM, unlink via `maven.excludedFolders`); Execute Command offers the recent commands.
- The Maven view is guarded by `ideaHabitsMavenProjects` (set after the pom.xml scan), so workspaces without Maven get no activity-bar entry, and the layout skips opening it. Maven commands stay out of the Command Palette in such workspaces.
- File context menus. Right-click a file in the Commit tool window: Commit File…, Rollback…, Show Diff / Show Diff in New Tab, Jump to Source, Delete…, Add to VCS, Create Patch from Local Changes…, Copy as Patch to Clipboard, Shelve Changes…, Refresh, plus IDEA's `Git(G)` submenu. The same submenu is contributed as `Git (IDEA)` to the Explorer and editor context menus: Commit File…, Add, Annotate with Git Blame, Show Diff, Compare with Revision…, Compare with Branch or Tag…, Show History, Show Current Revision, Rollback…, Push…, Pull…, Fetch, Merge…, Rebase…, Branches…, New Branch…, New Tag…, Reset HEAD…, Stash Changes…, Unstash Changes…, Manage Remotes…, Clone….
- Git Log: "Show History" of a file narrows the log to that file; a `File: <name>` chip lifts the filter.
- Webview UI split per tool window: `media/ui.js` is only a loader (`<view>.css`, then `common.js` and `<view>.js`); shared helpers live in `media/common.js` on `window.ideaKit`; Commit in `commit.js` / `commit.css`, Git Log in `history.js` / `history.css`. Popup menus support icons and nested submenus.
- Fixed four `git` calls in rollback / add to VCS that passed `readOnly` in the wrong position, and a duplicate `layout` declaration in the Commit controller.

## 1.0.0

- Commit tool window with `Changes` / `Unversioned Files` → repository → file changelists across every repository in the workspace, checkbox selection, Commit / Commit and Push / Amend, recent messages.
- Git Log in the bottom panel: branch tree with favorites, graph, commit details, filters, branch and commit context menus, copy branch name.
- Maven tool window: Profiles, projects, Lifecycle, Plugins, Repositories; run phases, goals and custom commands; Skip Tests and Offline toggles.
- IDEA-style workbench layout with a shared diff tab, and a project switcher that reads IntelliJ IDEA's recent projects.
- ⌘K / ⌘9 keybindings on macOS.
