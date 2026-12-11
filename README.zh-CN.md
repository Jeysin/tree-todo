<div align="center">
  <img src="assets/icon-1024.png" width="88" alt="Tree Todo" />

  <h1>Tree Todo</h1>

  <p><b>把待办写成树，进度自己往上长。</b></p>

  <p>
    无限层级 · 状态自动传播 · 树形 / 平铺双视图 · <b>AI Agent 协同</b> · 本地优先<br />
    Windows / macOS / Linux 桌面应用（Tauri 2 + Rust + React）
  </p>

  <p>
    <a href="LICENSE"><img src="https://img.shields.io/badge/License-MIT-blue.svg" alt="License: MIT" /></a>
    <img src="https://img.shields.io/badge/platform-Windows%20%7C%20macOS%20%7C%20Linux-lightgrey" alt="Platform" />
    <img src="https://img.shields.io/badge/Tauri-2-24C8DB" alt="Tauri 2" />
    <a href="https://github.com/Jeysin/tree-todo/releases/latest"><img src="https://img.shields.io/github/v/release/Jeysin/tree-todo?display_name=tag&sort=semver" alt="release" /></a>
  </p>
</div>

<div align="center">
  <a href="./README.md">English</a> &nbsp;|&nbsp; <b>简体中文</b>
</div>

<br />

![树形视图：一棵待办树，做完的支线自动变灰](assets/screenshots/tree.png)

> 截图里的任务树是演示数据。

## 这是什么

待办超过几十条，平铺清单就看不出谁属于谁。换成脑图，结构清楚了，节点却没有状态：做完子任务要回头把父任务也勾上，加了新的子任务又要记得改回去。

Tree Todo 把这两件事合在一起：任务按树组织，状态沿树自动传播。你只勾任务，分类是否完成由树自己算。

树上的任务还可以直接交给 AI Agent 执行。复制一段 Prompt 过去，Agent 开工和收工时回执，树上看得到哪个节点在跑、哪个等你验收。Agent 只能把任务推到「待验收」，勾不勾由你决定。

## 功能

### 1. 树形视图

根在左、子任务向右生长，层级不设上限，文字长了自动折行。触控板双指平移、捏合缩放，`Shift+1` 适应整棵树。

### 2. 状态自动传播

有子节点的是分类，没有子节点的是任务。你只勾任务，分类的状态由树算出来：

| 你的操作 | 结果 |
| --- | --- |
| 勾掉一个父节点 | 整条支线一起完成 |
| 子任务全部完成 | 父节点自动完成，并一路向上 |
| 在已完成的节点下加子任务 | 该节点退回待处理 |
| 取消任意一个子任务 | 它的所有祖先退回待处理 |

做完的支线会划线变灰。传播和写入在同一个事务里完成，连点也不会出现「界面勾了、库里没写」。

### 3. 平铺视图

![平铺视图：左边是没做的，右边是做完的，每条带路径](assets/screenshots/flat.png)

只看任务，不看分类。没做的按树的顺序排在左边，做完的按完成时间倒序排在右边。每条都带路径，点一下跳回树上对应的节点。

### 4. 隐藏已完成

![隐藏已完成：做完的支线整棵收起来](assets/screenshots/hide-done.png)

顶栏的眼睛图标一键收起所有做完的支线，开关按文档各自记住。树大的时候，这是最快的聚焦方式。

### 5. 搜索

![搜索浮层：同时搜任务内容和备注](assets/screenshots/search.png)

`⌘F` 搜任务内容和备注，方向键选择，回车跳到树上：祖先自动展开，节点滚进视口并高亮。

### 6. 统计

![统计视图：叶子任务的完成率与最近 7 天完成量](assets/screenshots/stats.png)

当前文档有多少任务、做了多少、完成率多少，以及最近 7 天每天完成几个。分类不计入，所以百分比不会被稀释。

### 7. AI Agent 协同

![AI Agent 协同：指派 → 执行 → 验收](assets/screenshots/agent-flow.png)

右键任务选「复制 Prompt（带回执）」，粘给 Trae、Claude Code、Codex 这类支持 MCP 的 Agent。Agent 开工前调 `tree_todo_start`，节点亮起「执行中」并开始计时；收工调 `tree_todo_complete_tasks`，节点变成「待验收」。

![执行徽标：Trae 正在执行，Codex 交回两个待验收任务](assets/screenshots/agent-badge.png)

顶栏的执行中 / 待验收计数点开，是这一轮的运行抽屉：谁在执行、跑了多久、每个节点的回执和当时的 Prompt 都在里面，通过或驳回也在这里做。

![运行抽屉：Agent、耗时、逐节点回执与 Prompt 快照](assets/screenshots/agent-run-drawer.png)

### 8. 多文档与目录

![侧边栏：目录可嵌套，右键管理文档与目录](assets/screenshots/sidebar.png)

每个文档是一棵独立的树，存成磁盘上一个 SQLite 文件。目录可以嵌套，拖拽调整顺序或移进目录，右键新建、导出、重命名。

### 9. 键盘流

![快捷键面板](assets/screenshots/shortcuts.png)

`N` 新建、`Tab` 拆子任务、`Enter` 加同级、`S` 勾完成，一条任务线不碰鼠标就能建完。`⌘1`–`⌘4` 在树形、平铺、统计、总览之间切换。

### 10. 明暗主题

![浅色与深色主题对比](assets/screenshots/theme.png)

跟随系统、浅色、深色三选一。

### 11. 总览

![总览：所有文档的完成记录汇总成一张日历热力图](assets/screenshots/overview.png)

所有文档（含已归档）的完成和创建记录汇总成一张日历热力图，下面是每天的柱状图。点某一天，右边列出当天做了什么，点一行跳回树里。连续完成天数、最长连续、日均完成量都在上面。

### 12. 备份到自己的 WebDAV

![数据备份设置：WebDAV 地址、备份间隔、保留份数与备份内容](assets/screenshots/settings-backup.png)

在设置里填一个 WebDAV 地址（坚果云、Nextcloud、群晖都行），应用按你定的间隔把数据打包传上去，备份哪些内容自己勾。恢复只能手动触发，选好备份后还要再确认一次；应用启动时不会从远端拉任何东西。

### 13. 数据在本地

每个文档一个 SQLite 文件，每次操作即写事务，没有「保存」按钮。默认不联网、无账号、无遥测，只有开了 WebDAV 备份才会访问你自己配的服务器。文档、目录或全部内容可以导出成一个 `.json`，导入即还原。

## 用 AI Agent 干活

1. 设置 → MCP 集成 → 复制 MCP 配置，粘进 Agent 的 MCP 设置：

```json
{
  "mcpServers": {
    "tree-todo": {
      "url": "http://127.0.0.1:39401/mcp",
      "headers": {
        "Authorization": "Bearer <设置页里那串 token>",
        "X-Tree-Todo-Agent": "Trae"
      }
    }
  }
}
```

2. 在树上右键任务 →「复制 Prompt（带回执）」，粘给 Agent。多选时整批任务会写进同一段 Prompt。

3. Agent 收工后回到顶栏点「待验收」，在抽屉里通过或驳回。驳回时写一句原因，节点退回待处理。

MCP 工具只有 `tree_todo_start` 和 `tree_todo_complete_tasks` 两个，都改不了任务状态。不接 MCP 也能用：右键「复制 Prompt」拿纯文本，只是少了执行中和待验收这两盏灯。

## 下载

到 [Releases](https://github.com/Jeysin/tree-todo/releases) 下载对应平台的安装包：

| 平台 | 文件 |
| --- | --- |
| macOS（Universal，Apple Silicon + Intel） | `Tree Todo_<version>_universal.dmg` |
| Windows（x64） | `Tree Todo_<version>_x64-setup.exe` |
| Ubuntu / Debian（x64） | `*.deb` |
| Fedora / RHEL（x64） | `*.rpm` |
| Linux 便携版（x64） | `*.AppImage` |

> 安装包还没做代码签名和公证：macOS 首次打开请右键「打开」，或到「系统设置 → 隐私与安全性」里允许；Windows 若提示 SmartScreen，点「更多信息 → 仍要运行」。
>
> Ubuntu 24.04 默认不带 FUSE2，AppImage 需要先装 `libfuse2t64`，或者加 `--appimage-extract-and-run` 运行；优先用 `.deb`。

## 从源码构建

需要 Node.js ≥ 22、pnpm ≥ 9、Rust stable。macOS 装 Xcode Command Line Tools，Windows 装 MSVC 生成工具和 WebView2，Linux 装 WebKitGTK 4.1 开发包。

```bash
git clone https://github.com/Jeysin/tree-todo.git
cd tree-todo

pnpm install        # 安装前端依赖
pnpm tauri dev      # 开发模式（前端热更新）
pnpm tauri build    # 打包当前平台的安装包
```

> 打包需要 `TAURI_SIGNING_PRIVATE_KEY`（见 `docs/08-auto-update.md` §4.4）；只构建不打包用 `pnpm tauri build --no-bundle`。产物在 `src-tauri/target/release/bundle/`。

<details>
<summary>Ubuntu 22.04+ 的构建依赖</summary>

```bash
sudo apt install libwebkit2gtk-4.1-dev build-essential curl wget file \
  libxdo-dev libssl-dev libayatana-appindicator3-dev librsvg2-dev \
  patchelf rpm libfuse2
```

</details>

## 快捷键

macOS 用 `⌘`，Windows 与 Linux 用 `Ctrl`。

| 操作 | 键位 | 操作 | 键位 |
| --- | --- | --- | --- |
| 在根任务下新建 | `N` | 新建子任务 | `Tab` |
| 新建同级任务 | `Enter` | 编辑节点 | `F2` / 双击 |
| 完成 / 取消完成 | `S` | 删除节点 | `Delete` |
| 撤销 / 重做 | `⌘Z` / `⇧⌘Z` | 搜索 | `⌘F` |
| 树形 / 平铺 / 统计 / 总览 | `⌘1` / `⌘2` / `⌘3` / `⌘4` | 适应视图 | `⇧1` |
| 折叠 / 展开节点 | `⌘.` | 同级上移 / 下移 | `Alt+↑` / `Alt+↓` |
| 复制 Prompt | `⌘⇧C` | 复制 Prompt（带回执） | `⌘⇧R` |
| 节点详情 | `Alt+Enter` | 平移画布 | `Space` + 拖拽 |

## 数据存放位置

| 平台 | 路径 |
| --- | --- |
| macOS | `~/Library/Application Support/com.jeysin.treetodo/` |
| Windows | `%APPDATA%\com.jeysin.treetodo\` |
| Linux | `~/.local/share/com.jeysin.treetodo/` |

`documents.json` 是文档索引，`docs/<id>.db` 是每个文档的数据，`global.db` 是总览用的统计聚合，删掉会在下次启动时自动重建。

## 技术栈

| 层 | 选型 |
| --- | --- |
| 桌面框架 | Tauri 2 |
| 前端 | React 19 + TypeScript + Vite + Tailwind CSS 4 + Zustand 5 |
| 树渲染 | Mind Elixir 5 |
| 后端 | Rust + rusqlite（内置 SQLite） |
| 状态核心 | `src-tauri/src/propagate.rs`，纯逻辑的传播引擎，单测覆盖全部规则与边界用例 |

## 参与贡献

- 发现问题或有想法，开 [Issue](../../issues)。
- 提 PR 前先读 [`AGENTS.md`](AGENTS.md) 和 [`docs/02-data-model.md`](docs/02-data-model.md)。
- 提交前本地跑通：

```bash
cargo test                                   # 传播引擎单测必须全绿
cargo clippy --all-targets -- -D warnings    # 零警告
pnpm build                                   # 类型检查 + 前端构建
```

## License

[MIT](LICENSE) © 2026 jeysin

<p align="center">
  <a href="./README.md">English</a> &nbsp;|&nbsp; <a href="./README.zh-CN.md">简体中文</a>
</p>
