# 磐石 IDE

基于 [基石语言（jishi）](https://github.com/benxiaoniao/JISHI) 编写的桌面 IDE，面向基石语言与嵌入式语言「砾」双语言开发：Monaco 编辑区 + 本地 RPC 单进程宿主 + 通用 LSP 客户端 + 嵌入式工具链编排。

> 当前公开版本：**0.1.1**（适配基石语言 0.4.1）。仓库 `docs/` 里保留了 2026-11 ～ 2026-12 的内部迭代记录（M0～M7，内部版本号曾到 0.7.0），公开版本号从 0.1.0 起重新起算。

## 功能一览

- **编辑**：Monaco 工作台、基石语言语法高亮 / 补全 / 悬停 / 跳转 / 重命名 / 代码动作、多标签、命令面板（Ctrl+Shift+P）、快速找文件（Ctrl+P）、Diff 审阅面板
- **语言服务**：通用 LSP 客户端（stdio 分帧直连），按本机装了的语言服务自动启用；内置 `jishi`，Rust / Python / TypeScript / JavaScript / JSON / C/C++ / Go 等按需探测
- **调试**：DAP 调试（断点、单步、调用栈、变量、求值、调试控制台）
- **运行 / 测试**：F5 运行、F6 调试，测试面板，静态检查诊断进「问题」面板
- **嵌入式（砾）**：板卡注册表（STM32F103 / GD32F407 / ESP32-C3）、环境体检、探测板子、构建固件、烧录、串口监视、驱动状态
- **AI 助手**：流式对话（OpenAI 兼容端点）、语言卡上下文 / 语言卡切换、逐块 diff 审阅并应用
- **插件体系**：子进程形态插件（清单 + 命令 + JSON 回执）
- **工程体验**：欢迎页（新建文件 / 最近打开 / 示例库 / 文档站 / 命令面板）、文件树自动刷新、窗口几何记忆、应用图标、文档站（docs/*.md → 静态站）

## 安装（Windows x64）

1. 安装基石语言 0.4.1 及以上（默认装到 `C:\Program Files\基石`；`启动.cmd` 会按 PATH、`%ProgramFiles%\基石\bin`、`%JISHI_HOME%` 依次找 `jishi.exe`）
2. 前往 [Releases](../../releases) 下载：
   - **安装版** `PanshiIDE-<版本>-windows-x64-setup.exe`（自解压安装器，双击安装）
   - 或免安装版 `PanshiIDE-<版本>-windows-x64.zip`（解压后双击 `启动.cmd`）
3. 设置页可一键**文件关联** `.jsh`、**检查更新**（读取仓库根 `update.json`，下载后核对 sha256）；欢迎页有「环境体检」摘要条（基石语言 / WebView2 / 语言服务 / 板卡数量）

环境要求：Windows 10 1803+ / Windows 11（自带 WebView2 运行时）；Rust / Python 等外部语言服务是可选的，没装不影响使用。

## 从源码运行

```powershell
# 以仓库根为当前目录
jishi src/主程序.jsh [工作区目录] [--无窗口] [--端口 N] [--停文件 路径]
```

不带参数时默认窗口模式；`--无窗口` 只起 HTTP/RPC 服务（用于脚本化 / 测试）。

## 测试

```powershell
jishi 测试 tests                      # 6 个宿主侧测试文件
node tests/前端_diff_test.js          # 前端 diff 引擎（20 条）
node tests/前端_diff_面板_test.js     # 前端 diff 面板（16 条）
jishi 源码静态检查 src/主程序.jsh --json
```

## 目录结构

```
磐石 IDE/
├── src/主程序.jsh       # 单文件宿主（HTTP/RPC、LSP/DAP 客户端、构建、AI、插件、打包…）
├── web/                 # 前端：index.html / app.js / style.css / 基石语法.js / Monaco(vs/) / icon.png
├── boards/              # 板卡定义（stm32f103c8t6 / gd32f407 / esp32c3）
├── languages/           # 语言服务登记表
├── plugins/             # 插件示例与清单
├── examples/            # 基石样例 + 砾示例（欢迎页示例库的来源）
├── helpers/             # 变通辅助脚本
├── tests/               # *_test.jsh 与前端 node 测试
├── verify036/           # 语言问题最小复现
├── docs/                # 路径图、语言问题与期望、性能实录、语言卡副本、文档站输出
├── 包.json              # 包清单（版本 / 入口 / 基石版本）
└── 启动.cmd             # Windows 启动脚本（调用 jishi 起宿主）
```

## 文档

- [docs/0.1.1-路径图.md](docs/0.1.1-路径图.md) —— 0.1.1 路径图与进度回写
- [docs/路径图.md](docs/路径图.md) —— 产品定位、架构、M0～M7 里程碑与实测记录
- [docs/语言问题与期望.md](docs/语言问题与期望.md) —— 开发过程中记下的基石语言问题与性能期望（含 0.4.1 复核）
- [docs/性能实录.md](docs/性能实录.md) —— 性能基线与前后对比
- [docs/语言卡-0.4.1.md](docs/语言卡-0.4.1.md) —— 基石语言 0.4.1 语言卡清洗副本
- [update.json](update.json) —— 应用内「检查更新」读取的更新清单

## 许可证

[MIT](LICENSE) © 2026 陈柏林