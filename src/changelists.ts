import * as vscode from 'vscode';
import { Change, ChangeList, ChangeListState } from './types';

export class ChangeLists {
  readonly state: ChangeListState;

  constructor(private readonly storage: vscode.Memento) {
    this.state = storage.get<ChangeListState>('changeLists', {
      lists: [{ id: 'default', name: '更改', message: storage.get<string>('draft', '') }],
      defaultId: 'default', activeId: 'default', nextId: 1, assignments: {}
    });
  }

  get active(): ChangeList { return this.get(this.state.activeId); }
  get(id: string): ChangeList {
    const list = this.state.lists.find(item => item.id === id);
    if (!list) throw new Error('变更列表已不存在。');
    return list;
  }
  save(): Thenable<void> { return this.storage.update('changeLists', this.state); }
  listOf(change: Change): string { return this.state.assignments[change.id] ?? this.state.defaultId; }

  async message(value: string): Promise<void> { this.active.message = value; await this.save(); }
  async activate(id: string): Promise<void> { this.get(id); this.state.activeId = id; await this.save(); }

  async create(name: string): Promise<ChangeList> {
    this.checkName(name);
    const list = { id: String(this.state.nextId++), name: name.trim(), message: '' };
    this.state.lists.push(list);
    await this.save();
    return list;
  }

  checkName(value: string, except?: string): void {
    if (!value.trim()) throw new Error('请输入变更列表名称。');
    if (this.state.lists.some(item => item.id !== except && item.name === value.trim())) throw new Error('已有同名变更列表。');
  }

  async rename(id: string, name: string): Promise<void> {
    this.checkName(name, id); this.get(id).name = name.trim(); await this.save();
  }

  async setDefault(id: string, changes: Change[]): Promise<void> {
    this.get(id);
    for (const file of changes) if (!file.untracked) this.state.assignments[file.id] = this.listOf(file);
    this.state.defaultId = id;
    await this.save();
  }

  async remove(id: string): Promise<void> {
    this.get(id);
    if (id === this.state.defaultId) throw new Error('请先把另一个变更列表设为默认，再删除此列表。');
    for (const [file, list] of Object.entries(this.state.assignments)) if (list === id) this.state.assignments[file] = this.state.defaultId;
    this.state.lists = this.state.lists.filter(item => item.id !== id);
    if (this.state.activeId === id) this.state.activeId = this.state.defaultId;
    await this.save();
  }

  async move(files: Change[], id: string): Promise<void> {
    this.get(id);
    for (const file of files) this.state.assignments[file.id] = id;
    await this.save();
  }

  sync(repoId: string, changes: Change[], prune = true): void {
    const valid = new Set(changes.map(file => file.id));
    let changed = false;
    for (const file of changes) {
      if (file.oldPath) {
        const oldId = JSON.stringify([repoId, file.oldPath]);
        if (this.state.assignments[oldId] && !this.state.assignments[file.id]) {
          this.state.assignments[file.id] = this.state.assignments[oldId]; changed = true;
        }
      }
      if (!file.untracked && !this.state.assignments[file.id]) { this.state.assignments[file.id] = this.state.defaultId; changed = true; }
    }
    for (const file of prune ? Object.keys(this.state.assignments) : []) {
      if (JSON.parse(file)[0] === repoId && !valid.has(file)) { delete this.state.assignments[file]; changed = true; }
    }
    if (changed) void this.save();
  }
}
