<h1 align="center">IDEA Habits</h1>
<p align="center">把 IntelliJ IDEA 的使用习惯带进 VS Code。</p>
<p align="center"><a href="#安装">安装</a> · <a href="#功能">功能</a> · <a href="#快捷键">快捷键</a> · <a href="#远程开发">远程开发</a> · <a href="docs/agent-prompt.md">用 Agent 一键配置</a></p>

<p align="center"><img src="docs/commit.png" width="260" alt="提交工具窗"> <img src="docs/git-log.png" width="620" alt="Git 日志"></p>

你用惯了 IntelliJ IDEA，现在想（或者不得不）在 VS Code 里干活——为了 Remote SSH、为了更轻的编辑器、为了住在里面的 AI Agent——于是手总是不自觉地去按 ⌘K 提交、⌘9 看 Git 日志、找 Maven 工具窗、变更列表、带收藏的分支树。IDEA Habits 把这些工具窗搬进 VS Code，换编辑器不用换肌肉记忆。

其他扩展各管一块：一个 Git 图、一套快捷键。IDEA Habits 覆盖你整天在用的那一组——提交、Git 日志、Maven、布局、项目切换——并让它们在工作区里的每个仓库上协同工作。

## 安装

- **插件市场**：[IDEA Habits](https://marketplace.visualstudio.com/items?itemName=lshisi.idea-habits)，或在扩展视图搜索 "IDEA Habits"。
- **从 Release 安装**：在 [Releases](https://github.com/Lshisi/IDEA-Habits/releases) 下载 `.vsix`，执行 `code --install-extension idea-habits-<版本>.vsix`。
- 需要 VS Code 1.148+ 和内置 Git 扩展。Maven 设置、项目导入和依赖分析使用 [Maven for Java](https://marketplace.visualstudio.com/items?itemName=vscjava.vscode-maven)（Java 扩展包自带）。
- 建议搭配 [IntelliJ IDEA Keybindings](https://marketplace.visualstudio.com/items?itemName=k--kato.intellij-idea-keybindings) 和 IntelliJ 主题（例如 Islands Dark）。

## 功能

### 提交工具窗 — ⌘K

- 变更列表 / `未版本控制的文件` → 仓库 → 文件，每一级都有复选框，覆盖工作区里的所有仓库。支持新建、重命名、删除变更列表，移动文件、设置默认列表；每个列表分别保存提交说明。
- 点击变更列表的标题（或选中后按 Enter）把它设为当前列表，提交说明随之切换；当前列表的标题加粗。
- 单击选中一行；Shift+单击或 Shift+↑↓ 连续选择；⌘/Ctrl+单击增减选择，⌘/Ctrl+A 全选。右键已选文件会保留整组选择，可直接批量提交、回滚、搁置、贮藏、添加、忽略、删除、创建或复制补丁。空格批量切换勾选，Shift+F10 打开右键菜单，⌘/Ctrl+C 复制所选路径。
- 高亮选中和提交勾选分别保存：右键操作作用于高亮文件；底部「提交」按钮只提交已勾选的改动。
- 一条说明、一次点击：每个仓库各自生成提交，没勾选的文件原样保留。
- 提交、提交并推送、修改上一次提交、最近的说明。点文件打开差异，⌘/Ctrl+D 打开高亮或勾选文件的差异。
- 勾选「修改上一次提交」（⌥⌃M / Ctrl+Alt+M）时，提交说明填入将被替换的那条提交的说明；取消勾选或切换变更列表后，恢复列表自己的说明。只勾选一个仓库的文件时可修改该仓库的上一条提交，悬停可看到将替换的提交。
- 工作区没有 Git 仓库时，提交面板显示「初始化仓库」和「克隆…」。
- `提交` 和 `搁置` 通过原生标题栏上的文字按钮切换，当前页会高亮，面板内直接显示操作工具栏。提交工具栏提供刷新、回滚、静默搁置、Fetch、更新项目、推送、新建变更列表和视图选项。Git 贮藏在标题栏的 `…` 菜单里。悬停图标 0.5 秒显示 IDEA 式提示（名称和快捷键），置灰的按钮同样有提示。
- 点击 `…` 打开原生菜单，获取、更新、推送与分支操作和文件右键使用同一套实现。项目操作明确选择本次涉及的仓库，日志筛选不会改变「更新项目」的范围；网络操作沿用 VS Code 内置 Git 的认证。
- 静默搁置优先处理高亮的文件或分组，没有高亮时使用勾选的文件。改动按仓库保存为 `.idea/shelf` 中的 IDEA 搁置列表，保存后自动打开搁置页。展开列表可以逐文件查看差异、与本地比较或取消搁置。右键支持重命名、移入回收站、恢复、导出或导入补丁。已有的独立 `.patch` 文件可以通过「导入补丁」打开。
- 贮藏：`git stash`——创建（可含未跟踪文件，或只贮藏勾选的文件）、应用、应用并删除、丢弃，展开列表可以逐文件看差异。

### Git 日志 — ⌘9

- 状态栏左侧、项目名旁边有一个 `Git` 项，点击打开或收起日志，对应 IDEA 的 Git 工具窗口按钮。
- 底部 Git 日志提供分支树、提交图和筛选器。本地 `master` / `main` 置顶，使用实心黄色标签。任一仓库当前检出的分支使用空心黄色标签，在各自目录内置顶，后面依次是手动收藏和普通条目。
- 分支树顶部的 `最近` 组从新到旧列出范围内各仓库最近检出的本地分支，同名分支只列一次；每个仓库记住最近检出的 5 个。
- ⌘/Ctrl+F 转到哈希、分支或标签：从列表里选，或输入哈希、`HEAD~3` 这类修订表达式。提交行上 → 转到父提交、← 转到子提交，目标不在已加载的分页里时自动继续加载。
- 分支名或括号里的仓库列表放不下时，在分支树内左右滑动或拖动底部横向滚动条即可看全，无需拉宽面板。
- 日志从左至右显示仓库色条、作者、提交图、说明、分支或标签、日期。合并线按各仓库的父提交绘制；悬停提交行显示说明正文、作者、日期和哈希。右侧按目录列出改动，单链目录合并显示，支持全部展开或折叠。点文件打开差异；右键文件可显示差异、与本地文件比较、跳转到源文件、显示该文件到该提交为止的历史、按修订显示文件、注解此修订、应用或还原所选更改、获取此版本、创建补丁、在文件管理器中显示或复制路径。
- 单击分支只选中，双击或按 Enter 按该分支筛选日志。需要切换工作区的分支时，使用「检出」。
- 本地分支旁的 `↙` 是待拉取的提交数，`↗` 是待推送的提交数，以上次获取的上游为准。多仓库显示合计，悬停可看各仓库明细。Fetch 会逐仓库、逐远端获取并汇总引用变化；取消会停止后续请求，正在进行的请求完成后返回。刷新只重读本地数据。
- 右侧状态栏的 `Git Stat` 显示未提交文件总数 `Δ` 和上游领先 / 落后提交数，悬停查看每个仓库。点击后可刷新本地状态、Fetch 全部仓库或更新项目；选择仓库进入该仓库的操作页，也可直接点仓库行旁的 Fetch 按钮。菜单使用 VS Code 原生快速选择窗口，返回按钮回到仓库列表。`no upstream` 表示当前分支尚未配置上游。
- `Git Stat` 代替了原生 Git 的 Sync 状态栏按钮，因此 `git.enableStatusBarSync` 默认关闭。其余状态栏项由 VS Code 交给各自主人和你来管：「源代码管理 Checkout」「源代码管理提供程序」在状态栏右键菜单里各隐藏一次即可。
- 右键「更新」会获取上游；当前分支使用记住的合并或变基方式，未检出的分支只快进。项目更新只获取一次远端，记住更新及本地修改处理方式；冲突期间保留操作前的贮藏，完成或中止后恢复。
- 「推送…」打开统一预览窗口：逐仓库选择本地分支的远端目标、设为上游、推送标签，查看待推送提交（悬停显示说明正文）及文件差异，再确认推送。支持推送未检出的本地分支；当前分支被远端拒绝时，可选择合并或变基后重试，或在 VS Code 允许强制推送（`git.allowForcePush`）时用 `--force-with-lease` 强制推送。
- 分支菜单提供智能检出、同名本地分支选择、新建、更新、推送、与当前分支或工作区比较、变基、合并、重命名、设置或取消上游和删除。选中分支按 ⌘C 复制完整名称。多仓库检出部分失败时，可把已完成的仓库切回原分支。
- 日志搜索、作者和日期筛选在完整 Git 历史中查询，匹配后再分页；作者列表来自完整的所选历史。日期列是作者时间，变基不会改变它，与 IDEA 一致。
- 选中提交后按 ⌘/Ctrl+C，按 IDEA 的格式复制「作者 标题 今天 10:57」，更早的提交是「作者 标题 2026/12/4 16:21」；⌥⇧⌘C / Ctrl+Alt+Shift+C 复制完整版本号。右键菜单对应「复制提交摘要」和「复制修订版本号」，Shift+F10 打开提交的右键菜单。
- 提交右键菜单与 IDEA 一致：检出修订、显示该版本的仓库、与本地比较、将当前分支重置到这里、还原、撤销提交、编辑提交说明（F2）、并入提交（Fixup）、压缩并入提交（Squash Into）、丢弃提交、从此处交互式变基、推送至此处、新建分支、新建标签、创建补丁、拣选，以及转到父 / 子提交。「显示该版本的仓库」在右侧列出该提交的全部文件，与本地不同的文件带颜色；「与本地比较」只列出有差异的文件。点文件查看该版本与本地文件的差异。
- 改写提交的操作只作用于当前检出的分支。Fixup 和 Squash Into 把所有已跟踪文件的改动并入选中提交，Squash Into 会把两段说明合在一起；编辑说明和丢弃提交通过变基完成；「从此处交互式变基」在编辑器里打开变基列表，支持 pick、reword、squash、fixup、drop。所选提交之后有合并提交时只有交互式变基可用，它会保留合并提交。撤销提交把最新一条提交的改动放回提交面板，并建一个以提交标题命名的变更列表、恢复提交说明。推送至此处只审阅并推送当前分支到所选提交为止的部分。远端分支已包含所选提交时，确认框会提示之后需要强制推送。
- 普通 Git 操作的进度显示在原生通知和 Git Stat 状态栏。提交和日志面板中的操作栏用于冲突和恢复。「解决冲突」打开 IDEA 的冲突对话框：列出冲突文件，每个文件可直接选择「您的版本」或「他们的版本」，也可以自动解决、手动解决，全部解决后「接受并完成」。合并窗口是 IDEA 的三栏视图——您的版本 | 合并结果 | 他们的版本——无冲突更改自动应用，每处更改可接受、追加或忽略，支持魔棒自动解决、还原已解决、F7 切换，Ctrl+Enter 应用，或直接接受左侧/右侧。变基时两侧对调；「还原已解决」把已标记解决的文件重新变回冲突，随后继续、跳过或中止并恢复保存的本地修改。恢复本地修改时发生冲突会保留原贮藏，检查解决后可结束恢复。
- 提交面板的 `…` 菜单可从文件或剪贴板应用补丁（`git apply`，整个补丁不能套用时什么也不改）。

<p><img src="docs/branch-menu.png" width="620" alt="分支右键菜单"></p>

### 文件右键菜单与差异

- 提交面板、资源管理器和编辑器通过 VS Code 原生右键菜单提供 `Git` 子菜单。提交面板同时提供回滚、搁置、补丁、显示差异、在新标签页中显示差异、跳转到源和在“访达”中显示（Windows / Linux 为在文件管理器中显示）等文件操作；搁置和贮藏的文件菜单同样提供。
- 历史提交的差异只读。查看工作区中已跟踪文本文件的修改时，可以在行号旁逐块勾选要提交的改动，也可以点箭头还原一处。新增、删除和二进制文件按整个文件勾选。
- 对比工作区文件时，左侧版本只读，右侧当前文件可直接编辑。支持中文输入、双击选词、Shift 选择、复制粘贴、撤销重做、缩进和查找。修改同步到 VS Code 文档，按 ⌘/Ctrl+S 或工具栏保存按钮写入文件；源文件中的修改也会同步回来。
- 并排差异使用编辑器的语法主题，保留左右各自的行号，支持按行或按词高亮、空白处理和同步滚动。F7 / Shift+F7 跳转差异。F4 或工具栏按钮打开工作区源文件并定位到对应行，历史提交也支持。双击保留为文本选择。
- 与修订 / 分支或标签比较：选一个版本，在共享差异标签页里和当前文件对比；显示历史记录：底部 Git 日志只显示这个文件的提交，工具栏出现 `文件: <名称>` 筛选片，点 × 回到全部。
- 文件历史跟随改名：改名前的提交按当时的文件名列出；文件行右键的「显示所有受影响的文件」展开该提交里的全部文件。
- IDEA 源码和 GitToolBox 状态栏的行为参考见 [Git 行为说明](docs/git-behavior.md)。

### Maven 工具窗

- 工具栏使用 IDEA 原版深浅色图标。`⟳` 同步项目，`▾` 可选「同步所有 / 重新加载所有」。往右依次是生成源代码、下载源代码或文档、添加和取消链接、运行构建、执行命令、离线模式、跳过测试。启用跳过测试时，按钮保持按下，`test` 阶段带删除线。右侧的放大镜打开项目依赖树，两组双箭头分别全部展开和折叠 Maven 树，齿轮打开 Maven 设置。
- Profiles、项目、Lifecycle（生存期：clean … deploy）、Plugins 及其 goals、Repositories——包括父 POM 继承的插件和嵌套模块；节点名跟随 VS Code 界面语言。
- 单击选中阶段或目标，双击执行。`Shift` + 左键连续多选，用工具栏运行按钮、右键菜单或 `Enter` 执行所选目标。同一个 POM 的目标按树中顺序合成一条 Maven 命令。
- 构建通过 VS Code 任务运行，沿用 Maven 可执行文件或 Wrapper、`settings.xml` 和配置选项。同一个工作区文件夹已有构建时忽略新请求。「执行命令」支持输入新命令或选择最近执行的命令。工作区没有 `pom.xml` 时活动栏不出现 Maven 入口。

### 启动前构建 — IDEA 的 Before launch · Build

- IDEA 每次运行前先编译启动配置用到的模块；`ideaHabits.build` 任务把这个步骤带进 VS Code。语言服务重新导入 Maven 项目时会清空 `target/classes`，关掉 VS Code 自己的自动构建后就没有人再编译它，启动只会得到 `NoClassDefFoundError`；启动前构建把缺的这一步补上（需要 Java 扩展包：Language Support for Java 和 Debugger for Java）。
- 在 `tasks.json` 或 `.code-workspace` 的 `tasks` 里为每个启动类写一条任务，`mainClass`、`projectName` 与 launch.json 里启动配置的相同，再让启动配置的 `preLaunchTask` 指向任务的 `label`。VS Code 按 `mainClass` 和 `projectName` 区分这类任务，定义相同、只是 `label` 不同的任务只保留一条，所以同一个启动类的多个启动配置共用同一条任务：

```json
{ "label": "构建 OrderApplication", "type": "ideaHabits.build", "mainClass": "com.example.shop.OrderApplication", "projectName": "shop-service" }
```

- 范围跟着真实的启动类路径走：任务向 Java 语言服务要调试器启动时使用的同一份类路径，类路径上的工作区输出目录属于哪些 Maven 模块，就在各自的 Maven 根工程执行 `mvn -pl :模块,… -am compile`。依赖从本地仓库的 jar 加载的工程不会多编，类路径里有测试输出时改用 `test-compile`。
- 和 IDEA 的编译器一样带调试信息（`-Dmaven.compiler.debug=true`）；`maven.executable.options` 里显式写的 `maven.compiler.debug` 优先。Maven 可执行文件、`settings.xml`、跳过测试、离线和 Profile 与 Maven 工具窗共用同一套配置。
- 构建成功时只在状态栏显示进度；失败时任务以非零码退出，VS Code 中止启动并打开这一步的终端。联合调试同时启动多个配置时，同一个文件夹的构建排队执行，共用的模块只编译一次。点状态栏的 × 或关闭任务终端即取消，Maven 进程随之结束。
- 启动类在测试源码里时需要编译测试代码，`-Dmaven.test.skip=true` 会让任务提示先关掉 Maven 工具窗的「跳过测试」。

### IDEA 式布局

- 资源管理器只保留文件树和时间线（大纲、Logical Structure、Java Projects、项目组件都隐藏）；Maven 有独立的活动栏入口；原生 Git 视图连同"图表"一起隐藏，由提交面板和日志代替。这些视图由 VS Code 和其他扩展注册得很晚，所以布局会在启动后继续补隐藏，而不是只应用一次。
- 共用一个差异标签：点另一个文件时替换上一份差异，不会堆出一排标签。
- 完整布局在每个工作区只应用一次，之后每次启动只继续补隐藏新注册的视图。`IDEA Habits: 恢复 VS Code 默认视图位置` 可以全部还原。

### 项目切换

- 点击状态栏的工作区名称打开最近项目——包括 IntelliJ IDEA / WebStorm 记住的那些——可选择在当前窗口或新窗口打开。

### 显示用法 — Ctrl+Alt+F7

- 在 Java、JavaScript、TypeScript（含 JSX/TSX）中，默认 Ctrl+左键点**声明**显示用法，用同一手势点**引用**仍跳转到定义。macOS 默认用 ⌘+左键；把 `editor.multiCursorModifier` 设成 `ctrlCmd` 后则用 Alt/Option+左键。声明位置由语言服务识别。
- 列表按「文件、行号、代码」展示，当前文件排最前，标题显示符号和用法数。使用 VS Code 原生快速选择窗口，不嵌入代码行；弹窗位置由 VS Code 决定。
- ↑↓ 在列表后面的编辑器里预览选中的用法，Enter 打开，Esc 把光标和滚动位置原样放回。输入即可按代码、文件名或行号筛选。
- 工具栏可切换项目文件 / 所有位置、编辑器预览、是否包含声明（默认不含）、读取 / 写入筛选，以及打开“引用”视图。语言服务未区分读写的位置仍会显示。
- 接管 `Ctrl+Alt+F7`（`⌃⌥F7`）——IntelliJ IDEA Keybindings 把它映射到了 peek 窗口；编辑器右键菜单和命令面板里也有入口。不想接管时关掉 `ideaHabits.usages.replacePeekReferences`。
- `IDEA Habits: 跳转设置` 可为当前支持的语言切换「声明显示用法」和 VS Code 原生引用预览。已有的语言或工作区链接、Peek 设置优先于扩展默认值。

## 快捷键

| 操作 | macOS | Windows / Linux |
|---|---|---|
| 提交工具窗 | ⌘K | Ctrl+K（默认不绑定） |
| Git 日志 | ⌘9 | Alt+9 |
| 提交面板 / Git 日志中打开差异 | ⌘D | Ctrl+D |
| 回滚（提交面板中高亮或勾选的文件） | ⌥⌘Z | Ctrl+Alt+Z |
| 修改上一次提交 | ⌥⌃M | Ctrl+Alt+M |
| Git 日志中转到哈希 / 分支 / 标签 | ⌘F | Ctrl+F |
| Git 日志中复制所选提交的摘要 | ⌘C | Ctrl+C |
| Git 日志中复制所选提交的版本号 | ⌥⇧⌘C | Ctrl+Alt+Shift+C |
| Git 日志中编辑提交说明 | F2 | F2 |
| 更新项目 | ⌘T | Ctrl+T |
| 推送 | ⌘⇧K | Ctrl+Shift+K |
| 从差异跳转到源文件 | F4（功能键用作媒体键时按 fn+F4） | F4 |
| 合并窗口中下一处 / 上一处更改 | F7 / ⇧F7 | F7 / Shift+F7 |
| 应用合并结果 | ⌘↵ | Ctrl+Enter |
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
npm run package      # 在 releases/v<版本>/ 下生成 VSIX 和 CHANGELOG.md
```

打新版本前，在 `docs/releases/v<版本>.md` 写好本次 GitHub Release 正文。打包脚本按 `package.json` 的版本号生成目录，把正文复制为 VSIX 旁的 `CHANGELOG.md`。根目录的 `CHANGELOG.md` 保留市场的完整版本历史；`dist/` 只放扩展运行文件。

Webview 按工具窗拆分：`media/ui.js` 只是加载器，按 `<body data-view>` 注入 `<view>.css`、`tooltip.js`（IDEA 式提示，挂在 `window.ideaTip`，差异视图也加载它）、`common.js`（共享 helper，挂在 `window.ideaKit`）和 `<view>.js`；提交面板在 `commit.js` / `commit.css`，Git 日志在 `history.js` / `history.css`，Maven 在 `maven.js` / `maven.css`。

[MIT](LICENSE)
