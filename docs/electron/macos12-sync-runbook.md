# macOS 12 同步 Runbook

> 上游（官方 ZCode 仓库）发布新版本后，按本文把 `macos12` 分支同步到新版本并发布新的 macOS 12 安装包。
> 预期执行者是 AI 助手：本文假设执行者会代替用户完成推送、盯 CI、修复、打 tag、发布等全部操作。
> 产品边界、版本依据与验收标准见 [macos12-electron-43.md](macos12-electron-43.md)；本文只写操作。
> 所有验证结果必须如实报告；未执行的检查不能写成通过。

## 0. 执行边界（动手前必读）

- `main` 是上游镜像（由 sync bot 提交），禁止在 `main` 上做任何修改；所有改动只发生在 `macos12` 分支。
- `macos12` 分支上的版本钉、系统下限和同步剪贴板 API 是**刻意差异**，不是 bug。同步的含义是"在新代码上恢复这些差异"，不是"消除这些差异"。
- 用户本机是 macOS 12.7.6 Intel，没有 Node 24 / pnpm，无法本地安装依赖、构建或运行测试。本机只做静态检查（git diff、YAML 语法解析、文本检索）；一切构建与测试由 GitHub Actions 完成。`gh` CLI 已安装并登录（账号 `dadage456`）。
- tag 推送（`macos12-v*`）**不会也不应触发打包**：electron-builder 26 在 CI 检测到 git tag 且未显式传 `--publish` 时，会向 `publish` 配置的占位地址 `http://localhost:8081` 上传并失败。tag 只允许在"该提交的分支构建已全绿"之后推送；release 任务复用同一提交的分支产物。
- 不使用 `pnpm bootstrap`（submodule 步骤必然失败）、`ci:verify-electron-builder-mirror` 与 `build:native-search`（依赖内网地址）。
- 用户已授权 AI 执行全部操作；只有凭据缺失时才请求用户介入。

## 1. 同步前：确认目标版本（三件事全部确认后才动手）

### 1.1 目标 Electron = 43 系最新补丁

上游的 Electron 必然 ≥ 44（44.0 起 require macOS 13），所以每次都降级到 43 系最新补丁：

```bash
npm view electron versions --json | grep '"43\.'
```

### 1.2 `electron-to-chromium` 映射表必须包含该 43.x

否则 E2E 的 ChromeDriver 预检会得到 `undefined`：

```bash
curl -sS "https://unpkg.com/electron-to-chromium@<候选版本>/full-versions.js" | grep '"<electron 版本>"'
```

若最新表不含，用二分法找**包含它的最低版本**（先例：1.5.452 → 1.5.494），把根 `package.json` 的 override 与 `packages/desktop/package.json` 的直接声明**两处**一起换。

### 1.3 该版本 `BUILD.gn` 的 `mac_deployment_target` 仍是 12.0

```bash
curl -s "https://raw.githubusercontent.com/electron/electron/v<版本>/BUILD.gn" | grep mac_deployment_target
```

43 系补丁版本应恒为 12.0；若出现意外（比如某个 43.x 升到 13），改选更早的补丁并在规格文档记录。

## 2. 变基与六处冲突点

```bash
node scripts/check-workspace-freshness.mjs   # 基线检查
git switch main && git pull origin main
git switch macos12
git rebase main                              # 冲突集中在下表；也可用 merge
```

| # | 文件 | 差异内容 | 冲突时的处理 |
| --- | --- | --- | --- |
| 1 | `packages/desktop/package.json` + 根 `package.json` | `electron 43.x` 版本钉、`electron-to-chromium` 覆盖 | 换成本轮 1.1/1.2 选定的版本 |
| 2 | `pnpm-lock.yaml` | 两包的版本与 integrity | 按 §3 重做，不要手改结构 |
| 3 | `packages/desktop/electron-builder.config.js` | `mac.minimumSystemVersion: "12.0.0"` | 恢复，保留中文注释 |
| 4 | `packages/desktop/scripts/macos-update-manifest.mjs` | `MINIMUM_DARWIN_VERSION = "21.0.0"` | 恢复（macOS 12 = Darwin 21，不能填营销版本） |
| 5 | 剪贴板六个文件（见 §2.1） | Electron 44 异步 API → 43 同步 API | 在上游新代码上重新套用同一改法 |
| 6 | `packages/desktop/test/` 下的断言 | `43.x` / `"12.0.0"` / `"21.0.0"` | 恢复 |

`.github/workflows/macos12-build.yml` 上游没有对应物，一般无冲突；上游若更换 Node 大版本，检查工作流里 `common.gypi` 补丁的 sed 正则仍能匹配（见 §5 第 3 行）。

### 2.1 剪贴板差异的具体改法（Electron 43 = 同步 API）

44 用 `clipboard.read()/write([new ClipboardItem(...)])`（异步，返回 Promise），43 只有 `readImage()/writeImage()`（同步）。上游每次改这些文件后重新套用：

- `packages/desktop/src/main/pluginSandbox/host.ts`：图片复制 IPC 用
  `clipboard.writeImage(process.platform === "win32" ? nativeImage.createFromBitmap(cropped.toBitmap(), cropped.getSize()) : cropped)`，
  import `nativeImage`（不是 `ClipboardItem`）；同模块 `CONTRACT.md` 的剪贴板段落同步改写。
- `packages/desktop/scripts/gen-ui-fixture/presentation-checks.ts`：读回用 `clipboard.readImage()`，文本哨兵去掉 `await`。
- `packages/desktop/scripts/mcp-apps-host-fixture/main.ts`：`write` 模式用 `clipboard.readImage()`，保留尺寸与过期身份断言。
- `packages/desktop/test/e2e/ui-shell/panels/preview-pane-image-copy.test.ts`：`browser.electron.execute` 回调里用 `readImage()`。
- `packages/desktop/test/genUiPresentationClipboard.test.ts`：mock 改为 `readImage`，按同步语义写用例。

上游若新增其他 44-only API 调用点，CI 的 typecheck（用 43 的类型声明）会失败——这是**检测网**，见 §4。

## 3. lockfile 重做

不能在用户本机跑 pnpm。已验证的方法是对两个包做**计数断言的定向替换**（43.x 与 44.x 的依赖声明相同，替换后依赖图不变）：

```bash
# 取 registry integrity
curl -sS "https://registry.npmjs.org/electron/<版本>"        | grep -o '"integrity":"[^"]*"'
curl -sS "https://registry.npmjs.org/electron-to-chromium/<版本>" | grep -o '"integrity":"[^"]*"'
```

用 Node 脚本替换全部 `44.7.0`（或上游当时钉的版本）与 `1.5.45x` 字符串，替换前后计数必须相等，integrity 逐个换入；最后确认没有旧版本字符串残留。CI 的 `pnpm install --frozen-lockfile` 是兜底校验：若上游改过这两个包的依赖声明导致替换后不一致，CI 会失败——那时改用「加一个临时 workflow_dispatch 任务跑 `pnpm install` 并提交再生的 lockfile」。

## 4. 推送与 CI 验证（检测网）

```bash
git push --force-with-lease origin macos12
gh run watch <run-id> --repo dadage456/ZCode     # 或轮询 gh run view
gh run view <run-id> --repo dadage456/ZCode --log-failed   # 失败时看日志
gh run rerun <run-id> --repo dadage456/ZCode --failed      # 只重跑失败任务
```

CI 的四个检测层，每层回答一个问题：

| 检测层 | 回答的问题 |
| --- | --- |
| `pnpm typecheck`（43 的类型声明） | 上游新代码是否用了 44+ 才有的主进程 API？ |
| 工程测试（8 个相关文件） | 版本钉、两处下限、剪贴板夹具断言是否一致？ |
| Mach-O 下限审计 | 包内是否混入了部署目标高于 12.0 的二进制？ |
| 三方声明漂移 | 内嵌开源声明与实际打包版本是否一致？（仅报告，产出补丁产物） |

外加启动冒烟（macOS 15 上启动并存活）和剪贴板夹具（真实 Electron 走生产 IPC，尽力而为）。

## 5. 已知故障与处置（实战记录）

| 现象 | 根因 | 处置 |
| --- | --- | --- |
| `ERR_PNPM_ENOENT ... rename 'node_modules/.../_tmp_...'` | pnpm hoisted 链接器并发 rename 的偶发 flake | `gh run rerun <id> --failed`，通常一次即过 |
| `找不到头文件缓存 .../include/node/common.gypi` | pnpm side-effects 缓存随 store 恢复，跳过了全部安装脚本，node-gyp 没运行 | 工作流已是两段式自愈（先 rebuild 播种头文件再补丁重编）；确认该逻辑仍存在 |
| `sshcrypto.node minos 13.5` | Node 24 头文件 `common.gypi` **硬编码** `MACOSX_DEPLOYMENT_TARGET=13.5` 并 export 进 Makefile，压过环境变量 | 工作流已内置 sed 补丁 + 用 `node_modules/node-gyp/bin/node-gyp.js` 重建；上游换 Node 大版本时核对硬编码值仍在 sed 正则的匹配范围内 |
| 审计 `FAIL` 某个新二进制 | 新依赖的预编译件部署目标高于 12.0 | 先查能否源码重编（`node-gyp` + `-Dmacosx_deployment_target=12.0`，参照 ssh2 的做法）；确认没有纯 JS 回退前**不得**直接删二进制；实在无法重编才进 `MACOS12_FLOOR_ALLOWLIST` 并在提交说明里记录理由 |
| 声明漂移 `failure` | 内嵌声明仍写着旧版本 | 下载 `notices-drift-<sha>` 产物，`git apply` 后提交；漂移归零后下一轮不再有此产物 |
| release 任务报「没有成功的 package 运行」 | tag 先于分支构建变绿被推上去了 | 删 tag 重打：`git tag -d <tag> && git push origin :refs/tags/<tag>`，等分支构建绿后再推 tag |
| checks 里 typecheck 报 Electron API 不存在 | 上游新代码用了 44+ API | 按官方 43 文档改写为 43 等价形式；改不了的（新增的 44-only 能力）在规格文档记录为已知缺失，不要硬造兜底 |

## 6. 发布

```bash
# 仅在"该提交的分支构建全绿"后执行；版本号跟随上游
git tag macos12-v<上游版本号> && git push origin macos12-v<上游版本号>
```

release 任务自动：找到该 SHA 在 `macos12` 分支的成功运行 → 下载产物 → 创建/更新 GitHub Release（DMG、ZIP、blockmap、`latest-mac.yml`）。发布后核验 `gh release view <tag> --repo dadage456/ZCode` 的资产齐全。

## 7. 交付报告与用户本机验证

报告必须包含：CI 两个任务的结论、Mach-O 审计结果表、运行时身份（Electron / Chromium / Node）、两个尽力而为步骤的真实结论。

用户本机（macOS 12.7.6 Intel）验证清单，随每次发布附上：

```bash
xattr -dr com.apple.quarantine /Applications/ZCode.app
open /Applications/ZCode.app
```

1. 启动并登录；2. 新建任务能收到回复；3. 内置终端可用；4. 文件预览/Gen UI 复制图片并粘贴到别处；5. 「关于」页确认无升级提示。

## 8. 长期注意事项

- **Electron 43 的安全更新有截止日**：上游支持最近三个大版本，Electron 46 稳定后（约 2027 年初）43 停止回溯，43.x 最新补丁就此冻结。之后继续使用 = 接受无浏览器内核安全补丁，需用户明确知情。
- **macOS 12 已被 Apple EOL**，这是本分支存在的固有前提。
- **服务端强更门禁**：官方上调 `minimalVersion` 超过本包版本号时，本包启动会被要求升级。因此每轮上游发版都要及时跟上，不要积压多轮再同步。
- 预置文档工具（Python、x64 版 Pandoc）按 macOS 13 下限制作，在 12 上预计下载后运行检查报 `runtime` 错误；本分支不重建它们，规格文档已记录。
