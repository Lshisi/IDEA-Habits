# Git behavior references

## IDEA diff editor

The comparison uses IntelliJ Community tag `idea/253.29346.240`, the same IDEA source version recorded for the Git icons.

- [`TwosideTextDiffViewer.createEditorHolders`](https://github.com/JetBrains/intellij-community/blob/idea/253.29346.240/platform/diff-impl/src/com/intellij/diff/tools/util/side/TwosideTextDiffViewer.java#L101): creates text editor holders and applies forced read-only flags per side.
- [`SimpleDiffViewer.isDiffForLocalChanges`](https://github.com/JetBrains/intellij-community/blob/idea/253.29346.240/platform/diff-impl/src/com/intellij/diff/tools/simple/SimpleDiffViewer.java#L389): recognizes the local-change case with an uneditable left editor and an editable right editor.
- [`DiffUtil.isEditable`](https://github.com/JetBrains/intellij-community/blob/idea/253.29346.240/platform/diff-impl/src/com/intellij/diff/util/DiffUtil.java#L1475): checks viewer mode and document writability. This is document behavior, rather than a text-rendering option.

IDEA Habits keeps the left revision read-only. A writable working file on the right uses a CodeMirror editor connected to the actual VS Code text document. This applies to commit diffs and comparisons of a branch or revision with the working file. Historical and shelf revisions remain read-only. Double-click selects a word; F4 and the toolbar navigate to source.

Editor changes use VS Code workspace edits. CodeMirror's collaboration support rebases pending input over edits made in the source editor, including formatting during save. Saving goes through the VS Code document API, preserving the document's encoding and line endings. Switching files waits for pending input to reach the document. Editing does not silently save a file.

The existing syntax theme, diff ribbons, overview markers, synchronized scrolling, hunk inclusion and confirmed hunk restoration remain in the comparison. Hunk controls wait for the displayed comparison to match the document after an edit.

## Git Stat

The `Git Stat`, `Δ/no remote` status-bar widget shown in the reference is from [GitToolBox](https://plugins.jetbrains.com/plugin/7499-gittoolbox). Its marketplace description documents changed-file counts, upstream ahead/behind counts, status-bar details and repository actions. The project's public issue tracker also identifies the [Git Stat widget](https://github.com/zielu/GitToolBox/issues/283) and the [no remote branch state](https://github.com/zielu/GitToolBox/issues/206). These are public behavior references; this implementation does not use private GitToolBox source.

IDEA Habits displays the workspace's total changed-file count as `Δ`, with details for each repository. Counts include untracked files and unsaved working-document changes. Upstream counts are calculated from local references, so they describe the result of the last fetch. Missing upstreams, removed upstream refs, detached HEADs, unborn branches and status-read failures are shown explicitly.

VS Code's own Git status bar entries come from two places (VS Code 1.149). The built-in Git extension publishes a `Checkout` and a `Sync` command per repository through `sourceControl.statusBarCommands`; the workbench renders the active repository's commands as `status.scm.0` and `status.scm.1`, and with several repositories adds `Source Control Provider` (`status.scm.provider`) for `scm.setActiveProvider`. Only Sync has a setting: IDEA Habits contributes `git.enableStatusBarSync: false` as a default, so a user setting still wins. Checkout and the provider entry have no setting, and an extension cannot hide a status bar entry that belongs to someone else. Hide them once from the status bar context menu; VS Code remembers that in `workbench.statusbar.hidden`.

IDEA keeps the Git tool window button in the tool window bar, where it stays visible with the tool window hidden. A VS Code panel tab disappears with the panel, so the `Git` status bar item takes that place: it sits where the native provider entry was, left of the project name, and runs `ideaHabits.log`. `StatusBarItem` takes no image, only codicons, so it shows `$(git-branch)` rather than IDEA's `vcs.svg`.

| Action | Behavior |
| --- | --- |
| Refresh Status | Refresh local file status and recalculate upstream counts from existing refs. |
| Fetch | Fetch the selected repositories' remotes through the built-in VS Code Git API, then refresh status and logs. |
| Update | Choose merge or rebase and the handling of local changes, then fetch and update the selected current branches. |
| Push | Review the selected repository's outgoing commits and target before pushing. |

VS Code status-bar items expose a command. The command opens a native Quick Pick, with a repository page and Back button for repository actions. Each repository row also has a direct Fetch button. It does not create an IDEA-style floating nested popup outside the VS Code extension API.

## Open In and tooltips

IDEA names the platform's file manager in its `action.RevealIn` (`ActionsBundle.properties` of IDEA 2025.3.1, zh-CN): `在“访达”中显示` on macOS and `在 {0} 中显示` elsewhere. IDEA Habits contributes one command per platform (`isMac`) for the same wording. The working file is revealed; a change that deleted it reveals its folder, since Finder has nothing to select.

IDEA waits `ide.tooltip.initialDelay` (1200 ms) before a tooltip and `ide.tooltip.reshowDelay` (500 ms) for the next one (`misc/registry.properties`). The `title` tooltip of a webview belongs to the browser: it is neither themed nor placed by the page. IDEA Habits draws its own after 0.5 s, the delay of VS Code's hovers, with the action name and its shortcut as a key chip, on greyed-out buttons as well.

## Log, file history and patches

IDEA's `Vcs.Log.GoToParent` is **→** and `Vcs.Log.GoToChild` is **←** (`VcsActions.xml`, IDEA 2025.3.1): the parent is the earlier row, so the arrow points the way the selection moves in the table. `Vcs.Log.GoToHash` is ⌘F. IDEA has the whole log in memory; the VS Code log pages, so a parent outside the loaded pages requests the next page until it is in view. IDEA's recent branches (`VcsLogBranchesPanel`, `MAX_RECENT_CHECKOUT_BRANCHES`) hold five per repository.

The date column is the author date (`%at`), the date IDEA's log shows and the one a rebase leaves unchanged. With focus on a branch, **⌘C** copies its full name. With focus in the commit log, **⌘C** copies the selected commit as `<author> <subject> <date>`, using `Today` and `Yesterday` for recent dates, and **⌥⇧⌘C** copies its revision number. Text selected inside the commit table uses the browser's normal copy. The branch tree and commit table keep independent selections, and both `keydown` and `copy` use keyboard focus to choose the source.

*Show Repository at Revision* lists every file of the commit (`git ls-tree -r`) in the detail pane, folders closed, coloured where the file differs from the working copy; *Compare with Local* lists only the files that differ (`git diff --name-status <commit>`). A click opens the revision's file against the working file, the comparison the branch menu's working-tree view makes too.

The commit actions that rewrite history apply to the checked-out branch: the selected commit has to be one of its ancestors, and the confirmation names the remote branches that already have it. *Edit Commit Message* of the newest commit is `git commit --amend --only -m`, which leaves the index as it was. Anything older is a `git rebase -i` whose todo list has the commit's `pick` turned into `reword` or `drop`. *Fixup* and *Squash Into* stage every tracked change, commit it with `--fixup=<commit>` (`--fixup=amend:<commit>` carrying both messages for a squash) and run `git rebase -i --autosquash`; untracked files are stashed around the rebase and brought back. *Undo Commit* is `git reset --soft` of the newest commit, whose changes return in a changelist named after the commit. Without `--rebase-merges` an interactive rebase leaves merge commits out of the new history, so the automatic actions refuse a range that has one and *Interactively Rebase from Here* runs with `--rebase-merges`; its editor accepts the commands that run through on their own (`pick`, `reword`, `squash`, `fixup`, `drop`). `--no-autosquash` and `--no-update-refs` keep `rebase.autoSquash` and `rebase.updateRefs` from reordering the todo list or moving other branches. Local changes are stashed around every rebase, so one that stops on conflicts continues from the Commit window.

Git's editors during a rebase are `media/gitEditorClient.cjs`, started with `ELECTRON_RUN_AS_NODE=1` like VS Code's own `askpass`. The client hands Git's file to the extension host over a socket in a private temporary directory and writes the edited text back; the todo list and commit messages are edited in a webview panel, and closing the panel makes Git stop. *Push All up to Here* opens the push window with `<commit>:refs/heads/<target>` as the refspec: no force push, retry, upstream or tags.

`git log --follow` needs the revision before `--end-of-options` (`git log --follow HEAD --end-of-options -- path`); a revision after `--end-of-options` stops at the rename silently. The history of a renamed file is therefore walked from the name the file has now, and a row shows the file under the name it had in that commit (`--name-status --find-renames`). "Show History" at an older revision follows from the name at that revision, so it does not reach commits made after a later rename.

`--force-with-lease` is the only force push (`ForcePushMode.ForceWithLease` of VS Code's Git API): the remote is overwritten only if it still points where the last fetch left it. The button appears only when `git.allowForcePush` is on. "Push tags" pushes `refs/tags/*:refs/tags/*`, IDEA's "all tags" option of the push dialog. Pushes go through the Git API of VS Code, which supplies the credentials.

IDEA's "Resolve" / accept side is `git checkout --ours|--theirs` followed by `git add`; during a rebase the sides are swapped, because "ours" is then the branch rebased onto. "Revert resolved" is `git checkout -m -- <path>`, which recreates the conflict markers after `git add`.

Patches are applied with `git apply` (VS Code's `Repository.apply` and the same command for a single file's change): it is atomic, nothing changes when the patch does not fit, and the three-way merge of `git apply --3way` is not attempted.
