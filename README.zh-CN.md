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
- 和 IDEA 一样的 `提交` / `搁置` / `贮藏` 三个标签页；工具栏依次是回滚、更新项目、显示差异、添加到版本控制、搁置。
- 搁置：把勾选的改动存成 `.idea/shelf/<名称>.patch`（IDEA 的 Shelf 读的是同一个目录），支持取消搁置（`git apply --3way`）、重命名、删除进"已删除"、恢复；展开列表可以逐文件看差异。
- 贮藏：`git stash`——创建（可含未跟踪文件，或只贮藏勾选的文件）、应用、应用并删除、丢弃，展开列表可以逐文件看差异。

### Git 日志 — ⌘9

- 像 IDEA 的 Git 工具窗一样的底部面板：左侧竖向工具栏（新建分支、检出、删除、比较、变基、只看收藏、折叠 / 展开），带搜索框的分支树（`HEAD`、本地、远程、标签；收藏带 ★ 并排在每组最前面），图 + 提交说明 + 作者 + 时间（`2026/11/28 19:26`）的表格，以及文本/哈希（可区分大小写）、分支、用户、日期、仓库筛选。
- 选中提交查看说明，打开任意改动文件的差异。
- 右键分支：检出、从…新建分支、与工作区比较、变基、合并、更新、推送、重命名、删除。选中分支按 ⌘C 复制完整名称。
- 右键提交：复制版本号、复制说明、检出修订、重置当前分支到这里。
- 命令面板：`IDEA Habits: 回滚勾选的改动`、`IDEA Habits: 更新项目…`（合并 / 变基 / 仅获取，可先贮藏本地改动）。

<p><img src="docs/branch-menu.png" width="620" alt="分支右键菜单"></p>

### 文件右键菜单 — IDEA 的 Git(G)

- 提交面板里右键文件：提交文件…、回滚…、显示差异、在新标签页中显示差异、跳转到源、删除…、添加到 VCS（未版本控制的文件）、从本地更改创建补丁…、作为补丁复制到剪贴板、搁置更改…、刷新，以及和 IDEA 同顺序的 `Git(G)` 子菜单。
- 资源管理器和编辑器里右键文件 → `Git (IDEA)`：提交文件…、添加、使用 Git 追溯注解、显示差异、与修订比较…、与分支或标签比较…、显示历史记录、显示当前修订、回滚…、推送…、拉取…、提取、合并…、变基…、分支…、新建分支…、新建标记…、重置 HEAD…、隐藏更改…、取消隐藏更改…、管理远程…、克隆…。
- 与修订 / 分支或标签比较：选一个版本，在共享差异标签页里和当前文件对比；显示历史记录：底部 Git 日志只显示这个文件的提交，工具栏出现 `文件: <名称>` 筛选片，点 × 回到全部。

### Maven 工具窗

- 工具栏按 IDEA 的顺序：`⟳▾` 同步（▾ 弹出「同步所有 / 重新加载所有」）、生成源代码、下载源代码/文档、添加 / 取消链接项目、运行构建、执行命令、离线、跳过测试（开启时按钮按下、`test` 阶段划删除线）、设置。
- Profiles、项目、Lifecycle（生存期：clean … deploy）、Plugins 及其 goals、Repositories——包括父 POM 继承的插件和嵌套模块；节点名跟随 VS Code 界面语言。
- 点阶段或 goal 直接运行；执行命令时可输入新命令或选择最近执行的；右键项目：运行、打开 pom.xml、有效 POM、取消链接（写入 `maven.excludedFolders`，「添加 Maven 项目」会再把它加回来）。
- 所有执行都经由 Maven for Java 的终端，沿用你的 `mvn`、`settings.xml` 和选项。工作区没有 pom.xml 时活动栏不出现 Maven 入口。

### IDEA 式布局

- 资源管理器只保留文件树和时间线（大纲、Logical Structure、Java Projects、项目组件都隐藏）；Maven 有独立的活动栏入口；原生 Git 视图连同"图表"一起隐藏，由提交面板和日志代替。这些视图由 VS Code 和其他扩展注册得很晚，所以布局会在启动后继续补隐藏，而不是只应用一次。
- 共用一个差异标签：点另一个文件时替换上一份差异，不会堆出一排标签。
- 完整布局在每个工作区只应用一次，之后每次启动只继续补隐藏新注册的视图。`IDEA Habits: 恢复 VS Code 默认视图位置` 可以全部还原。

### 项目切换

- 点击状态栏的工作区名称打开最近项目——包括 IntelliJ IDEA / WebStorm 记住的那些——可选择在当前窗口或新窗口打开。

### 显示用法 — Ctrl+Alt+F7

- 用 IDEA 的用法列表替代 VS Code 的 peek 窗口：每处用法一行，显示代码（符号高亮）和 `文件:行号`，按文件分组、当前文件排最前；标题形如 `类 com.example.Foo · 10 个用法`。
- ↑↓ 在列表后面的编辑器里预览选中的用法，Enter 打开，Esc 把光标和滚动位置原样放回。输入即可按代码、文件名或行号筛选。
- 工具栏按钮：项目文件 / 所有位置、预览开关、是否包含声明（默认不包含，和 IDEA 一致）、在 VS Code 的“引用”视图里打开。
- 接管 `Ctrl+Alt+F7`（`⌃⌥F7`）——IntelliJ IDEA Keybindings 把它映射到了 peek 窗口；编辑器右键菜单和命令面板里也有入口。不想接管时关掉 `ideaHabits.usages.replacePeekReferences`。
- Ctrl+点击由编辑器内部处理，扩展拦不到，但它弹出的两个 peek 窗口都是 VS Code 设置：运行一次 `IDEA Habits: 跳转设置`，声明处 Ctrl+点击就不再弹引用窗口，多个定义时直接转到第一个。第一次用完显示用法后会问你一次。

## 快捷键

| 操作 | macOS | Windows / Linux |
|---|---|---|
| 提交工具窗 | ⌘K | Ctrl+K（默认不绑定） |
| Git 日志 | ⌘9 | Alt+9 |
| 显示用法 | ⌃⌥F7 | Ctrl+Alt+F7 |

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

Webview 按工具窗拆分：`media/ui.js` 只是加载器，按 `<body data-view>` 注入 `<view>.css`、`common.js`（共享 helper，挂在 `window.ideaKit`）和 `<view>.js`；提交面板在 `commit.js` / `commit.css`，Git 日志在 `history.js` / `history.css`，Maven 在 `maven.js` / `maven.css`。

[MIT](LICENSE)
