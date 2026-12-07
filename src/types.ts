import * as vscode from 'vscode';

export interface ScmChange { uri: vscode.Uri; originalUri: vscode.Uri; status: number }

/* VS Code git API `ForcePushMode`: 0 is `--force`, 1 the `--force-with-lease` IDEA performs, 2 adds `--force-if-includes`. */
export type ForcePushMode = 0 | 1 | 2;
export const FORCE_WITH_LEASE: ForcePushMode = 1;

export interface NativeRepository {
  rootUri: vscode.Uri;
  state: {
    HEAD?: { name?: string; commit?: string; upstream?: { remote: string; name: string } };
    onDidChange: vscode.Event<void>;
    indexChanges: ScmChange[];
    workingTreeChanges: ScmChange[];
    mergeChanges: ScmChange[];
    untrackedChanges: ScmChange[];
    remotes: { name: string; fetchUrl?: string; pushUrl?: string }[];
  };
  status(): Promise<void>;
  fetch(options: { remote?: string; ref?: string; all?: boolean; prune?: boolean }): Promise<void>;
  push(remoteName?: string, branchName?: string, setUpstream?: boolean, force?: ForcePushMode): Promise<void>;
  apply(patch: string): Promise<void>;
  addRemote(name: string, url: string): Promise<void>;
  removeRemote(name: string): Promise<void>;
}

export interface GitApi {
  git: { path: string };
  repositories: NativeRepository[];
  onDidOpenRepository: vscode.Event<NativeRepository>;
  onDidCloseRepository: vscode.Event<NativeRepository>;
  toGitUri(uri: vscode.Uri, ref: string): vscode.Uri;
  getRepository(uri: vscode.Uri): NativeRepository | null;
}

export interface Change {
  id: string;
  repoId: string;
  path: string;
  oldPath?: string;
  index: string;
  working: string;
  status: string;
  conflict: boolean;
  untracked: boolean;
  changelistId?: string;
}

export interface RepoState {
  id: string;
  name: string;
  branch: string;
  head?: string;
  changes: Change[];
  error?: string;
}

export interface Branch {
  name: string;
  ref: string;
  current: boolean;
  commit: string;
  kind: 'local' | 'remote' | 'tag';
  upstream?: { ref: string; remote: string; ahead: number; behind: number; gone: boolean };
  repoId: string;
  repoName: string;
}

export interface BranchPushTarget {
  remote: string;
  destination: string;
  setUpstream: boolean;
}

/* IDEA's "Recent" branches: a local branch checked out in one repository, kept newest first. */
export interface RecentCheckout { repoId: string; branch: string }

export interface Commit {
  key: string;
  repoId: string;
  repoName: string;
  hash: string;
  parents: string[];
  merge: boolean;
  author: string;
  /* Author time in seconds: the date IDEA's log shows, which a rebase leaves unchanged. */
  time: number;
  refs: string;
  message: string;
  /* The lines under the subject, shown by IDEA's commit tooltip. */
  description?: string;
  /* File history: the name the followed file had in this commit. */
  followedPath?: string;
}

export interface HistoryFile {
  id: string;
  path: string;
  oldPath?: string;
  status: string;
  /* Stash entries store untracked files in a third parent commit. */
  untracked?: boolean;
}

export interface HistoryDetail {
  key: string;
  parent: string;
  message: string;
  files: HistoryFile[];
}

/* IDEA's Shelf: one patch file under <repo>/.idea/shelf, read by IDEA as well. */
export interface ShelvedChangeList {
  id: string;
  repoId: string;
  repoName: string;
  name: string;
  fileName: string;
  path: string;
  time: number;
  recycled: boolean;
  binaryFiles: boolean;
  large?: boolean;
  files: HistoryFile[];
}

export interface StashEntry {
  id: string;
  repoId: string;
  repoName: string;
  ref: string;
  hash: string;
  message: string;
  time: number;
  untracked: boolean;
}

export type UpdateMode = 'merge' | 'rebase' | 'fetch';

export interface LogFilter {
  text: string;
  author: string;
  since: number;
  matchCase: boolean;
}

export type GitOperation = 'merge' | 'rebase' | 'cherry-pick' | 'revert';
export interface PendingLocalChanges {
  stash: string;
  phase: 'saved' | 'restoring' | 'conflicts';
}
export interface RepositoryOperation {
  repoId: string;
  repoName: string;
  operation?: GitOperation;
  running?: string;
  conflicts: number;
  /* Files resolved since the operation began; "还原已解决" makes them conflicts again. */
  resolved?: number;
  pending?: PendingLocalChanges;
}
export type GitStatusAction = 'refresh' | 'fetch' | 'update' | 'push' | 'changes';
export interface GitTrackingStatus {
  branch?: Branch;
  loading?: boolean;
  error?: string;
}
export interface GitStatusMenuItem extends vscode.QuickPickItem {
  id: string;
  repoId?: string;
  action?: GitStatusAction;
}
export interface GitOperationResult {
  repoName: string;
  remote?: string;
  success: boolean;
  message: string;
}
export interface ChangeList {
  id: string;
  name: string;
  message: string;
}
export interface ChangeListState {
  lists: ChangeList[];
  defaultId: string;
  activeId: string;
  nextId: number;
  assignments: Record<string, string>;
}
export interface PushRequest {
  repo: NativeRepository;
  branch: Branch;
  through?: string;
}
export interface PushPlan {
  repoId: string;
  repoName: string;
  branch: Branch;
  through?: string;
  target: BranchPushTarget;
  remotes: string[];
  commits: Commit[];
  hasMore: boolean;
  selected: boolean;
  error?: string;
  done?: boolean;
  rejected?: boolean;
}
