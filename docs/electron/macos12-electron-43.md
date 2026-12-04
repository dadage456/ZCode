# Electron 43 / macOS 12 规格

## 目标与边界

`macos12` 分支让桌面安装包可以在 macOS 12 上运行。做法是把 Electron 从 44.7.0 降到 43.8.13：
Electron 44.0 起要求 macOS 13，38 到 43 的构建下限仍是 macOS 12。只调低打包下限无效，44 的二进制无法在 macOS 12 加载。

- 只产出未签名的 macOS x64 安装包。停留在 macOS 12 的机器都是 Intel。
- 自动更新关闭。安装包连接官方后端，启动强更门禁仍由服务端 `minimalVersion` 决定。
- 不改 Agent 协议、任务 schema 和 Windows / Linux 打包。`main` 保持上游镜像，不合并本分支。
- Electron 44 的行为见 [Electron 44 升级规格](electron-44-upgrade.md)；本文件只记录与它的差异。

## 版本与系统下限

| 项                 | 取值                                                                                              | 位置                                                     |
| ------------------ | ------------------------------------------------------------------------------------------------- | -------------------------------------------------------- |
| Electron           | 43.8.13（Chromium 150.0.7871.250，Node 24.22.3，ABI 148）                                          | `packages/desktop/package.json`                          |
| electron-to-chromium | 1.5.494。1.5.452 没有 43.8.x 的映射，E2E 的 ChromeDriver 预检会得到 undefined                     | `packages/desktop/package.json` 与根 `package.json` 覆盖 |
| 安装包下限         | `12.0.0`                                                                                          | `electron-builder.config.js` 的 `mac.minimumSystemVersion` |
| 更新清单下限       | Darwin `21.0.0`                                                                                   | `packages/desktop/scripts/macos-update-manifest.mjs`     |

版本唯一来源仍是 `packages/desktop/package.json`。

本分支的 `pnpm-lock.yaml` 不是由 pnpm 重新生成，而是对这两个包做了精确替换并换入 registry 的 integrity；
两个包在新旧版本下的依赖声明相同。`pnpm install --frozen-lockfile` 负责校验结果。

升回 Electron 44 时必须同时恢复：两个版本钉、两处下限和下一节的剪贴板写法。

## 剪贴板

Electron 43 的 `clipboard` 是同步 API，`writeImage` 和 `readImage` 直接返回结果；44 起改为返回 Promise 的
`read` 和 `write`，并移除了 `readImage` 和 `writeImage`。全仓只有图片复制依赖这组差异：

- Main 的插件沙箱图片复制 IPC 属于 `plugin-sandbox` 模块，使用同步 `clipboard.writeImage`，契约见该模块的 `CONTRACT.md`。
- Gen UI 原生夹具、MCP Apps Host 夹具和图片预览复制 E2E 使用同步 `clipboard.readImage` 读回。

文本复制的 `writeText` 和 `readText` 在 43 上同步返回，在 44 上返回 Promise。现有调用都带 `await`，两版通用。

## 构建

入口是 GitHub Actions 工作流 `.github/workflows/macos12-build.yml`。

```mermaid
sequenceDiagram
    participant U as 维护者
    participant B as checks / package（只读令牌）
    participant A as Actions 产物
    participant R as release（可写令牌）
    U->>B: push macos12
    B->>A: 上传 DMG 和 ZIP
    U->>R: push tag macos12-v*
    R->>R: 查找该提交在 macos12 上的成功运行
    R->>A: 下载产物
    R->>U: GitHub Release 附上安装包
```

tag 不触发打包：electron-builder 26 在 CI 上检测到 tag 且未显式传入 `--publish` 时，会按 `onTag` 向 `publish`
配置里的占位地址 `http://localhost:8081` 上传并失败。本分支不改上游的 `bundle.mjs`，tag 推送只运行发布任务，
复用分支上同一提交的成功产物。

构建环境约定：

- runner 为 `macos-15-intel`，Node 24.14.0，pnpm 10.33.2，与 `mise.toml` 一致。
- `ZCODE_ENV=production`。未设置时得到的是测试后端和 Preview 身份。
- 不设置 `ZCODE_AUTO_UPDATE`，自动更新保持关闭，见[桌面构建期可选能力](../desktop/build-time-optional-capabilities.md)。不设置 `ZCODE_ENABLE_MAC_SIGN`。
- 不使用 `pnpm bootstrap`、`ci:verify-electron-builder-mirror` 和 `build:native-search`，它们依赖内部仓库才有的 submodule 或内网地址。
- 构建任务只拿只读令牌，因为 `pnpm install` 会执行第三方安装脚本。只有不安装依赖的发布任务拿 `contents: write`。

## 验收

| 层          | 内容                                                                | 通过标准                                                   |
| ----------- | ------------------------------------------------------------------- | ---------------------------------------------------------- |
| 工程测试    | 版本钉、两处下限、剪贴板夹具相关的工程测试                          | 通过                                                       |
| 静态检查    | `pnpm typecheck`、`pnpm lint`、`pnpm architecture:check --changed --base origin/main` | 通过                                                |
| 运行时身份  | 用 `ELECTRON_RUN_AS_NODE` 运行包内主程序                            | Electron 43.8.13、Node 24.22.3、Chrome 150.0.7871.250      |
| 系统下限    | `ZCode.app` 与 Electron Framework 的 Info.plist，以及包内每个 Mach-O 的 `minos` | 全部不高于 12.0.0                            |
| 启动冒烟    | 在 runner 上启动安装后的 App                                        | 主进程与辅助进程存活                                       |
| 剪贴板      | `mcp-apps-host-e2e.mjs --storage-only` 经生产 IPC 复制图片并读回    | 尽力而为，结论如实记录                                     |
| macOS 12 真机 | 启动、登录、发消息、终端、复制图片                                 | 由使用者确认                                               |

GitHub 没有 macOS 12 的 runner。CI 能证明的是安装包在 macOS 15 上构建并启动成功，且包内所有二进制的下限不高于
12.0；在 macOS 12 上的实际运行必须在真机上确认。

## 已知限制

- 预置文档工具：Python 和 x64 版 Pandoc 的 macOS 资源按 13.0 下限制作，见 `docs/preinstalled-tools/python.md` 和
  `pandoc.md`。运行时没有按系统版本拦截或回退的逻辑，预计在 macOS 12 上下载后运行检查报 `runtime` 错误。
  qpdf 和 Poppler 不受影响。本分支不重建这些资源。
- 启动强更门禁只比较应用版本和服务端 `minimalVersion`。服务端最低版本高于本包版本时，本包会被要求升级。
- 未签名：系统通知可能不可用；首次启动可能出现钥匙串授权提示；安装后需执行 `xattr -dr com.apple.quarantine`。
- 截至 2026-12-02，上游最新稳定版是 45.6.0，Electron 43 仍在支持窗口内；Electron 46 正式发布后不再收到安全更新。
- Computer Use 在开源仓库里是占位包，与本次改动无关。

## 与上游同步

上游发新版后的同步操作按 [macos12-sync-runbook.md](macos12-sync-runbook.md) 执行，要点：变基到新 `main` 后，
预期冲突只在这些位置——`packages/desktop/package.json` 与根 `package.json` 里的两个版本钉、`pnpm-lock.yaml`、
`electron-builder.config.js` 的安装包下限、`macos-update-manifest.mjs` 的 Darwin 下限、`host.ts` 与两个夹具
的剪贴板写法，以及对应的测试断言。

处理顺序：

1. 先保留上游的新代码，再逐处恢复 43 的写法。
2. lockfile 用「计数断言的定向替换 + registry integrity」重做（本机没有 pnpm，无法重新生成），
   由 CI 的 `pnpm install --frozen-lockfile` 兜底校验。
3. 目标 Electron 恒为 43 系最新补丁；若上游大幅升级依赖，先按 runbook §1 确认 43.x 的
   `BUILD.gn` 下限与 `electron-to-chromium` 映射，再决定继续跟进还是停在当前基线。
