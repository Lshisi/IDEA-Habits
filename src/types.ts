import * as vscode from 'vscode';

export interface NativeRepository {
  rootUri: vscode.Uri;
  state: {
    HEAD?: { name?: string; commit?: string; upstream?: { remote: string; name: string } };
    onDidChange: vscode.Event<void>;
  };
  status(): Promise<void>;
  push(remoteName?: string, branchName?: string, setUpstream?: boolean): Promise<void>;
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
  kind: 'local' | 'remote' | 'tag';
  repoId: string;
  repoName: string;
}

export interface Commit {
  key: string;
  repoId: string;
  repoName: string;
  hash: string;
  parents: string[];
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
}

export interface HistoryDetail {
  key: string;
  message: string;
  files: HistoryFile[];
}
