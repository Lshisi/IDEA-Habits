<h1 align="center">IDEA Habits</h1>
<p align="center">把 IntelliJ IDEA 的使用习惯带进 VS Code。</p>
<p align="center"><a href="#安装">安装</a> · <a href="#功能">功能</a> · <a href="#快捷键">快捷键</a> · <a href="#远程开发">远程开发</a> · <a href="docs/agent-prompt.md">用 Agent 一键配置</a></p>

<p align="center"><img src="docs/commit.png" width="260" alt="提交工具窗"> <img src="docs/git-log.png" width="620" alt="Git 日志"></p>

你用惯了 IntelliJ IDEA，现在想（或者不得不）在 VS Code 里干活——为了 Remote SSH、为了更轻的编辑器、为了住在里面的 AI Agent——于是手总是不自觉地去按 ⌘K 提交、⌘9 看 Git 日志、找 Maven 工具窗、变更列表、带收藏的分支树。IDEA Habits 把这些工具窗搬进 VS Code，换编辑器不用换肌肉记忆。

其他扩展各管一块：一个 Git 图、一套快捷键。IDEA Habits 覆盖你整天在用的那一组——提交、Git 日志、Maven、布局、项目切换——并让它们在工作区里的每个仓库上协同工作。

## 安装

- **插件市场**：[IDEA Habits](https://marketplace.visualstudio.com/items?itemName=lshisi.idea-habits)，或在扩展视图搜索 "IDEA Habits"。
- **从 Release 安装**：在 [Releases](https://github.com/Lshisi/IDEA-Habits/releases) 下载 `.vsix`，执行 `code --install-extension idea-habits-<版本>.vsix`。
- 需要 VS Code 1.148+ 和内置 Git 扩展。Maven 操作通过 [Maven for Java](https://marketplace.visualstudio.com/items?itemName=vscjava.vscode-maven) 执行（Java 扩展包里自带）。
- 建议搭配 [IntelliJ IDEA Keybindings](https://marketplace.visualstudio.com/items?itemName=k--kato.intellij-idea-keybindings) 和 IntelliJ 主题（例如 Islands Dark）。

## 功能

### 提交工具窗 — ⌘K

- `更改` / `未版本控制的文件` → 仓库 → 文件，每一级都有复选框，覆盖工作区里的所有仓库。
- 一条说明、一次点击：每个仓库各自生成提交，没勾选的文件原样保留。
- 提交、提交并推送、修改上一次提交、最近的说明。点文件打开差异。

### Git 日志 — ⌘9

- 像 IDEA 的 Git 工具窗一样的底部面板：分支树（`HEAD`、本地、远程、标签，收藏有标记）、图 + 提交说明 + 时间的表格，以及文本/哈希、分支、作者、日期、仓库筛选。
- 选中提交查看说明，打开任意改动文件的差异。
- 右键分支：检出、从…新建分支、与工作区比较、变基、合并、更新、推送、重命名、删除。选中分支按 ⌘C 复制完整名称。
- 右键提交：复制版本号、复制说明、检出修订、重置当前分支到这里。

<p><img src="docs/branch-menu.png" width="620" alt="分支右键菜单"></p>

### Maven 工具窗

- Profiles、项目、Lifecycle（clean … deploy）、Plugins 及其 goals、Repositories——包括父 POM 继承的插件和嵌套模块。
- 运行任意阶段或 goal、执行自定义命令、重跑最近的命令、打开有效 POM。
- 工具栏可切换"跳过测试"和"离线"。所有执行都经由 Maven for Java 的终端，沿用你的 `mvn`、`settings.xml` 和选项。

### IDEA 式布局

- 资源管理器只保留文件树和时间线；Maven 有独立的活动栏入口；原生 Git 视图隐藏，由提交面板和日志代替。
- 共用一个差异标签：点另一个文件时替换上一份差异，不会堆出一排标签。
- 布局在每个工作区只应用一次。`IDEA Habits: 恢复 VS Code 默认视图位置` 可以全部还原。

### 项目切换

- 点击状态栏的工作区名称打开最近项目——包括 IntelliJ IDEA / WebStorm 记住的那些——可选择在当前窗口或新窗口打开。

## 快捷键

| 操作 | macOS | Windows / Linux |
|---|---|---|
| 提交工具窗 | ⌘K | Ctrl+K（默认不绑定） |
| Git 日志 | ⌘9 | Alt+9 |

其余 IDEA 快捷键由 IntelliJ IDEA Keybindings 提供。Windows / Linux 上 Ctrl+K 是 VS Code 的组合键前缀，所以 IDEA Habits 不碰它；想用 IDEA 的默认值，自己在 `keybindings.json` 里加：

```json
{ "key": "ctrl+k", "command": "ideaHabits.open", "when": "!terminalFocus" },
{ "key": "alt+9", "command": "ideaHabits.log", "when": "!terminalFocus" }
```

## 远程开发

IDEA Habits 运行在工作区一侧，所以在 Remote SSH、WSL 或开发容器里，它看到的是远端机器上的仓库和 Maven。VS Code 提示时把扩展装到远端主机即可。

## 用 Agent 配好整台机器

[docs/agent-prompt.md](docs/agent-prompt.md) 是一份可以直接发给 Codex、Claude Code 或任何编码 Agent 的提示词：安装字体、扩展、settings.json、快捷键和多仓库工作区模板，最后做验证——就是 IDEA Habits 开发时所用的那套配置。

## 说明

- 多仓库提交是"每个仓库各一次提交"，不是一个 Git 事务。某个仓库失败时，面板会告诉你哪些已经提交，其余保留。
- 不会自动提交、推送或拉取。
- 工具窗界面目前以中文为主。
- IDEA Habits 是独立项目，与 JetBrains 无关。IntelliJ IDEA 和 JetBrains 是 JetBrains s.r.o. 的商标，此处仅用于描述本扩展所复刻的体验。

## 开发

```bash
npm install
npm run compile      # 或按 F5 启动扩展开发宿主
npm run package      # 生成 idea-habits-<版本>.vsix
```

[MIT](LICENSE)
