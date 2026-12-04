import * as vscode from 'vscode';

export interface ScmChange { uri: vscode.Uri; originalUri: vscode.Uri; status: number }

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
  push(remoteName?: string, branchName?: string, setUpstream?: boolean): Promise<void>;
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

export interface Commit {
  key: string;
  repoId: string;
  repoName: string;
  hash: string;
  parents: string[];
  merge: boolean;
  author: string;
  time: number;
  refs: string;
  message: string;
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
}
export interface PushPlan {
  repoId: string;
  repoName: string;
  branch: Branch;
  target: BranchPushTarget;
  remotes: string[];
  commits: Commit[];
  hasMore: boolean;
  selected: boolean;
  error?: string;
  done?: boolean;
  rejected?: boolean;
}
