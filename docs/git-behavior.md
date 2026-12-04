# Git behavior references

## IDEA diff editor

The comparison uses IntelliJ Community tag `idea/253.29346.240`, the same IDEA source version recorded for the Git icons.

- [`TwosideTextDiffViewer.createEditorHolders`](https://github.com/JetBrains/intellij-community/blob/idea/253.29346.240/platform/diff-impl/src/com/intellij/diff/tools/util/side/TwosideTextDiffViewer.java#L101): creates text editor holders and applies forced read-only flags per side.
- [`SimpleDiffViewer.isDiffForLocalChanges`](https://github.com/JetBrains/intellij-community/blob/idea/253.29346.240/platform/diff-impl/src/com/intellij/diff/tools/simple/SimpleDiffViewer.java#L389): recognizes the local-change case with an uneditable left editor and an editable right editor.
- [`DiffUtil.isEditable`](https://github.com/JetBrains/intellij-community/blob/idea/253.29346.240/platform/diff-impl/src/com/intellij/diff/util/DiffUtil.java#L1475): checks viewer mode and document writability. This is document behavior, rather than a text-rendering option.

IDEA Habits keeps the left revision read-only. A writable working file on the right uses a CodeMirror editor connected to the actual VS Code text document. This applies to commit diffs and comparisons of a branch or revision with the working file. Historical and shelf revisions remain read-only. Double-click selects a word; F4 and the toolbar navigate to source.

Editor changes use VS Code workspace edits. CodeMirror's collaboration support rebases pending input over edits made in the source editor, including formatting during save. Saving goes through the VS Code document API, preserving the document's encoding and line endings. Switching files waits for pending input to reach the document. Editing does not silently save a file.

The existing syntax theme, diff ribbons, overview markers, synchronized scrolling, hunk inclusion and confirmed hunk restoration remain in the comparison. Hunk controls wait for the displayed comparison to match the document after an edit.

