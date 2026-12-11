# 08 · 自动更新（技术方案）

> 状态：**已确认，随 v2.0.0 实施**（代码完成，待三平台实测）
>
> 目标版本：v2.0.0（2.0.0 是首个带更新能力的版本；1.0.0 已发布但不含更新能力）
>
> 关联：`docs/05-roadmap.md` M4「自动更新」、`docs/04-ui-ux-design.md` §2 侧边栏
>
> 需求来源：2026-11-03 口头需求（自动检查 + 双手动入口 + 更新弹窗）

---

## 0. 结论先行

| 项 | 结论 |
|---|---|
| 更新机制 | Tauri 官方 `tauri-plugin-updater` + GitHub Releases 上的静态清单 `latest.json` |
| 更新源 | `https://github.com/Jeysin/tree-todo/releases/latest/download/latest.json`（仓库已确认 public） |
| 完整性 | Ed25519 签名，**强制校验**，签名不通过一律不安装 |
| 三条入口 | 启动自动检查 / 自绘标题栏「帮助 → 检查更新…」（Windows / Linux）/ macOS 系统菜单，共用同一个 store 与弹窗 |
| 安装体验 | 弹窗内展示版本号 + 版本介绍，点「立即更新」→ 下载（带进度）→ 安装 → 自动重启 |
| 主要前置条件 | ① 生成并保管签名密钥；② CI 注入密钥并产出 `latest.json`；③ macOS 本期不签名，安装降级为打开下载页（见 §12 D1） |
| 预估工作量 | 3–3.5 人日（不含 Apple 开发者账号申请与公证等待） |

**一句话架构**：GitHub Release 里放一份带签名的 `latest.json` → 应用启动/手动触发时拉取并比对版本 → 有新版弹窗 → 用户确认后插件下载安装包、验签、调用系统安装器 → 重启。

> 说明：需求里说「检查 GitHub 仓库是否有新版本」，实现上**不轮询 GitHub API**，而是读取随每个 Release 发布的静态清单 `latest.json`。这是 Tauri 官方机制：无 API 限流、无需解析 Release、自带平台匹配与签名校验，效果与「检查仓库有没有新版本」一致。

---

## 1. 需求拆解与验收口径

| ID | 需求 | 验收口径 |
|---|---|---|
| R1 | 自动检查新版本 | 正式包每次启动后自动检查一次；有新版本弹窗；无新版本**不打扰**；检查失败静默 |
| R2 | 更新弹窗内容 | 必须展示「当前版本 → 最新版本」与版本介绍（release notes），介绍可滚动 |
| R3 | 一键下载安装 | 弹窗主按钮触发下载（有百分比进度）→ 安装 → 自动重启；失败可重试且不破坏现有安装 |
| R4 | 版本号入口 | 自绘标题栏「帮助 → 关于 Tree Todo」显示当前版本号；「帮助 → 检查更新…」触发手动检查；有更新弹窗，无更新 toast「已是最新版本」 |
| R5 | 菜单入口 | 自绘标题栏「帮助」菜单 / macOS 系统菜单中的「检查更新…」行为与 R4 完全一致（同一条代码路径） |
| R6 | 无更新提示 | 两个手动入口均给出「已是最新版本」的明确反馈；自动检查保持静默 |
| R7 | 跳过指定版本 | 弹窗提供「跳过此版本」；跳过后该版本的自动检查不再弹窗，重启后仍生效；发布更高版本时恢复提醒；手动检查仍可打开弹窗 |

---

## 2. 技术选型

### 2.1 为什么用 `tauri-plugin-updater`

| 方案 | 结论 |
|---|---|
| 官方 updater 插件 | ✅ 采用。跨平台安装器调用、Ed25519 验签、进度事件、版本比较全部现成 |
| 自己调 GitHub API + 下载 + 安装 | ❌ 需要处理 API 限流、资产匹配、平台差异（NSIS / .app 替换）、签名校验，全是坑 |
| 第三方更新服务（CrabNebula 等） | ❌ 引入外部依赖与费用，当前分发量用不上 |

### 2.2 更新源与清单

- 每个 Release 附带一个 `latest.json`（Tauri 静态清单格式），地址固定为 `releases/latest/download/latest.json`。
- GitHub 的 `releases/latest` 只指向**最新正式版**（draft / prerelease 不计入），正好符合「有新版本才提示」。
- 清单里同时列出 macOS 两个架构键、Windows 键与 Linux 键：

```json
{
  "version": "2.1.0",
  "notes": "本次更新：\n- 支持自动更新\n- 修复……",
  "pub_date": "2026-11-10T12:00:00Z",
  "platforms": {
    "darwin-aarch64": { "signature": "…", "url": "https://github.com/…/Tree.Todo.app.tar.gz" },
    "darwin-x86_64":  { "signature": "…", "url": "https://github.com/…/Tree.Todo.app.tar.gz" },
    "windows-x86_64": { "signature": "…", "url": "https://github.com/…/Tree.Todo_2.1.0_x64-setup.exe" },
    "linux-x86_64":   { "signature": "…", "url": "https://github.com/…/Tree.Todo_2.1.0_amd64.AppImage" }
  }
}
```

> ⚠️ 四个已确认的坑：
> 1. **没有 `darwin-universal` 这个键**。Tauri 只认 `OS-ARCH`（`darwin-aarch64` / `darwin-x86_64` / `windows-x86_64` …）。本项目 macOS 出的是 universal 包，必须让两个 darwin 键指向**同一个** `.app.tar.gz`，否则 Intel 机器会静默判定「无更新」。
> 2. macOS 的更新资产是 `.app.tar.gz`，不是 `.dmg`；Windows 用 NSIS 的 `-setup.exe`；Linux 用 `.AppImage`。
> 3. Tauri 会**先校验整份清单**再比对版本，任一平台条目签名/URL 缺失都会导致所有人检查失败。清单必须由脚本生成，不能手写。
> 4. Linux 只写一个 `linux-x86_64` 键即可：Tauri 2.14 会先找 `linux-x86_64-{deb,rpm,appimage}`，找不到再回落到 `linux-x86_64`。三种安装形态都能收到「有新版本」，但 `.deb` / `.rpm` 不做应用内替换（见 §6.7）。

### 2.3 签名（不可关闭）

- 本地生成一次密钥对：公钥写进 `tauri.conf.json`；私钥不进仓库、不进构建产物，仅在签名环节注入。
- **私钥不可重建、不可轮换**：丢失后已安装用户将永远无法再收到更新（只能手动重装），须自行妥善保管。
- 签名校验失败时插件直接报错，我们的 UI 提示「安装包校验失败，已取消更新」。

---

## 3. 总体架构与数据流

```
                 ┌──────────────────────── GitHub Release ────────────────────────┐
                 │  latest.json（版本 / notes / 各平台 url + signature）           │
                 │  Tree.Todo.app.tar.gz(.sig)   Tree.Todo_x.y.z_x64-setup.exe(.sig)│
                 └───────────────────────────────┬────────────────────────────────┘
                                                 │ HTTPS
┌──────────────────────── 应用进程 ────────────────┼────────────────────────────────┐
│                                                 ▼                                │
│  入口 A 启动后 3s ─┐                    tauri-plugin-updater                      │
│  入口 B 版本号点击 ─┼──► updateStore ──► check() ──► 有更新 ──► UpdateDialog       │
│  入口 C 菜单项 ────┘        │                              │                    │
│                             │                              ▼                    │
│                             │                    downloadAndInstall()           │
│                             │                     ├─ Started / Progress 事件    │
│                             │                     ├─ 验签 + 调用系统安装器       │
│                             │                     └─ Windows 安装时自动退出      │
│                             └── 无更新 → toast「已是最新版本」（仅手动态）        │
│                                                                                 │
│  安装完成后：macOS 调 relaunch() 重启；Windows 由安装器接管，重启即新版本          │
└─────────────────────────────────────────────────────────────────────────────────┘
```

关键点：**检查与安装逻辑放前端插件层**（`src/ipc/update.ts` 封装），Rust 侧只做插件注册与菜单事件。理由：整个流程由 UI 驱动，插件 JS API 已完整覆盖；Rust 再包一层只会多一套事件与状态同步。数据层（SQLite / 文档 / 回收站）完全不参与更新。

---

## 4. 配置与依赖改动

### 4.1 `src-tauri/tauri.conf.json`

```jsonc
{
  "bundle": {
    "createUpdaterArtifacts": true          // 新增：产出 .app.tar.gz/.exe 与 .sig
  },
  "plugins": {
    "updater": {
      "pubkey": "<tauri signer generate 输出的公钥>",
      "endpoints": [
        "https://github.com/Jeysin/tree-todo/releases/latest/download/latest.json"
      ],
      "windows": { "installMode": "passive" }   // 默认值，显式写出便于 review
    }
  }
}
```

- `installMode: "passive"`：Windows 更新时显示系统进度条、无需用户点击，符合「点一下自动装完」。
- 本地影响：`createUpdaterArtifacts: true` 后，`pnpm tauri build` 需要 `TAURI_SIGNING_PRIVATE_KEY`；只写前端用 `pnpm build`，本地调试用 `pnpm tauri dev`，均不受影响。无密钥时可用 `pnpm tauri build --no-bundle`。

### 4.2 依赖

```toml
# src-tauri/Cargo.toml
tauri-plugin-updater = "2"
tauri-plugin-process = "2"      # relaunch()
```

```bash
pnpm add @tauri-apps/plugin-updater @tauri-apps/plugin-process
```

### 4.3 权限 `src-tauri/capabilities/default.json`

```json
{
  "permissions": ["core:default", "dialog:default", "updater:default", "process:allow-restart"]
}
```

> 同时把该文件的 `description` 从「无任何插件权限」改为实际描述，避免误导。

### 4.4 签名密钥（一次性，人工执行）

私钥路径由执行者自行决定，不要写进仓库或文档；下面的变量只是示例：

```bash
pnpm tauri signer generate -w "$SIGNING_KEY_PATH"
# 公钥 → 粘贴进 tauri.conf.json 的 plugins.updater.pubkey
# 私钥 → 在签名环节通过 TAURI_SIGNING_PRIVATE_KEY 注入；
#        若生成时设置了口令，另配 TAURI_SIGNING_PRIVATE_KEY_PASSWORD
```

> 私钥不可重建、不可轮换：一旦丢失，已安装用户将无法再收到更新。请按自己的密钥管理流程妥善保管，不要放进仓库、构建产物或任何会被分发的目录。

---

## 5. Rust 侧改动（`src-tauri/src/lib.rs`）

1. 注册插件：

```rust
tauri::Builder::default()
    .plugin(tauri_plugin_dialog::init())
    .plugin(tauri_plugin_updater::Builder::new().build())
    .plugin(tauri_plugin_process::init())
```

2. 新增菜单常量与菜单项：

```rust
const MENU_CHECK_UPDATE: &str = "check_update";
```

在 `install_menu` 里（现有 `File` 菜单逻辑之后；Windows / Linux 已不安装窗口内原生菜单，改用自绘标题栏「帮助」菜单）：

- **macOS**：取 `menu.items()?` 的第一个 `Submenu`（系统应用菜单，标题即产品名），把「检查更新…」插到索引 1（「关于 Tree Todo」之后、第一条分隔线之前）。
- **Windows / Linux**：不安装原生菜单；自绘标题栏「帮助」菜单直接提供「检查更新…」，版本号在「关于 Tree Todo」弹窗中显示。
  - 备选：保留 Windows 原生菜单并插入 Help 首项；实测会与自绘顶栏争夺空间、背景不一致，已弃用。见 §12 D2。

```rust
let check = MenuItem::with_id(app, MENU_CHECK_UPDATE, "检查更新…", true, None::<&str>)?;
// macOS: app_menu.insert(&check, 1)?;
// Windows: help_menu.insert(&check, 0)?;
```

3. 事件分发（现有 `on_menu_event` 加一个分支）：

```rust
MENU_CHECK_UPDATE => { let _ = app.emit("menu:check-update", ()); }
```

4. 不新增任何 Tauri command，不动 `commands/`、`propagate.rs`、`db/`。

---

## 6. 前端改动

### 6.1 `src/ipc/update.ts`（新增，唯一插件出口）

按项目约定（组件禁止裸调插件/`invoke`），把插件 API 包成带类型的函数，并持有 `Update` 句柄：

```ts
export interface UpdateInfo {
  version: string;          // 最新版本
  currentVersion: string;   // 当前版本
  notes: string;            // 版本介绍
  date?: string;            // pub_date
}

export const updaterIpc = {
  /** 检查更新；无更新返回 null。timeout 15s。 */
  check: (): Promise<UpdateInfo | null>;
  /** 下载并安装已检查到的版本；cb 汇报进度。 */
  install: (cb: (p: { downloaded: number; total: number | null }) => void): Promise<void>;
  /** 重启应用（Windows 安装时会先被系统退出，不会走到这里）。 */
  relaunch: (): Promise<void>;
};
```

实现要点：

- 模块级变量 `pendingUpdate` 保存 `check()` 返回的 `Update`，`install()` 复用；`install` 前若为空则抛错（防止状态错位）。
- `check()` 捕获 `{ timeout: 15000 }`；`install()` 不设超时。
- 只在 `import.meta.env.PROD` 下允许调用；dev 直接返回 `null`（避免 `tauri dev` 里出现无法安装的假更新）。

### 6.2 `src/stores/updateStore.ts`（新增，Zustand）

```ts
type Phase = 'idle' | 'checking' | 'available' | 'downloading' | 'installing' | 'error';

interface UpdateState {
  phase: Phase;
  info: UpdateInfo | null;
  progress: { downloaded: number; total: number | null };
  error: string | null;
  dialogOpen: boolean;
  dismissed: boolean;            // 本次会话已忽略，自动检查不再弹
  skippedVersion: string | null; // 「跳过此版本」，localStorage 持久化
  appVersion: string;            // 打开弹窗时展示「当前版本」

  check(opts: { manual: boolean }): Promise<void>;
  install(): Promise<void>;
  openDialog(): void;
  closeDialog(): void;
  skipVersion(): void;
}
```

状态机：

```
idle ──check()──► checking ──null──► idle            （manual 时 toast「已是最新版本」）
                     │
                     └──有更新──► available ──install()──► downloading ──完成──► installing ──► 重启
                                      │                        │
                                      └── closeDialog ──► available（dismissed=true）       └── 失败 ──► error ──重试──┘
```

行为约定：

| 场景 | 行为 |
|---|---|
| 重复触发检查（自动 + 手动撞车） | store 内 `checking` 复用同一个 Promise，不重复请求 |
| 已发现更新后再次点版本号 / 菜单 | 不重新联网，直接重开弹窗 |
| 下载中关闭弹窗 | 下载继续；再次点入口重开弹窗并显示实时进度（插件不支持取消下载，按钮置灰说明） |
| 手动检查失败 | `phase='idle'` + toast「检查更新失败，请检查网络后重试」（不弹窗） |
| 自动检查失败 | 完全静默（仅 console），不写 toast、不弹窗 |
| 当前版本 ≥ 清单版本 | 视为无更新（插件默认不降级） |
| 发现的是已跳过的版本 | 自动检查不弹窗、不 toast；手动检查仍打开弹窗 |
| 发现比已跳过版本更高的版本 | 正常弹窗提醒（跳过只针对单个版本号） |

「跳过此版本」写入 `localStorage['tree-todo.update.skipped-version']`，跨重启生效；只抑制自动弹窗，不改变「稍后」的本次会话语义。

无更新提示复用现有 `useTodoStore.getState().showToast('已是最新版本')`，不新造 toast。

### 6.3 `src/components/UpdateDialog.tsx`（新增）

结构：

```
┌─────────────────────────────────────────┐
│ 发现新版本                          ✕  │  ← 头部 44px
├─────────────────────────────────────────┤
│ v2.0.0  →  v2.1.0                       │  ← 当前 muted / 新版 accent 加粗
│ ┌─────────────────────────────────────┐ │
│ │ 版本介绍（release notes）            │ │  ← max-h 220px，可滚动
│ │ - 支持自动更新                       │ │     bg-base + border
│ │ - 修复……                             │ │     whitespace-pre-wrap
│ └─────────────────────────────────────┘ │
│ ▓▓▓▓▓▓░░░░░░░░  正在下载 42% · 3.2/7.6MB │  ← 仅 downloading 显示
├─────────────────────────────────────────┤
│                        稍后   立即更新  │
└─────────────────────────────────────────┘
```

- 遮罩：`fixed inset-0 z-[60] bg-black/45 flex items-center justify-center`；面板 `w-[460px] rounded-xl border border-border bg-elevated shadow-2xl`。
- 颜色全部走 token（`bg-elevated` / `border-border` / `text-muted` / `text-accent`），不硬编码。
- 版本介绍按轻量纯文本渲染（不做完整 markdown）：`- ` 变圆点列表、`###` 标题变加粗行、`**` 去星号；**不引入 markdown 依赖**。可用语法与写作约束见 §7.4。
- 按钮态：
  - `available`：`跳过此版本`（左侧弱化文字按钮，持久化跳过该版本）+ `稍后` + `立即更新`（主按钮 accent）
  - macOS / Linux：主按钮改为「前往下载」，点击打开 GitHub Releases 下载页，不做应用内安装
  - `downloading`：主按钮变「下载中…」禁用，显示进度条与百分比
  - `installing`：显示「正在安装，应用即将重启…」，禁用关闭
  - `error`：显示「更新失败：{原因}」+ `重试` + `打开下载页`
- 若当前有 `running` 的执行任务，正文顶部加一行 warning：「有 N 个任务正在执行，更新会重启应用；执行记录会保留」。
- 可访问性：`role="dialog" aria-modal="true"`，`Esc` 关闭（installing 除外），打开时焦点落在主按钮。

### 6.4 自绘标题栏「帮助」菜单（`src/components/TitleBar.tsx`）

检查更新入口位于自绘标题栏的「帮助」菜单；版本号放在「关于 Tree Todo」弹窗里，不再放在侧栏品牌区（v2.2 已移除侧栏品牌区，避免与标题栏品牌重复）：

```tsx
{
  key: 'check-update',
  label: t('检查更新…'),
  onSelect: () => void checkUpdate({ manual: true }),
}
```

- 版本号在 `AboutDialog` 中展示，菜单项保持单行文案。
- 检查中：`RefreshCw` 旋转。
- 点击后无更新 → toast；有更新 → 弹窗。

### 6.5 `src/App.tsx`

1. 启动自动检查（等首屏 `loaded` 后再触发，避免和首屏加载抢带宽）：

```tsx
useEffect(() => {
  if (!loaded || !import.meta.env.PROD) return;
  const t = setTimeout(() => void useUpdateStore.getState().check({ manual: false }), 3000);
  return () => clearTimeout(t);
}, [loaded]);
```

2. 监听 macOS 系统菜单事件（Windows / Linux 由自绘标题栏菜单直接调用 store）：

```tsx
listen('menu:check-update', () => void useUpdateStore.getState().check({ manual: true }))
```

3. 挂载 `<UpdateDialog />`（放在 `<ToastContainer />` 同级）。

**自动弹窗不打断输入**：若 3s 到点时焦点在 `input/textarea/contenteditable`（用户正在改节点），每 15s 重试、最多 6 次（约 1.5 分钟）再弹；期间若用户主动从帮助菜单检查，立即走手动流程。

### 6.6 版本号展示来源

- 当前版本继续用 `getVersion()`（读 `tauri.conf.json` 的 `version`），不新增 IPC。
- `updateStore.appVersion` 在首次挂载时取一次，弹窗里的「当前版本」用它。

### 6.7 Linux 降级（v2.1.0）

- Linux 仍执行 `check()`：清单里的 `linux-x86_64` 让 AppImage / deb / rpm 三种安装形态都能发现新版本。
- 主按钮固定「前往下载」，`install()` 直接调用 `openDownloadPage()`，不调用 `downloadAndInstall()`：`.deb` 装在 root 拥有的 `/usr/bin`，`.rpm` 由包管理器维护，原地替换会破坏 dpkg / rpm 数据库；AppImage 虽可自更新，但本期统一口径，避免两套安装分支。
- 「有 N 个任务正在执行，更新会重启应用」提示只对 Windows 应用内更新展示。

---

## 7. 发布流水线改造（`.github/workflows/release.yml`）

### 7.1 现状

- 已有 tag 触发、macOS universal + Windows x64 + Linux x64 三 job、`tauri-action@v1`。
- 当前显式 `uploadUpdaterJson: false`，且注释写明「未接入自动更新」→ 本次要改。

### 7.2 改动点

1. 三个 build job 共用环境变量：

```yaml
env:
  TAURI_SIGNING_PRIVATE_KEY: ${{ secrets.TAURI_SIGNING_PRIVATE_KEY }}
  TAURI_SIGNING_PRIVATE_KEY_PASSWORD: ${{ secrets.TAURI_SIGNING_PRIVATE_KEY_PASSWORD }}
```

2. `tauri-action` 保持 `uploadUpdaterJson: false`（清单由独立 job 生成，见下），`releaseBody` 暂用现有模板；正文与 `notes` 由 `publish-manifest` job 统一改写，避免两个矩阵 job 跨平台处理多行文本。

3. 新增 `publish-manifest` job（在 build 之后，仅 tag 触发）：

```yaml
publish-manifest:
  needs: build
  if: startsWith(github.ref, 'refs/tags/')
  runs-on: ubuntu-latest
  permissions: { contents: write }
  steps:
    - uses: actions/checkout@v5
    - name: Sync release notes
      run: gh release edit "$TAG" --notes-file "release-notes/$TAG.md"
      env: { GH_TOKEN: ${{ secrets.GITHUB_TOKEN }}, TAG: ${{ github.ref_name }} }
    - run: node scripts/updater-manifest.mjs
      env: { GH_TOKEN: ${{ secrets.GITHUB_TOKEN }}, TAG: ${{ github.ref_name }} }
    - run: gh release upload "$TAG" latest.json --clobber
      env: { GH_TOKEN: ${{ secrets.GITHUB_TOKEN }}, TAG: ${{ github.ref_name }} }
```

### 7.3 `scripts/updater-manifest.mjs`（新增）

不做「猜文件名」，一切以 GitHub API 返回的真实资产为准：

1. 校验 `TAG` 去掉 `v` 后 === `tauri.conf.json.version`，不一致直接失败（防止发错版本）。
2. `gh release view $TAG --json assets,body,publishedAt`。
3. 在资产中定位：
   - macOS：`*.app.tar.gz` 与其 `.sig`
   - Windows：`*-setup.exe` 与其 `.sig`
   - Linux：`*.AppImage` 与其 `.sig`
   - 缺任一 → 报错退出（宁可不发，也不发一份坏清单）
4. 读取 `.sig` 文件内容作为 `signature`。
5. 生成 `latest.json`：`darwin-aarch64` 与 `darwin-x86_64` **都指向同一个** `*.app.tar.gz`；`windows-x86_64` 指向 `-setup.exe`；`linux-x86_64` 指向 `*.AppImage`；`notes` 取 `release-notes/vX.Y.Z.md` 正文，`pub_date` 取 `publishedAt`。
6. 只写出 `latest.json`；上传由 workflow 的下一个 step 完成（脚本保持纯函数、可本地重跑）。

### 7.4 版本介绍（release notes）来源与格式

新增 `release-notes/vX.Y.Z.md`（面向用户），作为：

- GitHub Release 正文（`publish-manifest` job 用 `gh release edit --notes-file` 覆盖掉构建时的占位正文）
- Gitee Release 正文（`scripts/gitee-release.mjs` 读取同一份文件）
- `latest.json` 的 `notes`（更新弹窗展示）

完整的开发明细仍写 `CHANGELOG.md`；release notes 只写用户能感知的变化。CI 在文件缺失或为空时失败，避免弹窗里出现空介绍。

**固定结构**

第一行固定为 `Tree Todo <版本号> · <一句话主题>`，主题写 2–4 个本版最值得说的关键词，用「、」连接。正文按下列五类分段，分类标题统一用 `###`，顺序固定：

| 分类 | 写什么 | 是否必填 |
|---|---|---|
| 新增功能 | 这次新增、用户能直接使用的能力 | 有新增就写 |
| 体验优化 | 已有功能更好用、更快、更顺手的改动 | 有优化就写 |
| 问题修复 | 用户能感知到的问题被修掉 | 有修复就写 |
| 其他改动 | 零散但用户能感知的调整（入口移除、默认值变化、行为变更等） | 可选 |
| 升级提示 | 平台差异、安装方式、数据兼容性 | 可选 |

写作约束：

- 空分类直接删掉，不留空标题；也不要为了凑分类硬塞。
- 同一分类内按重要性排序，最影响使用的排最前。
- 一条只说一件事，尽量一行；实现细节（表结构、函数、CI job、依赖版本）留在 `CHANGELOG.md`。
- 修复条目写用户看到的症状（如「重启后主题回到跟随系统」），不写根因分析。
- 「升级提示」只写升级前必须知道的事：Windows 应用内更新、macOS 首次打开被拦截、Linux 安装命令、是否需要迁移数据等。
- 整篇建议不超过 15 条；每个分类 1–5 条。弹窗内可滚动，但别让人翻太久。

**渲染约束**

同一份文本同时给 GitHub / Gitee 页面和更新弹窗使用。弹窗是轻量纯文本渲染（`src/components/UpdateDialog.tsx` 的 `ReleaseNotes`），只识别三种语法：

- `### 分类标题`：渲染为加粗行
- `- 列表项`：渲染为圆点列表
- `**强调**`：弹窗里去掉星号，GitHub / Gitee 上渲染为加粗

不要使用表格、链接、引用块（`>`）、嵌套列表、水平线（`---`）——这些在弹窗里会原样显示成符号，破坏排版。

**模板**

```md
Tree Todo X.Y.Z · 主题关键词

### 新增功能

- 用户能直接使用的新能力

### 体验优化

- 已有功能哪里更好用了

### 问题修复

- 修掉了什么用户可感知的问题

### 其他改动

- 零散但用户能感知的调整（没有就删掉本节）

### 升级提示

- 升级前必须知道的事（没有就删掉本节）
```

完整示例见 `release-notes/v2.1.0.md`、`release-notes/v2.2.0.md`；v2.0.0 及更早的发布说明保留旧格式，不再回改。

### 7.5 发布 SOP

1. 改 `tauri.conf.json` / `package.json` / `Cargo.toml` 版本号（三处一致）。
2. 写 `CHANGELOG.md` 与 `release-notes/vX.Y.Z.md`（后者按 §7.4 的分类格式）。
3. `git tag vX.Y.Z && git push origin vX.Y.Z`。
4. CI 出包 → 生成 `latest.json` → 挂到 Release。
5. 用旧版本安装包实测一次升级（§10.2 U-08）。

> **迁移注意**：v1.0.0 已发布但不含 updater，收不到任何推送。2.0.0 发布后，1.0.0 用户需**手动安装一次**；从 2.0.0 起才进入「自动检查 + 一键升级」的链路。README 与 Release 正文要写清这一点。

---

## 8. 异常与边界

| # | 场景 | 期望行为 |
|---|---|---|
| E1 | 无网络 / GitHub 5xx / 超时 | 自动：静默；手动：toast「检查更新失败，请检查网络后重试」 |
| E2 | `latest.json` 404（首个带更新能力的版本尚未发布） | 视为检查失败，不误报「已是最新」 |
| E3 | 清单中缺当前平台键 | 插件判定无更新；由 §7.3 的生成校验兜底，避免发出去 |
| E4 | 签名校验失败 / 安装包损坏 | 不安装，弹窗提示「安装包校验失败，已取消更新」，保留旧版本 |
| E5 | 下载中用户关弹窗 | 后台继续下载；入口可重新打开并看到进度 |
| E6 | 安装中用户强制退出 | 旧版本仍在（macOS 替换前退出）；Windows 由安装器保证原子性 |
| E7 | Windows 安装时应用自动退出 | 正常现象，重启后为新版本；不做「更新完成」二次提示 |
| E8 | 用户当前正在编辑节点 | 自动弹窗延后，最多 1.5 分钟；手动入口立即响应 |
| E9 | 本地开发版版本号高于线上 | 插件默认不降级，视为无更新 |
| E10 | 数据安全 | 更新只替换程序，`app_data_dir`（文档 / 目录 / 回收站 / runs）完全不动；更新前若有 running 任务，弹窗内提示 |
| E11 | 用户忽略更新 | 点「稍后」：本次会话不再自动弹；点「跳过此版本」：该版本跨重启不再自动弹，发布更高版本时恢复提醒；手动检查始终可打开弹窗 |
| E12 | macOS 打开浏览器失败 | 弹窗提示「无法打开浏览器，请手动访问 GitHub Releases」 |

---

## 9. 安全

- **强制验签**：公钥内嵌在安装包里，私钥不进仓库与产物、仅在签名环节注入；`latest.json` 被篡改也无法通过校验。
- **仅 HTTPS**：不使用 `dangerousInsecureTransportProtocol`（本地测试配置单独放在测试用 config 里，不进正式包）。
- **不降级**：默认只接受更高 semver，避免被诱导回滚到有漏洞的版本。
- **最小权限**：capabilities 只加 `updater:default` 与 `process:allow-restart`。
- **清单唯一出口**：只有 CI 的 `publish-manifest` job 能写 `latest.json`，人工不改 Release 资产。

---

## 10. 测试方案

### 10.1 本地端到端（不污染线上 Release）

1. 生成**独立于正式签名密钥**的测试密钥对，公钥写进一份测试配置 `src-tauri/tauri.updater-test.conf.json`：
   ```json
   {
     "plugins": { "updater": {
       "endpoints": ["http://127.0.0.1:8787/latest.json"],
       "dangerousInsecureTransportProtocol": true
     }}
   }
   ```
   构建时用 `--config` 合并（仅本机测试，绝不用于发版）：
   ```bash
   export TAURI_SIGNING_PRIVATE_KEY="$(cat "$TEST_SIGNING_KEY_PATH")"
   pnpm tauri build --config src-tauri/tauri.updater-test.conf.json
   ```
2. 构建「旧版」2.0.0（带 updater + 测试配置）并安装。
3. 临时把版本号改成 2.0.1，构建「新版」并签名；把 `Tree Todo.app.tar.gz` / `-setup.exe` 与 `latest.json` 放进本地目录，`python3 -m http.server 8787` 起服务（测完改回 2.0.0）。
4. 启动旧版 → 验证自动弹窗 → 更新 → 重启后 `v2.0.1`。
5. Windows / macOS / Linux 各跑一遍（Windows 用虚拟机 / 实体机；Linux 至少验 `.deb` 与 AppImage 两种形态）。

### 10.2 验收用例

| # | 用例 | 平台 | 预期 |
|---|---|---|---|
| U-01 | 启动 3s 后出现更新弹窗 | Win/mac | 弹窗展示版本号与介绍 |
| U-02 | 无更新时启动 | Win/mac | 无任何弹窗 / toast |
| U-03 | 点版本号，有更新 | Win/mac | 弹窗；版本号有蓝色下划线且 hover 加深 |
| U-04 | 点版本号，无更新 | Win/mac | toast「已是最新版本」，5s 自动消失 |
| U-05 | 自绘标题栏「帮助」/ macOS 菜单「检查更新…」有/无更新 | Win/mac | 与 U-03/U-04 一致 |
| U-06 | 点「立即更新」 | Win/mac | 进度从 0 到 100%，安装后自动重启为新版本 |
| U-07 | 断网后手动检查 | Win/mac | toast 网络错误；应用可用 |
| U-08 | 从线上真实旧版升级到新版 | Win/mac | 升级成功，文档 / 目录 / 回收站数据完整 |
| U-09 | 下载中关闭弹窗再打开 | Win/mac | 进度继续，重开可见 |
| U-10 | 篡改 `latest.json` 的 signature | Win/mac | 拒绝安装，旧版本正常 |
| U-11 | 编辑节点时触发自动检查 | Win/mac | 不打断输入，编辑结束后再弹 |
| U-12 | 正在执行任务时更新 | Win/mac | 弹窗出现「N 个任务正在执行」提示；更新后 run 记录仍在 |
| U-13 | macOS 检查到更新 | mac | 弹窗展示版本与介绍，主按钮为「前往下载」，打开 Releases 页面 |
| U-14 | CI 发布 tag 与版本号不一致 | CI | workflow 失败并提示 |
| U-15 | Linux（deb / rpm / AppImage）检查到更新 | Linux | 弹窗展示版本与介绍，主按钮为「前往下载」，打开 Releases 页面，不出现下载进度 |
| U-16 | Linux 手动检查无更新 | Linux | toast「已是最新版本」 |
| U-17 | Linux 有任务执行中检查到更新 | Linux | 不显示「更新会重启应用」提示（不执行应用内安装） |
| U-18 | 弹窗点「跳过此版本」 | Win/mac | 弹窗关闭并 toast「已跳过 vX.Y.Z」；`localStorage['tree-todo.update.skipped-version']` 写入该版本 |
| U-19 | 跳过版本后重启应用 | Win/mac | 自动检查不再弹窗、不 toast；「检查更新…」手动入口仍打开弹窗 |
| U-20 | 跳过 vX.Y.Z 后发布更高版本 | Win/mac | 自动检查恢复弹窗，说明跳过只针对单个版本号 |

---

## 11. 实施顺序与改动清单

| 阶段 | 内容 | 产出 |
|---|---|---|
| P0-1 | 密钥 + 配置 + CI 清单脚本 | 能发一个带 `latest.json` 的 Release |
| P0-2 | 插件接入 + `ipc/update.ts` + store + 弹窗 + 版本号入口 | 手动检查 → 下载 → 安装闭环 |
| P0-3 | 启动自动检查 + 菜单入口 | 三条入口齐全 |
| P0-4 | 三平台实测 + 文档同步 | 验收通过 |

> P0-1～P0-3 已随 v2.0.0 落地；P0-4 的三平台实测需要真实安装包（Windows 安装一次、macOS / Linux 验证「前往下载」），发版前完成。

| 文件 | 改动 |
|---|---|
| `src-tauri/Cargo.toml` | + 两个插件依赖 |
| `src-tauri/src/lib.rs` | 插件注册、菜单项、`menu:check-update` 事件 |
| `src-tauri/tauri.conf.json` | `createUpdaterArtifacts` + `plugins.updater` + Linux `deb/rpm/appimage` targets |
| `src-tauri/capabilities/default.json` | + 两条权限，更新描述 |
| `src/ipc/update.ts` | 新增 |
| `src/stores/updateStore.ts` | 新增；v2.1.0 增加 Linux / macOS 下载页降级 |
| `src/components/UpdateDialog.tsx` | 新增；v2.1.0 适配 Linux 文案与「前往下载」 |
| `src/components/Sidebar.tsx` | 版本号 span → 按钮（蓝色下划线） |
| `src/App.tsx` | 自动检查 + 菜单事件 + 挂载弹窗 |
| `src-tauri/tauri.updater-test.conf.json` | 新增（仅本地测试） |
| `scripts/updater-manifest.mjs` | 新增 |
| `release-notes/v2.1.0.md` | 新增（同时作为 GitHub / Gitee 的 Release 正文与更新弹窗内容） |
| `.github/workflows/release.yml` | 签名 env + `publish-manifest` job + Linux 构建腿（产物自检 / 上传路径） |
| `package.json` | 两个前端插件依赖 |

---

## 12. 决策记录（2026-11-03 已确认）

### D1 已选 B：macOS 本期不做签名公证，安装降级为打开下载页

- macOS 上仍执行 `check()` 并弹出更新弹窗，展示版本号与介绍；
- 主按钮改为「前往下载」，调用系统默认浏览器打开 GitHub Releases；
- 不在 macOS 调用 `downloadAndInstall`，避免未签名包替换后被 Gatekeeper 拦截；
- 后续完成签名 + 公证后，只需删掉 `updateStore.install()` 里的 macOS 分支即可恢复应用内安装。

### D2 已选 A：菜单入口放自绘标题栏「帮助」

macOS 放应用名菜单「关于」之后；Windows / Linux 不安装窗口内原生菜单，由自绘标题栏「帮助」菜单提供「检查更新…」，版本号放「关于 Tree Todo」弹窗，避免与原生菜单的窗口内两行布局冲突。

### D3 已选 A：每次启动检查一次，失败完全静默

- 启动后 3s 检查一次，不做 24h 节流；
- 用户所在地区访问 GitHub 失败属于常态：自动检查只写 `console.warn`，**不弹窗、不 toast**；
- 只有用户主动点版本号 / 菜单时才提示失败原因。

### D4 已支持「跳过此版本」（v2.2 补充）

原方案只保留「稍后」（本次会话不再自动弹）。v2.2 起弹窗新增「跳过此版本」：

- 点击后把版本号写入 `localStorage['tree-todo.update.skipped-version']`，跨重启生效；
- 自动检查发现同一版本时不再弹窗、不 toast；
- 发布更高版本时恢复提醒（跳过只针对单个版本号）；
- 手动检查（菜单 / 关于弹窗）不受跳过影响，仍可打开弹窗查看或安装；
- 不新增设置页入口：误跳过时用「检查更新…」手动打开即可。

### D5 已选 A：`release-notes/vX.Y.Z.md` 单一来源

同一份纯文本同时用于 GitHub Release 正文与 `latest.json` 的 `notes`（即弹窗内容）；完整开发明细仍写 `CHANGELOG.md`。CI 在文件缺失时直接失败。

### D6 已选 A：Linux 全量降级为「前往下载」（2026-11-14）

- `.deb` / `.rpm` 由系统包管理器维护，Tauri updater 无法原地替换；AppImage 虽可自更新，但为了不让同一平台出现两套安装路径，Linux 统一只提示版本，主按钮打开 Releases。
- 清单只写 `linux-x86_64`：Tauri 2.14 会先找 `linux-x86_64-{deb,rpm,appimage}`，找不到再回落到它，三种安装形态都能发现新版本。
- 若后续要给 AppImage 恢复应用内更新，新增一个读 `APPIMAGE` 环境变量的 Rust command 即可分流，不需要改清单结构。

---

## 13. 文档同步（合入时必须）

| 文档 | 更新内容 |
|---|---|
| `docs/01-overview.md` | 依赖与架构补「自动更新」一节（updater 插件、GitHub Releases 清单） |
| `docs/03-feature-design.md` | 功能表加「自动更新」条目 + 三条入口行为 |
| `docs/04-ui-ux-design.md` | 弹窗规格、版本号蓝色下划线、检查中状态 |
| `docs/05-roadmap.md` | 把 M4 的「自动更新」标记为已提前落地；M3.9 记录 Linux 安装包 |
| `docs/11-linux-release.md` | Linux 打包、更新降级与验收基线 |
| `CHANGELOG.md` | v2.0.0 条目补充「自动更新」（AGENTS.md 要求） |
| `README.md` / `README.zh-CN.md` | 功能列表补充「自动更新」，安装说明写明 macOS / Linux 更新会跳下载页 |

---

## 14. 非目标（本期不做）

- **增量 / 差分更新**：每次下载完整安装包（当前包体 < 20MB，成本可接受）。
- **Beta / 灰度通道**：只跟 GitHub 最新正式版，pre-release 不推送。
- **静默强制更新**：必须用户点「立即更新」，不后台偷偷装。
- **Linux 应用内安装**：只提示新版本，安装统一跳下载页（见 D6）。
- **降级 / 回滚**：默认拒绝低版本；坏版本靠发布更高版本修复。
