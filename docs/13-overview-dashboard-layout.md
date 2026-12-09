# 13 · 总览页宽屏布局重构与每日任务柱状图 · 技术方案

> **状态**：**已实现，并通过 2026-12-09 实机截图 / 点击验收**（记录见 §12）。
> **目标版本**：下一 minor（与 v2.2 归档功能之后的迭代）。
> **前置阅读**：`10-calendar-heatmap-design.md`（总览与热力图现状）、`04-ui-ux-design.md`（布局与视觉 token）、`AGENTS.md`（叶子口径红线）。
> **涉及代码**：`src/views/overview/*`、`src/stores/overviewStore.ts`、`src/ipc/*`、`src/lib/heatmap.ts`、`src-tauri/src/{global_db,stats}.rs`、`src-tauri/src/commands/overview.rs`。

---

## 0. 摘要

本次解决两个问题：

1. **宽屏失序**：窗口变宽后，热力图卡片被拉宽但内部网格有最大格子尺寸，右侧明细又是固定 300px，导致左右比例失衡、卡片底边参差、KPI 卡片大面积留白。
2. **信息密度不足**：顶部只有 4 个指标，主区只有「热力图 + 当日明细」，宽屏下缺少纵向层次；同时缺少「创建」维度，只能看到完成结果，看不到任务量的输入与输出关系。

方案一句话：**把总览页改成 12 栅格仪表盘——顶部 6 个 KPI，主区左侧 8/12 放「热力图 + 每日任务柱状图」，右侧 4/12 放等高的「当日明细表」。柱状图与明细表各自带「完成 / 创建」切换，默认完成；点热力图格子或柱图柱子只切换日期，不改变两边的口径。**

### 0.1 本文默认执行的产品决策

| # | 决策点 | 结论 | 理由 |
|---|---|---|---|
| D1 | 新增哪两个 KPI | **范围内创建** + **日均完成** | 与「完成」形成输入/输出对照；日均完成反映长期节奏，且不与「活跃天数 / 连续天数」重复 |
| D2 | 右侧「待办明细表」是什么 | **选中日期的任务明细表**（现有当日明细的升级），默认显示完成记录 | 复用现有下钻能力，不新增第二套数据面 |
| D3 | 明细表口径 | **明细表有自己的「完成 / 创建」切换**，与柱状图互不影响；点热力图 / 柱图只切换日期 | 用户明确要求；两边可以独立看「某天创建了什么」与「某天完成了什么」 |
| D4 | 柱状图默认口径 | **完成**（按需求） | 与热力图主语义一致 |
| D5 | 页面上限宽度 | **1320px**（原 1180px） | 1280 窗口下主区约 1062px，不会被上限裁切；1600+ 窗口下形成稳定的 8/4 分栏 |
| D6 | 是否引入图表库 | **不引入**，SVG 自绘 | 沿用项目「无 UI 组件库 / 无图表库」的约束，365 根柱子用 SVG 足够 |
| D7 | 创建口径 | **当天创建、且此刻仍是叶子的节点数** | 与现有「当前仍存在的叶子」完成口径完全对称，删除/转父节点时两套数字一起回落 |

> 若对 D1/D2/D3 有不同意见，改动集中在本文 §3、§5.3、§6；不影响整体栅格与数据管线。

---

## 1. 现状诊断

### 1.1 当前结构

```
OverviewView
├── 页头（标题 + 统计范围 + 时间范围）
├── KPI × 4（grid-cols-4）
├── 主体 flex
│   ├── 热力图卡（flex-1）
│   └── 当日明细（固定 300px，items-start）
└── 页脚
```

关键实现：`OverviewView.tsx` 使用 `max-w-[1180px]`；`wide = 主区宽度 ≥ 1040` 时主体变成 `flex`，右侧固定 `w-[300px]`；热力图格子最大 10px（`HeatmapGrid.tsx` 的 `pickMetrics`）。

### 1.2 宽屏下为什么「乱」

| # | 现象 | 根因 |
|---|---|---|
| 1 | 热力图卡很宽，但格子只占左边一部分，右边一大块空白 | 左侧是 `flex-1`，会跟着窗口无限变宽；网格格子有 10px 上限，宽度不会继续增长 |
| 2 | 左右两栏比例失衡 | 左栏随窗口变宽，右栏固定 300px；宽屏下可能变成 900 : 300 |
| 3 | 右栏和左栏底边参差不齐 | 外层是 `flex items-start`，右栏高度由明细条数决定；没有记录时右卡片很短，下面留出大洞 |
| 4 | KPI 卡被拉得很宽，数字缩在左上角 | 4 等分卡片跟随容器拉伸，内容左对齐，右侧全是无效留白 |
| 5 | 页面整体缺乏纵向节奏 | KPI 只有一行 4 个；主体只有「热力图 + 明细」两块，宽屏下像两块漂浮的矩形 |

### 1.3 保留的部分

- 断点按**主区实际宽度**（`ResizeObserver`）判断，而不是视口宽度——这条继续有效。
- 热力图自适应密度、月份标签避让、5 档色阶、明细下钻跳转，全部保留。
- 统计计算继续在 Rust 侧完成，前端只做渲染（红线 3 / 红线 10）。

---

## 2. 目标与非目标

### 2.1 目标

1. 宽屏（主区 ≥ 1040px）下形成稳定的 **8/4 栅格**：左 2/3、右 1/3，右侧卡片与左列等高。
2. 顶部 KPI 从 4 个扩到 6 个，宽屏下一行排满，中等宽度 3×2，小窗口 2×3。
3. 热力图下方新增每日任务柱状图，展示范围内每天的创建/完成数量，可切换口径，默认完成。
4. **无数据的日期也独占一个日槽**：柱图的 x 轴按天连续排列，不因 0 值压缩或跳列。
5. 右侧明细升级为「表」：固定表头、三列（时间 / 任务 / 文档）、整列可滚动，并与热力图、柱图共享选中日期。
6. 保持最小窗口 800×600 可用，不出现横向滚动条。

### 2.2 非目标

- 不做周/月聚合柱状图（需求明确按天，且 0 值也要独占一列）。
- 不做图表缩放、框选、导出图片等分析工具。
- 不改变总览的统计范围与时间范围模型。
- 不引入「删除后仍保留历史」的事件账本；创建口径与完成口径一样，只数当前仍存在的叶子。
- 不改文档库 schema；只升全局派生库 `global.db`。

---

## 3. UI 设计稿

### 3.1 页面上限与栅格

| 项 | 规格 |
|---|---|
| 页面容器 | `mx-auto w-full max-w-[1320px] px-6 py-5`，纵向 `gap-4` |
| 栅格 | 宽屏统一 12 列，列间距 16px；KPI 每个占 2 列，主体左 8 列、右 4 列 |
| 对齐收益 | 6 个 KPI 的第 4/5 张之间正好落在 8/12 分界线上，与主体左右分栏对齐 |
| 卡片 | 统一 `rounded-xl border border-border bg-surface p-4` |
| 卡片头 | 统一 `mb-3 flex items-center justify-between gap-3 border-b border-border/70 pb-2.5`，标题 13px semibold，右侧元信息 11px muted |
| 页脚 | 保持现状，弱化到 `text-[10.5px] text-muted/70` |

> 断点仍按主区实际宽度判断，不引入 `xl:` 等视口断点。

### 3.2 宽屏线框（主区 ≥ 1040px）

```
┌──────────────────────────────────────────────────────────────────────────────────┐
│ 全部文档（含已归档）的叶子任务完成与创建记录 · 不含回收站 ⓘ  [全部文档 ▾] [近 12 个月 ▾]│
├──────────────────────────────────────────────────────────────────────────────────┤
│ ┌────────────┬────────────┬────────────┬────────────┬────────────┬────────────┐  │
│ │ ✓ 范围内完成│ ＋ 范围内创建│ ◷ 活跃天数 │ 🔥 当前连续 │ ▤ 最长连续 │ ◔ 日均完成 │  │
│ │    238     │    164     │    107     │    9 天    │   21 天    │  0.7 个/天 │  │
│ └────────────┴────────────┴────────────┴────────────┴────────────┴────────────┘  │
│                                     ↑ 8/12 分界                                   │
│ ┌──────────────────────────────────────────────────────┐ ┌──────────────────────┐│
│ │ 完成记录                            238 个任务        │ │ 当日明细 [完成|创建]   ││
│ │ 2025年 12月 1月 2月 … 11月                           │ │ 11月14日 · 完成 8 · 创建 3││
│ │ 一 ▢▢▢▢▢▢▢▢▢▢▢▢▢▢▢▢▢▢▢▢▢▢▢▢▢▢▢▢▢▢▢▢▢▢▢▢▢▢▢▢              │ │ ┌──────┬────────┬────┐││
│ │ 三 ▢▢▢▢▢▢▢▢▢▢▢▢▢▢▢▢▢▢▢▢▢▢▢▢▢▢▢▢▢▢▢▢▢▢▢▢▢▢▢▢              │ │ │时间  │任务    │文档│││
│ │ 五 ▢▢▢▢▢▢▢▢▢▢▢▢▢▢▢▢▢▢▢▢▢▢▢▢▢▢▢▢▢▢▢▢▢▢▢▢▢▢▢▢              │ │ ├──────┼────────┼────┤││
│ │ 少 ▢▢▢▢▢ 多                       按本地 00:00 分日  │ │ │09:12 │写技术…│产品│││
│ └──────────────────────────────────────────────────────┘ │ │14:30 │评审…  │产品│││
│ ┌──────────────────────────────────────────────────────┐ │ │18:05 │整理…  │竞品│││
│ │ 每日任务量            完成 164 个    [ 完成 | 创建 ]  │ │ │ …    │        │    │││
│ │ 18 ┤        ▂                                         │ │ └──────┴────────┴────┘││
│ │ 12 ┤    ▂ ▂ █ ▃   ▂                                   │ │                      ││
│ │  6 ┤▂ ▂ █ █ █ █ ▃ █ ▂ ▄ ▂                             │ │ 点击行在文档中定位     ││
│ │  0 └┬───┬───┬───┬───┬───┬───┬───┬───┬───┬───┬───┬─────┘│                      ││
│ │     12月 1月 2月 3月 4月 5月 6月 7月 8月 9月 10月 11月 │                      ││
│ │ 柱高 = 当日完成数；无记录的日期保留空槽位                │                      ││
│ └──────────────────────────────────────────────────────┘ └──────────────────────┘│
│                                   ↑ 8/12 列                    ↑ 4/12 列          │
├──────────────────────────────────────────────────────────────────────────────────┤
│ 只看「当前仍存在」的叶子任务…                                                      │
└──────────────────────────────────────────────────────────────────────────────────┘
```

要点：

1. 左列两张卡片与右列一张卡片**底边对齐**（CSS Grid `items-stretch`，右卡内部 flex 撑满）。
2. KPI 行的 8/12 分界线与主体分栏对齐，形成一条隐含的纵向基准。
3. 热力图仍在左卡顶部，柱图紧贴其下；右表从顶部一直延伸到与左列底部齐平。
4. 所有卡片头的高度、分隔线、左右内边距一致，避免「每块各写各的」。

### 3.3 窄屏线框（主区 < 1040px）

```
┌────────────────────────────────────────────┐
│ 全部文档（含已归档）的叶子任务完成与创建记录 ⓘ│
│                           [全部文档 ▾]      │
│                           [近 12 个月 ▾]    │
│ ┌─────────────┬─────────────┬────────────┐ │
│ │✓ 范围内完成  │＋ 范围内创建 │◷ 活跃天数   │ │
│ │    238      │    164      │    107     │ │
│ ├─────────────┼─────────────┼────────────┤ │
│ │🔥 当前连续   │▤ 最长连续    │◔ 日均完成   │ │
│ │   9 天      │   21 天     │ 0.7 个/天  │ │
│ └─────────────┴─────────────┴────────────┘ │
│ ┌────────────────────────────────────────┐ │
│ │ 完成记录                     238 个任务 │ │
│ │ 一 ▢▢▢▢▢▢▢▢▢▢▢▢▢▢▢▢▢▢▢▢▢▢▢            │ │
│ │ …（整年一屏，密度自适应）                │ │
│ └────────────────────────────────────────┘ │
│ ┌────────────────────────────────────────┐ │
│ │ 每日任务量           [ 完成 | 创建 ]    │ │
│ │ ▂▂█▂▂▂█▂▂▂▂█▂…（365 个日槽，整段铺满）  │ │
│ └────────────────────────────────────────┘ │
│ ┌────────────────────────────────────────┐ │
│ │ 当日明细 [完成|创建]                     │ │
│ │ 11月14日 · 完成 8 · 创建 3               │ │
│ │ 时间  │ 任务              │ 文档         │ │
│ │ 09:12 │ 写技术方案         │ 产品规划     │ │
│ │ …                                      │ │
│ └────────────────────────────────────────┘ │
└────────────────────────────────────────────┘
```

窄屏顺序固定为：KPI → 热力图 → 柱状图 → 明细表。明细表不再并排，避免 1/3 宽度在窄窗口里不可读。

### 3.4 顶部 KPI（6 个）

| 顺序 | 指标 | 数据来源 | 值格式 | 图标（lucide） | tooltip |
|---|---|---|---|---|---|
| 1 | 范围内完成 | `totalLeafDone` | 整数 | `TrendingUp` | 范围内完成的叶子任务数 |
| 2 | 范围内创建 | `totalLeafCreated`（新增） | 整数 | `PlusCircle` | 范围内创建、且当前仍存在的叶子任务数 |
| 3 | 活跃天数 | `activeDays` | 整数 | `CalendarDays` | 至少完成 1 个叶子任务的天数 |
| 4 | 当前连续 | `currentStreak` | 整数 + 「天」 | `Flame` | 今天未完成不打断昨天延续的段 |
| 5 | 最长连续 | `longestStreak` | 整数 + 「天」 | `Layers` | 所选范围内最长的连续完成段 |
| 6 | 日均完成 | `avgDailyDone`（新增） | 1 位小数 + 「个/天」 | `Gauge` | 范围内完成总数 ÷ 已过自然日天数（含 0 完成日）；自然年不会除以未来天数 |

规格：

- 卡片 `min-h-[76px]`，`px-4 py-3`；标签 11px muted + 3.5 图标；数值 22px / 行高 28 / `tabular-nums`。
- 宽屏每个 KPI 占 2/12 列；中等宽度 3 列 × 2 行；小窗口 2 列 × 3 行。
- 「日均完成」显示 0 / 2 / 2.3 这类精简格式，不强制补 `.0`。
- 6 张卡片的数值列宽一致，数字左对齐；不因位数变化改变卡片高度。

### 3.5 热力图卡（保留 + 微调）

| 项 | 现状 | 本次调整 |
|---|---|---|
| 卡片宽度 | `flex-1`，随窗口无限变宽 | 固定占 8/12 列 |
| 格子上限 | 10px | **12px**：宽屏 8/12 列下更充分地填满卡片，减少右侧空带 |
| 间距 | 3 → 2 → 1px | 不变 |
| 最小格子 | 6px | 不变（<430px 才横向滚动） |
| 内部结构 | 月份标签 + 7 行网格 + 图例 | 不变 |
| 卡片头 | 标题 + 任务数 | 统一为「标题 + 右侧元信息 + 底部分隔线」 |

> `pickMetrics` 只改 `Math.min(10, fit)` 为 `Math.min(12, fit)`；其余自适应逻辑、月份标签避让、色阶分档都不动。

### 3.6 每日任务柱状图卡

#### 3.6.1 卡片结构

```
┌────────────────────────────────────────────────────────────┐
│ 每日任务量                       238 个完成   [ 创建 | 完成 ]│
│                                                            │
│  18 ┤        ▂                                             │
│  12 ┤    ▂ ▂ █ ▃   ▂                                       │
│   6 ┤▂ ▂ █ █ █ █ ▃ █ ▂ ▄ ▂                                 │
│   0 └┬───┬───┬───┬───┬───┬───┬───┬───┬───┬───┬───┬─────────│
│      12月 1月 2月 3月 4月 5月 6月 7月 8月 9月 10月 11月      │
│ 柱高 = 当日完成数；无记录的日期保留空槽位                     │
└────────────────────────────────────────────────────────────┘
```

- 标题：**每日任务量**（不随口径改名，避免标题跳动）。
- 右侧：当前口径的合计（`完成 238 个` / `创建 164 个`）+ 分段控件 `[完成 | 创建]`。
- 分段控件：`role="radiogroup"`，两个 `role="radio"` 按钮；容器 `h-7 rounded-md border border-border bg-base p-0.5`，选中项 `bg-surface text-primary shadow-sm`，未选中 `text-muted`。
- 默认选中「完成」。

#### 3.6.2 柱图规格

| 项 | 规格 |
|---|---|
| 图形 | 内联 `<svg>`，宽度跟随卡片，绘图区高 112px，整体高 158px（含月份 + 年份标签） |
| 数据 | `days` 全量（已补齐 0 值），**一天一个 x 槽位，不筛选、不聚合** |
| 槽宽 | `plotWidth / days.length`，365 天约 1.3–2.5px；不设最小槽宽，保证整段范围一屏放下、不横向滚动 |
| 柱宽 | `max(1, slot - gap)`；`gap = slot >= 4 ? 1 : 0`；0 值不画柱，但槽位与命中区保留 |
| y 轴 | 0 → `niceMax(max(完成峰值, 创建峰值))`；两口径**共用同一 y 轴**，切换时不改变比例，方便直接比较 |
| 刻度 | 0 / 中值 / 最大值三条；10px muted 右对齐；横向网格线 1px `border/40` |
| 颜色 | 完成 = `--success`（90% 不透明）；创建 = `--accent`（85% 不透明） |
| 选中日期 | 对应槽位铺一层 `accent/10` 背景带；柱体顶部加 2px 高亮 |
| 今天 | x 轴下方一个小圆点标记，不与选中态冲突 |
| 悬停 | 显示竖向参考线 + tooltip；tooltip 内容：`11月14日 · 周六` / `完成 8 · 创建 5`（当前口径加粗） |
| 点击 | 任意历史槽位（含 0 值日）→ `selectDate(date)`，热力图选中环、明细表日期同步；未来日期保留槽位但不可选中 |
| 空态 | 当前口径全为 0：绘图区中央提示「这段时间没有创建记录，切换到「完成」看看」；两套都为 0：「创建或完成第一个任务后，这里会出现每日柱状图」 |
| 加载 | 有旧数据时保留旧柱子，标题右侧显示小 spinner；无数据时显示「读取中…」 |
| 动效 | 口径切换只做 120ms 透明度过渡，不做逐柱生长动画 |

#### 3.6.3 为什么用 SVG 而不是 div 柱

- 365 根柱子用 flex div 也能画，但需要处理亚像素宽度、命中区、网格线和 tooltip 定位；SVG 一次画完，坐标精确，透视缩放不会把文字拉变形。
- 不引入 ECharts/Recharts：项目明确不新增图表依赖，且这里只需要「一维柱 + 网格 + tooltip」。

#### 3.6.4 月份刻度

- 每月 1 日对应一个刻度；标签为「1月」…「12月」。
- 首个刻度与每年 1 月在月份下方用 8.5px 小字标出年份（如 `12月 / 2025`、`1月 / 2026`），避免「近 12 个月」首尾都是 12 月时读不出年份。
- 标签宽度超过月间距时按固定最小间距隔月显示，宁缺不叠；tooltip 始终给出完整日期。

### 3.7 当日明细表

#### 3.7.1 结构

```
┌──────────────────────────────────────────┐
│ 当日明细            [ 完成 8 | 创建 3 ]   │
│ 11月14日 · 周五                           │
│ ──────────────────────────────────────── │
│ 时间   │ 任务               │ 文档        │  ← sticky 表头
│ 09:12  │ 写技术方案          │ 产品规划    │
│ 14:30  │ 评审接口设计        │ 产品规划    │
│ 18:05  │ 整理竞品清单        │ 竞品分析    │
│ …                                        │
│ ──────────────────────────────────────── │
│ 只统计当前仍存在的叶子任务…                │
└──────────────────────────────────────────┘
```

| 项 | 规格 |
|---|---|
| 卡片高度 | 宽屏 `h-full min-h-[420px]`，由 CSS Grid 拉伸到与左列等高；窄屏 `max-h-[520px]` |
| 布局 | `flex flex-col`；头部与底部固定，中间表格区 `min-h-0 flex-1 overflow-y-auto` |
| 表头 | `sticky top-0`，`bg-surface`，10.5px muted；列宽：时间 44px、文档 92px、任务自适应 |
| 行 | 高 36px；`table-fixed`；任务与文档 `truncate`，`title` 给全名；hover `bg-base`；focus-visible 用 accent 环 |
| 时间 | `HH:mm`，11px `tabular-nums` muted |
| 状态 | 仅「创建」口径显示：任务标题前一个 5px 圆点，已完成 `bg-success`，待办 `bg-muted/40`，`aria-label` 说明 |
| 排序 | 按时间升序（与现状一致） |
| 点击行 | 切换文档 → `revealNode`（复用现状） |
| 空态 | 完成口径「这天没有完成记录」；创建口径「这天没有创建记录」；下方一行弱提示 |
| 加载 | 表体显示「读取中…」，头部计数保留（来自 `days`，不依赖明细请求） |

#### 3.7.2 头部计数

- 不再单独写一行 `完成 8 · 创建 3`；两个数字直接并入切换标签：`[完成 8 | 创建 3]`，点标签即切换口径。
- 数字来自 `response.days` 中选中日期的 `leafDone` / `leafCreated`，即使明细还在加载也即时准确。
- 选中项用 `bg-surface text-primary shadow-sm`，另一项 muted；数量随日期变化，不改变标签宽度结构。

#### 3.7.3 与柱图的口径关系

- 明细表有**自己的** `detailMetric`：`created` 时请求带 `kind: 'created'`，显示当天创建的任务；`done` 时显示当天完成的任务。
- 柱图口径 `chartMetric` 是另一个独立状态；两边互不联动，用户可同时看「创建柱 + 完成明细」。
- 点击热力图格子或柱图柱子只改变 `selectedDate`，不改变任何一边的口径。
- 切换明细口径保留当前选中日期；若该日期在新口径下无记录，显示对应空态。

### 3.8 响应式断点

| 主区实际宽度 | KPI | 主体 | 热力图 | 柱图 | 明细表 |
|---|---|---|---|---|---|
| ≥ 1040px | 6 列 × 1 行 | 12 列栅格，左 8 / 右 4 | 左列，格子 6–12px | 左列 | 右侧全高 |
| 620–1039px | 3 列 × 2 行 | 单列纵向 | 全宽 | 全宽 | 下方，最高 520px |
| < 620px | 2 列 × 3 行 | 单列纵向 | 全宽 | 全宽 | 下方，最高 520px |

- 800×600 最小窗口：主区约 534px，落在第三档；热力图 6px 格子、柱图 365 个日槽铺满、明细表整宽。
- 柱图在最小窗口下每天约 1.3px 宽，允许亚像素渲染；不出现横向滚动。
- 所有卡片和子元素加 `min-w-0`，防止长文档名撑破栅格。

### 3.9 交互状态串联

```
选中日期 selectedDate ──┬── 热力图选中环
                        ├── 柱图选中背景带
                        └── 明细表日期 + 内容
柱图口径 chartMetric ───→ 柱图系列（局部状态）
明细口径 detailMetric ──→ 明细表 kind + 明细请求（store 状态）
时间范围 / 统计范围 ────→ 重查 overview；selectedDate 回落到今天或范围末尾；两个口径都保留
```

| 操作 | 结果 |
|---|---|
| 点热力图格子 | 选中日期三处同步；两个口径都不变 |
| 点柱图任意历史日槽（含 0 值） | 选中日期三处同步；明细显示该日；两个口径都不变 |
| 切换柱图「完成 / 创建」 | 只换柱图系列；明细不受影响 |
| 切换明细「完成 / 创建」 | 只按新口径重查明细；柱图不受影响 |
| 切换范围 / 年份 / 文档范围 | 全部重查；`metric` 保留，`selectedDate` 重置 |
| 完成 / 撤销任务 | 现有 `scheduleTodayRefresh` + 防抖；总览可见时由现有链路刷新 |
| 跨本地零点 | 现有 60s 检查逻辑不变 |

---

## 4. 数据口径

### 4.1 完成与创建

| 指标 | 定义 | SQL 口径 |
|---|---|---|
| 某日完成数 | 该本地日完成、且此刻仍是叶子的节点数 | `status='done' AND completed_at IS NOT NULL AND NOT EXISTS(child)` |
| 某日创建数 | 该本地日创建、且此刻仍是叶子的节点数 | `created_at IS NOT NULL AND NOT EXISTS(child)`，**不看 status** |
| 日均完成 | 范围内完成总数 ÷ 已过自然日天数（含 0 完成日） | 由 `overview()` 计算，保留 1 位小数；自然年不除以未来天数 |

- 两套口径都只数叶子；父节点永远不计（红线 10）。
- 创建数包含「当天创建、当天完成」的任务；也会在同一天同时出现在完成柱和创建柱里，这是预期。
- 创建数**不看当前状态**：一个 3 天前创建、至今未完成的任务，仍然计入 3 天前的创建柱。

### 4.2 边界情况

| 场景 | 创建数 | 完成数 | 说明 |
|---|---|---|---|
| 新建一个叶子 | 今天 +1 | 不变 | `created_at = now` |
| 新建后立刻完成 | 今天 +1 | 今天 +1 | 两套口径各自计数 |
| 删除一个叶子 | 其创建日 −1 | 其完成日 −1 | 与「只数当前仍存在的叶子」一致 |
| 已完成叶子新增子节点 | 其创建日 −1 | 其完成日 −1 | 它变成父节点，退出叶子集合 |
| 粘贴 / 导入带历史 `created_at` 的子树 | 按原始创建日归桶 | 按原始完成日归桶 | 导入保留 `created_at`；普通粘贴是新节点，按粘贴时刻 |
| 文档移入回收站 | 该文档全部创建记录消失 | 该文档全部完成记录消失 | 同一套对账规则 |
| 文档恢复 | 全部回来 | 全部回来 | 下一次对账 |
| 时区变化 | 全量重建后按新本地日归桶 | 同左 | 与 docs/10 §5.4 一致 |
| 时间戳解析失败 | 跳过该节点 | 跳过该节点 | 不让一条坏数据污染整个桶 |

> UI 的 `ⓘ` 文案需要补一句：「创建数同样只统计当前仍存在的叶子任务；删除任务会让对应日期的创建数字减少。」

---

## 5. 后端设计

### 5.1 全局库 schema v2

`global.db` 是**可随时删除重建的派生数据**（红线 11），因此升级只做「加表 + 清空重建」，不需要数据迁移脚本。

```sql
-- GLOBAL_SCHEMA = 2
CREATE TABLE IF NOT EXISTS leaf_created_daily (
    doc_id     TEXT NOT NULL,
    local_date TEXT NOT NULL,          -- YYYY-MM-DD（本地时区）
    leaf_count INTEGER NOT NULL,
    PRIMARY KEY (doc_id, local_date)
) WITHOUT ROWID;

CREATE INDEX IF NOT EXISTS idx_leaf_created_daily_date
    ON leaf_created_daily(local_date);
```

变更点：

| 文件 | 改动 |
|---|---|
| `global_db.rs` | `GLOBAL_SCHEMA` 1 → 2；DDL 增加 `leaf_created_daily` + 索引 |
| `global_db.rs` | `init()` 中版本 `< 2` 时：清空 `leaf_done_daily` / `leaf_created_daily` / `doc_sync`，写入版本 2，让启动对账重新填充 |
| `stats.rs` | 单文档聚合同时产出 done / created 两组桶；替换、清理、重建都覆盖两张表 |

> 为什么清空而不是保留：升级后首次查询若出现「完成有数、创建全 0」的错觉，比短暂空图更糟。清空后 `stale: true`，页面显示现有「正在同步历史数据…」，对账完成后两套数据一起出现。

### 5.2 单文档聚合

当前 `buckets_from_conn` 只查完成时间。改为一次打开连接、跑两条查询：

```sql
-- ① 完成桶（现有，不变）
SELECT n.completed_at
  FROM nodes n
 WHERE n.status = 'done'
   AND n.completed_at IS NOT NULL
   AND n.deleted_at IS NULL
   AND NOT EXISTS (SELECT 1 FROM nodes c WHERE c.parent_id = n.id);

-- ② 创建桶（新增）
SELECT n.created_at
  FROM nodes n
 WHERE n.created_at IS NOT NULL
   AND n.created_at <> ''
   AND n.deleted_at IS NULL
   AND NOT EXISTS (SELECT 1 FROM nodes c WHERE c.parent_id = n.id);
```

两条都在 Rust 侧用 `local_day(ts, day_start_hour)` 归桶，**禁止在 SQL 里对时间戳做 `date()`**（见 docs/10 §4.4）。

数据结构建议：

```rust
struct DocBuckets {
    done: BTreeMap<String, i64>,
    created: BTreeMap<String, i64>,
}

struct DocAgg {
    doc_id: String,
    fingerprint: String,
    /// None = 文档打不开，保留旧行
    buckets: Option<DocBuckets>,
    state: &'static str,
    note: Option<String>,
}
```

- `replace_doc_rows`：同一事务内 `DELETE` + `INSERT` 两张表；某天归零时行消失，不留 `0` 行。
- `purge_non_active`：两张表都清理不在活动文档集合里的 `doc_id`。
- `rebuild_all`：两张表一起 `DELETE`，再按文档循环写入。

### 5.3 指纹与一致性

指纹增加 `MAX(created_at)`：

```sql
SELECT COUNT(*),
       COALESCE(SUM(status = 'done'), 0),
       COALESCE(MAX(updated_at), ''),
       COALESCE(MAX(created_at), '')
  FROM nodes;
```

原因：如果某次文档迁移回填了 `created_at`，仅靠「节点数 / done 数 / max(updated_at)」可能检测不到；加入创建时间最大值后，任何创建时间变化都能触发重算。

一致性承诺不变（docs/10 §4.6）：

- `overview()` / `day_detail()` 前继续 `flush()`，保证读己之写；
- 创建 / 删除 / 粘贴 / 导入 / 验收等变更已有 `mark_dirty` 调用点（`commands/nodes.rs`、`agent.rs`、`io.rs`），本次不需要新增调用点；
- 启动 `sync_all()` 会重算所有活动文档，自然补齐新表；
- 回收站文档仍不扫描，靠 `purge_non_active` 清理。

### 5.4 查询与响应

#### 5.4.1 `overview()`

- 分别查 `leaf_done_daily` 与 `leaf_created_daily`（各自 `local_date BETWEEN ?1 AND ?2`），按 `allowed` 文档集合过滤后合并为按日期的结构。
- 日期循环里同时填 `leafDone` / `leafCreated`，并维护：
  - `total_leaf_done`
  - `total_leaf_created`
  - `active_days`（只看完成）
  - `longest_streak`（只看完成）
  - `avg_daily_done`（只看完成；分母 = 范围内已过自然日天数）
- `current_streak`、`today_leaf_done`、`synced_docs`、`skipped_docs`、`stale` 逻辑不变。

#### 5.4.2 `day_detail(date, scope, kind)`

`kind` 为 `done | created`，默认 `done`：

| kind | 查询列 | 过滤 |
|---|---|---|
| `done` | `id, content, completed_at, status` | 现有 `status='done'` + `completed_at` + 叶子 |
| `created` | `id, content, created_at, status` | `created_at` + 叶子（不看 status） |

返回结构统一：

```rust
pub enum DayDetailKind { Done, Created }

pub struct DayDetailItem {
    pub doc_id: String,
    pub doc_name: String,
    pub node_id: String,
    pub content: String,
    pub kind: DayDetailKind,
    /// done 时为 completed_at，created 时为 created_at（UTC RFC3339）
    pub time: String,
    pub status: NodeStatus,   // created 模式用于显示状态点
}
```

按 `time` 升序返回。时间戳解析失败的节点跳过。

#### 5.4.3 IPC 类型（`src/ipc/types.ts`）

```ts
export type OverviewMetric = 'done' | 'created';

export interface DayCount {
  date: string;
  leafDone: number;
  leafCreated: number;
}

export interface OverviewResponse {
  days: DayCount[];
  totalLeafDone: number;
  totalLeafCreated: number;
  activeDays: number;
  currentStreak: number;
  longestStreak: number;
  avgDailyDone: number;
  todayLeafDone: number;
  syncedDocs: number;
  skippedDocs: number;
  stale: boolean;
  generatedAt: string;
}

export interface DayDetailItem {
  docId: string;
  docName: string;
  nodeId: string;
  content: string;
  kind: OverviewMetric;
  time: string;
  status: NodeStatus;
}
```

```ts
getOverviewDay: (
  date: string,
  scope: OverviewScope,
  kind: OverviewMetric,
): Promise<DayDetailItem[]> =>
  invoke('get_overview_day', { date, scope, kind }),
```

Rust command 增加 `kind: Option<DayDetailKind>`，`unwrap_or_default()`；旧调用不传也能工作。

### 5.5 性能与存储

| 项 | 估算 | 要求 |
|---|---|---|
| 单文档聚合 | 两条叶子扫描，1 万节点约 4–10ms | < 30ms |
| `get_overview`（365 天） | 两次聚合查询 + 内存合并 | < 20ms |
| `get_overview_day` | 单文档扫描（现状即如此） | < 30ms |
| 存储 | 365 天 × 50 文档 × 2 张表 ≈ 1.5MB | < 10MB |
| 启动对账 | 文档数 × 单文档聚合，后台线程 | 不阻塞首屏 |

不引入进程内缓存，继续以 `global.db` 为唯一聚合真相。

---

## 6. 前端设计

### 6.1 文件改动清单

| 文件 | 改动 |
|---|---|
| `src/views/overview/OverviewView.tsx` | 页面容器上限 1320；KPI 6 个与 6/3/2 响应式；主体改 12 列栅格（左 8 / 右 4）；左列放热力图 + 柱图；右列明细拉伸等高 |
| `src/views/overview/HeatmapGrid.tsx` | `pickMetrics` 格子上限 10 → 12；其余不动 |
| `src/views/overview/DailyBarChart.tsx` | **新增**：SVG 柱图、tooltip、点击选日、口径分段控件；未来日期不可选 |
| `src/views/overview/MetricToggle.tsx` | **新增**：`[完成 | 创建]` 分段控件，柱图与明细表共用 |
| `src/views/overview/DayDetailPanel.tsx` | 改为表格式明细；表头 sticky；**自己带口径切换**；头部计数来自 `days` |
| `src/stores/overviewStore.ts` | 新增明细口径 `metric` / `setMetric`；`selectDate` 带口径；`load` 后保持当前口径；竞态 token 继续生效 |
| `src/lib/chart.ts` | **新增**：`niceMax` / `chartTicks` / `buildBarSlots` / `monthTicks` 等纯函数 |
| `src/ipc/types.ts` / `src/ipc/index.ts` | 扩展 `DayCount` / `OverviewResponse` / `DayDetailItem`；`getOverviewDay` 增加 `kind` |
| `src/i18n/en.ts` | 新文案：`范围内创建`、`日均完成`、`每日任务量`、`创建`、`完成`、`这天没有创建记录`、`柱高 = 当日创建数…` 等 |
| `src/styles/globals.css` | 无新增 token；柱图复用 `--success` / `--accent` / `--border` |

### 6.2 Store 状态

```ts
interface OverviewState {
  // 现有字段…
  /** 明细表口径；柱图口径由 OverviewView 的局部 state 管。 */
  metric: OverviewMetric;          // 默认 'done'
  setMetric: (metric: OverviewMetric) => void;
}
```

行为：

- `metric` 只存在内存，不写 localStorage；重启回到「完成」。
- `setMetric`：更新 `metric`；若已有 `selectedDate`，用新口径重新拉取明细。
- `selectDate`：清空旧明细并 `ipc.getOverviewDay(date, scope, get().metric)`；`detailSeq` 防止旧请求覆盖新日期/新口径。
- `load`：查询参数不变；成功后 `selectDate(selectedDate)` 自动使用当前 `metric`。
- `setRange` / `setYear` / `setScope`：重置 `selectedDate`，保留明细口径。
- `chartMetric` 放在 `OverviewView` 的 `useState` 里，与 store 的明细口径完全独立。

### 6.3 柱图纯函数（`src/lib/chart.ts`）

```ts
export interface BarSlot {
  date: string;
  index: number;       // 0..N-1，0 值日也占位
  x: number;           // SVG x
  width: number;
  value: number;       // 当前口径值
  height: number;      // 0 时高度为 0，但仍保留槽位
  y: number;
  zero: boolean;
}

export function niceMax(value: number): number;
export function chartTicks(max: number): number[];      // [0, mid, max]
export function buildBarSlots(
  days: DayCount[],
  metric: OverviewMetric,
  plotWidth: number,
  plotHeight: number,
  yMax: number,
): BarSlot[];
export interface MonthTick {
  x: number;
  label: string;
  year: number;
  /** 首个刻度 + 每年 1 月显示年份。 */
  showYear: boolean;
}
export function monthTicks(
  days: DayCount[],
  plotWidth: number,
  slot: number,
  minGap?: number,
): MonthTick[];
```

关键约定：

- `buildBarSlots` **永远遍历完整的 `days` 数组**，不 `filter(value > 0)`；0 值日 `height = 0` 但 `x/width` 正常。
- `monthTicks` 以每月 1 日为锚点；首个刻度与每年 1 月带 `showYear`。
- `niceMax` 用 1 / 2 / 5 × 10^n 向上取整，避免 y 轴顶部出现 17、23 这类怪数。
- 纯函数便于单测；如果项目暂未接入前端测试框架，至少保证手动验收覆盖 §7 的 G3/G4。

### 6.4 组件结构

```
OverviewView
├── PageHeader
├── KpiRow (6 × Kpi)
└── DashboardGrid
    ├── LeftColumn (col-span-8)
    │   ├── HeatmapCard (HeatmapGrid)
    │   └── BarChartCard (DailyBarChart)
    └── DetailColumn (col-span-4)
        └── DayDetailPanel
```

- `DailyBarChart` 只吃 `days / metric / selectedDate / today / loading / totalDone / totalCreated / onMetricChange / onSelect`，不读 store，便于复用与测试。
- `DayDetailPanel` 从 store 读 `selectedDate / detail / detailLoading / metric / setMetric`；跳转逻辑不变。
- 卡片头统一使用同一组 class 常量，避免三个卡片各写一套 padding。

### 6.5 可访问性

- 柱图容器 `role="img"` + `aria-label`：`每日完成柱状图，2025年12月3日至2026年12月2日，共完成 238 个`。
- 不做 365 个 tab stop；柱图整体是**一个**可聚焦图，日期选择由热力图（已有逐格可聚焦）与点击完成。
- 口径切换是标准 `radiogroup`，`←/→` 切换、`Space/Enter` 选中。
- 明细表行可聚焦，`Enter` 触发跳转；`truncate` 的内容通过 `title` 与 `aria-label` 提供全名。
- 颜色不是唯一信息：柱高、y 轴数字、tooltip、aria-label 都提供数值。
- 明暗两套主题下，成功绿与 accent 蓝的对比度均需满足 WCAG AA。

---

## 7. 测试与验收

### 7.1 Rust 单测

| # | 用例 | 断言 |
|---|---|---|
| B1 | 新建叶子 → 重算 | 当天 `leaf_created_daily` +1 |
| B2 | 父节点有子节点 | 父节点不计创建数，只计叶子 |
| B3 | 已完成叶子新增子节点 | 它的创建记录从原日期消失，子节点按自己的创建日计 |
| B4 | 删除叶子 | 创建日与完成日两套数字一起减少 |
| B5 | 创建后当天完成 | 同一天同时出现在创建桶与完成桶 |
| B6 | 导入带历史 `created_at` 的子树 | 按原始创建日归桶，不污染今天 |
| B7 | 时区 / 日界 | 创建时间归属与完成时间规则一致 |
| B8 | `overview()` | `days[i].leafCreated`、`totalLeafCreated`、`avgDailyDone` 正确 |
| B9 | `day_detail(kind=created)` | 返回当天创建的叶子，含 pending 与 done，按时间升序 |
| B10 | `day_detail(kind=created)` 空日 | 返回空数组，不报错 |
| B11 | 回收站 / 恢复 | 创建与完成两套历史一起消失 / 恢复 |
| B12 | schema v1 → v2 | 新表创建、版本升到 2、对账后两套数据正确 |
| B13 | 指纹 | `created_at` 回填会改变指纹并触发重算 |
| B14 | 幂等 | 连续两次 `sync_all` / `rebuild` 结果完全一致 |

### 7.2 前端手工验收

| # | 场景 | 预期 |
|---|---|---|
| G1 | 1600×900 | 内容宽 1320 居中；KPI 6 列；左 2/3、右 1/3；三张卡片底边对齐 |
| G2 | 1280×800 | 两栏布局；明细表三列可读；无横向滚动 |
| G3 | 800×600 | KPI 2 列 × 3 行；三块内容纵向排列；热力图与柱图都不横向滚动 |
| G4 | 柱图 0 值日 | 每个日期都有独立日槽；点击 0 值日能选中并显示空态 |
| G5 | 两处口径独立 | 默认都「完成」；切柱图为「创建」只换柱图；切明细为「创建」只换明细；选中日期不变 |
| G6 | 日期联动 | 点热力图格子 / 柱图柱子，三处选中态同步；两边口径都不变 |
| G7 | 长任务名 / 长文档名 | 表格内截断，悬停显示全名，不撑破布局 |
| G8 | 空数据 | 新用户空态文案正确，不出现 y 轴 NaN |
| G9 | 明暗主题 | 柱图、选中带、表格 hover 对比度正常 |
| G10 | 英文界面 | 所有新增文案有英文翻译，无中文残留 |
| G11 | 性能 | 365 天范围切换在 1 帧内完成重排；无长任务 |

### 7.3 提交前门禁

`cargo test` + `cargo clippy --all-targets -- -D warnings` + `pnpm build` 全绿。

---

## 8. 实施步骤（建议拆成 3 个可独立合入的提交）

| 阶段 | 内容 | 可独立合入 |
|---|---|---|
| **P1 · 后端创建口径** | `global_db` schema v2、`stats.rs` 双桶聚合、`overview` 新字段、`day_detail(kind)`、B1–B14 单测 | ✅ UI 不变，先合入无感 |
| **P2 · 布局与 KPI** | 页面 1320 / 12 栅格、6 KPI、左 8 右 4、明细表拉伸、热力图上限 12、窄屏顺序 | ✅ 先不接柱图，页面已整齐 |
| **P3 · 柱图与明细联动** | `lib/chart.ts`、`DailyBarChart`、store `metric`、明细表口径联动、i18n、验收 | ✅ 用户可见的完整功能 |

每一步都跑 `pnpm build`；P1 额外跑 `cargo test` / `clippy`。P2 合入后即可让用户先确认布局比例，再决定是否微调断点与上限宽度。

---

## 9. 风险与对策

| 风险 | 影响 | 对策 |
|---|---|---|
| 「创建数」删除后会下降，用户觉得数据丢了 | 困惑 | `ⓘ` 与页脚文案补一句；与完成口径保持一致，不搞双标 |
| 365 根柱子在最小窗口下过细 | 难以点击 | 每根柱子有整槽宽度的透明命中区；点击 0 值日也可选；热力图仍可精确选日 |
| 1/3 明细表在 1040px 附近偏窄 | 文档列截断 | 固定列宽 + `title`；若实测仍挤，把两栏断点从 1040 提到 1120（只改一个常量） |
| 口径切换导致柱图比例变化 | 误读 | 两口径共用 y 轴上限（`max(doneMax, createdMax)`），切换只换数据不换比例 |
| schema v2 升级清空聚合表 | 首屏短暂空图 | 复用现有 `stale` 提示「正在同步历史数据…」；后台对账秒级完成 |
| 热力图格子从 10px 提到 12px | 大窗口下密度变化 | 只在 8/12 列宽度足够时生效；最小窗口行为不变 |
| 两处口径独立，用户可能只切了一边 | 误读「为什么柱图和明细不一样」 | 两个分段控件都在各自卡片头内；明细头同时写「完成 N · 创建 M」，当前口径高亮；默认都完成 |

---

## 10. 文档同步义务（实现时）

| 改动 | 必须同步 |
|---|---|
| 总览布局 / KPI / 柱图 / 明细表 | `04-ui-ux-design.md` 总览条目；`10-calendar-heatmap-design.md` §7.1、§7.2（格子上限）、§7.6 |
| `global.db` schema v2 / 创建口径 | `10-calendar-heatmap-design.md` §4.4、§5、§8 |
| 新 IPC 字段 / command 参数 | `03-feature-design.md` command 清单；`10` §6.2 |
| 验收 | `07-acceptance.md` 新增本方案 G1–G11 / B1–B14 |
| 发布 | `CHANGELOG.md`；若更新截图，`README.md` 与 `README.zh-CN.md` 两版同步 |

---

## 11. 已确认决策

| # | 问题 | 最终结论 |
|---|---|---|
| 1 | 新增两个 KPI | **范围内创建 + 日均完成** |
| 2 | 明细表口径 | **明细表自带「完成 / 创建」切换**；点热力图 / 柱图只切日期 |
| 3 | 页面宽度上限 | **1320px** |
| 4 | 两栏断点 | **主区 1040px**（沿用现状；实测 1280 窗口右侧 1/3 明细表可读） |

---

## 12. 实机验收记录（2026-12-09）

> 测试数据：临时构造 1 个文档、115 个叶子（含 1 个分类父节点、3 个分类内叶子、跨 365 天的创建 / 完成记录）。
> 测试方式：Tauri 真实窗口 + WebView2 CDP（`scripts/accept-drive.py`）真实鼠标事件；截图在 `.screenshots/`（不入库）。

| # | 验收项 | 结果 |
|---|---|---|
| A1 | 1280×800：6 KPI 一行、左 8/12、右 4/12、三卡底边对齐 | ✅ 实测三卡 `bottom` 均为 752 |
| A2 | 1600×900：内容宽 1320 居中、左右 843/413、底边对齐 | ✅ 截图 + DOM 测量 |
| A3 | 800×600：KPI 2×3、纵向排列、热力图与柱图无横向滚动 | ✅ 实测热力图 `scrollWidth = clientWidth = 494` |
| A4 | 热力图在 8/12 栏内一屏放下 | ✅ 1280 下 8px 格子，无横向滚动条；修复了初次加载 observer 未挂载导致的 10px 溢出 |
| A5 | 柱图 365 个日槽，0 值日占位 | ✅ DOM 统计 365 根 `rect[data-bar]`，其中 299 根 `height=0`；点击 0 值日可选中 |
| A6 | 柱图默认完成，可切创建 | ✅ 切创建后标题变「创建 115 个」、柱体变 accent 蓝 |
| A7 | 明细表自带完成/创建切换，与柱图独立 | ✅ 柱图=创建、明细=完成可同时成立；两处 aria-checked 独立 |
| A8 | 点热力图 / 柱图切换日期 | ✅ 热力图 1/23 → 明细 1/23；柱图 11/15 → 明细 11/15 |
| A9 | 明细表长任务名截断 | ✅ `scrollWidth 513 > clientWidth 147`，`title` 给出全名 |
| A10 | 明细行点击跳转文档并定位节点 | ✅ 点击 1/23 首行后切到树形视图，节点「月度复盘任务 11-1」在页内 |
| A11 | 自然年范围 / 未来日期 | ✅ 2026 年视图 365 个日槽；未来日期保留槽位但点击不改变选中日期 |
| A12 | 明暗主题 | ✅ 浅色 / 深色截图均正常，柱体与表格对比度可读 |
| A13 | schema v1 → v2 迁移 | ✅ 旧 `global.db` 升级后 `schema_version` 含 2、`leaf_created_daily` 有数据（今日 6 条） |
| A14 | 冷启动 | ✅ 重启后默认完成口径、热力图 8px 无溢出、柱图年份标签正常 |
| A15 | 去掉内层重复「总览」标题 | ✅ 页面内 `document.querySelectorAll('h1')` 为空；副标题 + `ⓘ` 与右侧筛选同一行，顶栏保留唯一「总览」 |
| A16 | 明细计数并入切换标签 | ✅ 选中 12/1 后头部为 `[完成 1 | 创建 1]`；点「创建 1」后 aria-checked 切换，表格从完成行切到创建行 |

> 本文是方案稿；实现时若与代码现状有出入，以代码 + `AGENTS.md` 红线为准，并回头修订本文。
