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

`git log --follow` needs the revision before `--end-of-options` (`git log --follow HEAD --end-of-options -- path`); a revision after `--end-of-options` stops at the rename silently. The history of a renamed file is therefore walked from the name the file has now, and a row shows the file under the name it had in that commit (`--name-status --find-renames`). "Show History" at an older revision follows from the name at that revision, so it does not reach commits made after a later rename.

`--force-with-lease` is the only force push (`ForcePushMode.ForceWithLease` of VS Code's Git API): the remote is overwritten only if it still points where the last fetch left it. The button appears only when `git.allowForcePush` is on. "Push tags" pushes `refs/tags/*:refs/tags/*`, IDEA's "all tags" option of the push dialog. Pushes go through the Git API of VS Code, which supplies the credentials.

IDEA's "Resolve" / accept side is `git checkout --ours|--theirs` followed by `git add`; during a rebase the sides are swapped, because "ours" is then the branch rebased onto. "Revert resolved" is `git checkout -m -- <path>`, which recreates the conflict markers after `git add`.

Patches are applied with `git apply` (VS Code's `Repository.apply` and the same command for a single file's change): it is atomic, nothing changes when the patch does not fit, and the three-way merge of `git apply --3way` is not attempted.
