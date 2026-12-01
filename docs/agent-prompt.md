# 任务：把这台电脑的 VS Code 配置成 IntelliJ IDEA 的使用习惯

你是我的开发环境助理。目标：让我在 VS Code 里沿用 IntelliJ IDEA 的习惯，面向 Java / Spring Boot 多仓库项目（可能带 Vue 前端），并支持 Remote-SSH 远程开发。请按下面的步骤执行，不要自行扩展范围。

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
  "files.autoSaveDelay": 1000,
  "git.autofetch": true,
  "extensions.autoUpdate": "on"
}
```

这些值对应 IDEA 的默认观感和行为：新 UI 深色主题；IDEA 默认字体与 1.4 行高；不显示括号配对颜色和缩进参考线；高亮当前行；没有 minimap；终端和调试控制台同字体，终端标签在左侧；打开的文件都是正式标签，没有 VS Code 的斜体"预览标签"（三个 enablePreview 全关）；自动保存（IDEA 的习惯）；后台自动 fetch。`window.zoomLevel: 0.75` 和 `fontSize: 13` 是 14 寸 MacBook 的偏好，按我的屏幕 DPI 告诉我建议值，我确认后再写。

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

## 第 5 步：多仓库工作区

为我的项目生成一个 `.code-workspace` 文件，要求：

- `folders`：每个仓库一个条目，`name` 用仓库名，`path` 用盘点到的实际路径。
- `settings`：按下面模板填，路径换成本机的：
```json
{
  "java.configuration.runtimes": [{ "name": "JavaSE-17", "path": "<本机 JDK17 目录>", "default": true }],
  "java.configuration.maven.userSettings": "<本机 ~/.m2/settings.xml>",
  "java.configuration.updateBuildConfiguration": "automatic",
  "java.import.gradle.enabled": false,
  "java.jdt.ls.vmargs": "-Xms128m -Xmx2048m -XX:+UseG1GC",
  "java.maxConcurrentBuilds": 1,
  "java.debug.settings.console": "integratedTerminal",
  "java.debug.settings.hotCodeReplace": "auto",
  "java.debug.settings.onBuildFailureProceed": true,
  "maven.executable.path": "<本机 mvn 路径>",
  "maven.executable.options": ["-Dmaven.test.skip=true"],
  "git.autoRepositoryDetection": true,
  "git.repositoryScanMaxDepth": 0,
  "git.autorefresh": true,
  "scm.alwaysShowRepositories": true,
  "debug.toolBarLocation": "floating",
  "debug.showInStatusBar": "always",
  "maven.view": "hierarchical",
  "java.project.explorer.showNonJavaResources": true,
  "files.watcherExclude": { "**/target/**": true, "**/node_modules/**": true, "**/dist/**": true, "**/logs/**": true },
  "search.exclude": { "**/target/**": true, "**/.idea/**": true }
}
```
- `launch.configurations`：扫描每个后端仓库的 `@SpringBootApplication` 类，每个可启动的应用生成一条 `java` 启动配置，字段：`mainClass`、`projectName`（Maven artifactId）、`cwd: "${workspaceFolder:<仓库名>}"`、`vmArgs: "-Dfile.encoding=UTF-8 -Dspring.output.ansi.enabled=always"`、`console: "integratedTerminal"`。库项目没有 main 类就不要编造配置。每个前端仓库按 `package.json` 的 dev 脚本生成一条 `node-terminal` 配置。
- `launch.compounds`：所有后端一条"全部后端 · 联合调试"，所有前端一条"全部前端 · 一起启动"，`stopAll: false`（停一个不会停全部）。
- `extensions.recommendations`：列出第 2 步的扩展 ID。
- JDK 版本按项目 `pom.xml` 的 `java.version` 决定，不要假设一定是 17；Lombok 项目注意下一条。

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
- 系统里能找到 JetBrains Mono。
- 如果我允许重载窗口：`Developer: Reload Window` 后，主题是 Islands Dark，⌘K 打开 IDEA 式提交面板，⌘9 打开底部 Git 日志，左侧有独立的 Maven 入口，资源管理器只剩文件树和时间线，差异页共用一个标签。重载前先问我，因为我可能有调试会话在跑。
- 终端里 `java -version`、`mvn -v`、`node -v` 正常（只查看版本，不构建）。

最后输出第 7 条要求的表，并列出"我需要自己做的事"（例如 UAC、重载窗口、确认快捷键冲突）。
