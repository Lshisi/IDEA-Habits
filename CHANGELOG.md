# Changelog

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
