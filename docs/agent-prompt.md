# 任务：把这台电脑的 VS Code 配置成 IntelliJ IDEA 的使用习惯

你是我的开发环境助理。目标：让我在 VS Code 里沿用 IntelliJ IDEA 的习惯，并支持 Remote-SSH 远程开发。我的项目是什么技术栈、有几个仓库，不要假设，第 5 步先盘点再问我。请按下面的步骤执行，不要自行扩展范围。

## 原则

1. 先只读盘点，再给改动清单，最后执行。盘点内容：操作系统、VS Code 版本与 `code` 命令是否可用、现有的 settings.json / keybindings.json、已安装扩展列表、JDK / Maven / Node / pnpm 版本、本机是否装有 JetBrains IDE（装了的话读它的 recentProjects 和快捷键配置作为参考）。
2. 修改 settings.json 和 keybindings.json 之前，先复制一份带时间戳的备份，放在同一目录，结束时告诉我备份路径。
3. 保留我已有的设置和快捷键；只新增或修改下面明确列出的键。如果我已有的值和下面冲突，先指出来，按我的决定处理。
4. 不要启动、停止、重启我的任何服务，不要运行 Maven 构建、测试或前端 dev server，不要做任何 Git 写操作（不 commit、不 push、不切分支）。
5. 不要修改防火墙、SSH 配置、系统安全设置；需要管理员权限 / UAC 的步骤单独列出来让我操作。
6. 三平台路径自己处理：Windows `%APPDATA%\Code\User\`，macOS `~/Library/Application Support/Code/User/`，Linux `~/.config/Code/User/`。
7. 全部做完后输出一张表：改了什么 / 为什么 / 怎么回滚。

## 第 1 步：安装字体 JetBrains Mono

IDEA 的默认字体，编辑器、终端、调试控制台都用它。

- macOS：`brew install --cask font-jetbrains-mono`
- Windows：`winget install --id JetBrains.JetBrainsMono`
- Linux：从 https://github.com/JetBrains/JetBrainsMono/releases 下载，解压到 `~/.local/share/fonts/` 后执行 `fc-cache -f`

装完用系统命令确认字体已存在，再继续。

## 第 2 步：安装扩展

用 `code --install-extension <id>` 安装：

必需：
- `k--kato.intellij-idea-keybindings` — IntelliJ IDEA 快捷键方案
- `andreashuthe.intellij-islands-theme` — IntelliJ 新 UI 的 Islands Dark 主题
- `vscjava.vscode-java-pack` — Java 扩展包（Language Server、调试、测试、Maven for Java、Spring Initializr）
- `vmware.vscode-boot-dev-pack` — Spring Boot 扩展包
- IDEA Habits（IDEA 式提交面板、Git 日志、Maven 工具窗、布局、项目切换）：`code --install-extension lshisi.idea-habits`，或从 https://github.com/Lshisi/IDEA-Habits/releases 下载 `.vsix` 后 `code --install-extension <文件>`

- 装完 IDEA Habits 后不要手动拖动、隐藏或移动任何视图：它在工作区第一次加载时会自己整理布局（隐藏原生 Git 视图、Maven 独立入口、资源管理器只留文件树和时间线），手工调整会打乱它。

按需：
- 有 Vue 前端仓库：`Vue.volar`
- 需要远程开发：`ms-vscode-remote.remote-ssh`
- 想要中文界面：`ms-ceintl.vscode-language-pack-zh-hans`

不要再装 IntelliG、Git Graph 这类也提供 IDEA 式提交面板或 Git 日志的扩展，会和 IDEA Habits 重复。GitLens 可以不装；如果已经装了，建议关掉 blame 注释，和 IDEA 的观感不一致。

## 第 3 步：合并 settings.json

把下面这些键合并进用户 settings.json（JSON 不能带注释，直接合并键值）：

```json
{
  "workbench.colorTheme": "Islands Dark",
  "window.zoomLevel": 0.75,
  "editor.fontFamily": "JetBrains Mono",
  "editor.fontSize": 13,
  "editor.lineHeight": 1.4,
  "editor.fontLigatures": false,
  "editor.semanticHighlighting.enabled": true,
  "editor.bracketPairColorization.enabled": false,
  "editor.guides.bracketPairs": false,
  "editor.renderLineHighlight": "line",
  "editor.minimap.enabled": false,
  "terminal.integrated.fontFamily": "JetBrains Mono",
  "terminal.integrated.fontSize": 13,
  "terminal.integrated.stickyScroll.enabled": false,
  "terminal.integrated.tabs.location": "left",
  "debug.console.fontFamily": "JetBrains Mono",
  "debug.console.fontSize": 13,
  "workbench.editor.enablePreview": false,
  "workbench.editor.enablePreviewFromQuickOpen": false,
  "workbench.editor.enablePreviewFromCodeNavigation": false,
  "files.autoSave": "afterDelay",
  "files.autoSaveDelay": 0,
  "git.autofetch": true,
  "extensions.autoUpdate": "on"
}
```

`files.autoSave` 设为 `afterDelay`，延迟设为 `0` 毫秒，让 VS Code 在编辑后立即安排保存。`git.autofetch` 让 Git 在后台获取远端更新。

界面沿用 IDEA 新 UI 的深色主题、字体和 1.4 倍行高。编辑器高亮当前行，隐藏括号配对颜色、缩进参考线和 minimap。终端和调试控制台使用同一字体，终端标签在左侧。关闭三个 `enablePreview` 设置后，打开的文件都使用正式标签。`window.zoomLevel: 0.75` 和 `fontSize: 13` 是 14 寸 MacBook 的偏好，按我的屏幕 DPI 告诉我建议值，我确认后再写。

## 第 4 步：keybindings.json

IntelliJ IDEA Keybindings 扩展提供其余 IDEA 快捷键。在用户 keybindings.json 里追加这两条（IDEA 的 ⌘K 提交、⌘9 Git 工具窗）：

macOS：
```json
[
  { "key": "cmd+k", "command": "ideaHabits.open", "when": "!terminalFocus" },
  { "key": "cmd+9", "command": "ideaHabits.log", "when": "!terminalFocus" }
]
```

Windows / Linux 用 `ctrl+k` 和 `alt+9`。注意 Windows 上 Ctrl+K 是 VS Code 组合键前缀（Ctrl+K Ctrl+S 等），绑定后这些组合键会失效；先问我是否接受，再写。

可选（我的个人习惯，先问我）：`cmd+alt+o` / `ctrl+alt+o` 整理导入，并解绑它原来的"转到符号"。

如果盘点发现已有快捷键和上面冲突，列出来让我决定。

## 第 5 步：项目工作区

不要假设我有多仓库，也不要假设我是 Spring Boot + Maven。先看清楚我在做什么，再决定要不要生成 `.code-workspace`、生成什么。

### 先盘点（只读）

- 候选目录：原则 1 读到的 JetBrains recentProjects；VS Code 最近打开的目录（用户目录 `globalStorage/storage.json` 里的 `openedPathsList`、`profileAssociations.workspaces`）；`~/IdeaProjects`、`~/Projects`、`~/workspace`、`D:\workspace`、当前目录及其上一级下带 `.git` 的目录。只看一两层，不全盘扫描。
- 每个候选目录看：`pom.xml` 还是 `build.gradle*`；有没有 `@SpringBootApplication` 或 `spring-boot-starter`（没有就是普通 Java 应用或库）；有没有 `package.json` 和哪种 lock 文件；`go.mod`、`pyproject.toml`、`Cargo.toml`、`*.sln` 这些其它语言的标志；Java 版本（`pom.xml` 的 `java.version` / `maven.compiler.release`，Gradle 的 `sourceCompatibility` 或 toolchain，多模块逐模块看）。
- 本机工具链：`java -version`、`JAVA_HOME`、常见安装目录里有哪些 JDK；`mvn -v`、`~/.m2/settings.xml`；`gradle -v` 或 `gradle-wrapper.properties`；`node -v`、`pnpm -v` / `npm -v`。只查版本，不构建。
- 形态：一个仓库、几个独立仓库、一个父目录下面套着几个仓库，还是 monorepo。

### 再问我

盘点能确定的就别问。把结果和你打算怎么做一起给我——用哪些目录、什么形态、`.code-workspace` 放哪、放哪些设置和启动配置——我确认或改了再动手。盘点答不上来的才单独问，比如：候选有好几个，用哪几个；一个都没找到，路径在哪；技术栈认不出来；本机缺对应版本的 JDK；只有一个仓库，要不要也生成 `.code-workspace`（直接 `code <目录>` 也能开）。

只找到一个项目、技术栈也清楚，一句话确认就够，不要列一堆问题。我确认之前不写任何文件。

### 生成

- 文件放哪：默认这些目录的上一级或我指定的位置，文件名用项目名；不要放进任何一个仓库里面，会出现在 Git 变更里。
- `folders`：我选的每个目录一条，`name` 用仓库名，`path` 用本机绝对路径。
- `settings`：按实际技术栈拼，只放用得上的块。

通用 + Git（总是放）：
```json
{
  "git.autoRepositoryDetection": true,
  "git.autorefresh": true,
  "scm.alwaysShowRepositories": true,
  "debug.toolBarLocation": "floating",
  "debug.showInStatusBar": "always",
  "files.watcherExclude": { "**/target/**": true, "**/build/**": true, "**/node_modules/**": true, "**/dist/**": true, "**/logs/**": true },
  "search.exclude": { "**/target/**": true, "**/build/**": true, "**/node_modules/**": true, "**/.idea/**": true }
}
```
`git.repositoryScanMaxDepth`：每个 folder 自己就是一个仓库时填 `0`，免得把子目录里嵌套的仓库也扫进来；父目录套多个仓库时不写这个键，让它往下扫。

Java（写 Java 就放，Maven 和 Gradle 项目都算）：
```json
{
  "java.configuration.runtimes": [{ "name": "JavaSE-<版本>", "path": "<本机对应 JDK 目录>", "default": true }],
  "java.configuration.updateBuildConfiguration": "automatic",
  "java.jdt.ls.vmargs": "-Xms128m -Xmx2048m -XX:+UseG1GC",
  "java.maxConcurrentBuilds": 1,
  "java.debug.settings.console": "integratedTerminal",
  "java.debug.settings.hotCodeReplace": "auto",
  "java.debug.settings.onBuildFailureProceed": true,
  "java.project.explorer.showNonJavaResources": true
}
```
`runtimes` 按盘点到的版本逐个列，`default` 给用得最多的那个；本机没有的版本告诉我，不要偷偷换成别的。

Maven 项目追加：
```json
{
  "java.configuration.maven.userSettings": "<本机 ~/.m2/settings.xml>",
  "maven.executable.path": "<本机 mvn 路径>",
  "maven.executable.options": ["-Dmaven.test.skip=true"],
  "maven.view": "hierarchical"
}
```

Gradle 项目追加（不写 Maven 那块；Gradle for Java `vscjava.vscode-gradle` 要不要装，先问我）：
```json
{
  "java.import.gradle.enabled": true,
  "gradle.java.home": "<本机 JDK 目录>"
}
```

工作区里一个 Gradle 项目都没有时，Maven 那块再加一行 `"java.import.gradle.enabled": false`。前端项目不需要额外的 settings 键。

- `launch.configurations`，只给确实能启动的项目生成，一个都识别不出来就不写这个键：
  - Spring Boot（有 `@SpringBootApplication`）：`java` 类型，`mainClass`、`projectName`（Maven 取 artifactId，Gradle 取 `settings.gradle` 里的项目名）、`cwd: "${workspaceFolder:<仓库名>}"`、`vmArgs: "-Dfile.encoding=UTF-8 -Dspring.output.ansi.enabled=always"`、`console: "integratedTerminal"`。
  - 其它有 `main` 的 Java 项目：同样 `java` 类型，`vmArgs` 只留 `-Dfile.encoding=UTF-8`，不要带 Spring 参数。
  - Maven 项目再给每个启动类配一条 IDEA 的「启动前构建」任务，启动配置用 `preLaunchTask: "构建 <启动配置名>"` 指向它；`mainClass` 和 `projectName` 相同的启动配置共用同一条任务（VS Code 按这两个字段区分任务，只改 `label` 的第二条会被丢弃）。任务放在 `.code-workspace` 的 `tasks` 里：

    ```json
    { "label": "构建 <启动配置名>", "type": "ideaHabits.build", "mainClass": "<同启动配置的 mainClass>", "projectName": "<同启动配置的 projectName>" }
    ```

    它按调试器真正使用的类路径，只编译类路径上的工作区 Maven 工程，构建失败时中止启动。把编译交给 Maven（`java.autobuild.enabled` 和 `java.debug.settings.forceBuildBeforeLaunch` 都设为 `false`）时这一步必须有，否则语言服务重新导入项目后 `target/classes` 是空的。Gradle 项目不配。
  - 前端：按 `package.json` 的 `dev` 脚本（没有就用 `start`）生成一条 `node-terminal`，命令按 lock 文件选包管理器（`pnpm run dev` / `npm run dev` / `yarn dev`）。
  - Go / Python / .NET 等：需要对应的语言扩展，先问我装不装；不要编造字段。
  - Java 库、没有可启动入口的：不要编造配置。
- `launch.compounds`：同类可启动配置两条以上才生成。Java 后端一条"全部后端 · 联合调试"，前端一条"全部前端 · 一起启动"，`stopAll: false`。
- `extensions.recommendations`：第 2 步的扩展里，跟技术栈无关的（IDEA Habits、IDEA 快捷键、主题）照列；写 Java 就保留 Java 扩展包，Spring 扩展包只有 Spring Boot 项目才列，`Vue.volar` 有前端才列。
- JDK 版本以盘点为准，不要假设一定是 17；Lombok 项目注意第 7 步。
- 要走第 6 步远程开发的话，路径以远端机器为准。

## 第 6 步：Remote-SSH（如果我需要远程开发）

- 工作区文件放在远端机器上，用 `code --remote ssh-remote+<主机> <远端工作区路径>` 打开；本地只放编辑器。
- VS Code 提示时，把 Java、Maven、Spring、IDEA Habits 等扩展安装到远端主机；远端需要自己的 JDK / Maven / Node。
- Windows 远端在用户 settings.json 里加 `"remote.SSH.remotePlatform": { "<主机名>": "windows" }`。
- 前端端口用"端口"面板转发后在本地浏览器打开。
- 远端代码和本地是两份 Git 工作副本，同步靠正常 commit / push / pull。

## 第 7 步：已知问题

- Extension Pack for Java 带的 `redhat.java` 1.58.0 在部分 Lombok 项目上有构造方法内部编译异常（https://github.com/redhat-developer/vscode-java/issues/4558 ）；遇到就在扩展页"Install Another Version"固定到 1.56.0。
- 用 Codex 桌面端原生 SSH 连 Windows 远端时，当前版本会把 Unix shell 脚本交给 PowerShell 导致连接失败（https://github.com/openai/codex/issues/22757 ）；改用 VS Code 远端窗口里的 Codex 扩展，或让当前会话通过 SSH 操作远端。

## 第 8 步：验证（只读）

- `code --list-extensions` 包含第 2 步全部扩展。
- settings.json 和 keybindings.json 能被 VS Code 正常解析（JSON 合法）。
- 检查当前工作区的自动保存生效值为 `afterDelay`、延迟为 `0` 毫秒。如果工作区、远程或语言设置覆盖了用户设置，指出覆盖的位置。
- 系统里能找到 JetBrains Mono。
- 如果我允许重载窗口：`Developer: Reload Window` 后，主题是 Islands Dark，⌘K 打开 IDEA 式提交面板，⌘9 打开底部 Git 日志，左侧有独立的 Maven 入口，资源管理器只剩文件树和时间线，差异页共用一个标签。重载前先问我，因为我可能有调试会话在跑。
- 终端里 `java -version`、`mvn -v`、`node -v` 正常（只查看版本，不构建）。

最后输出第 7 条要求的表，并列出"我需要自己做的事"（例如 UAC、重载窗口、确认快捷键冲突）。
