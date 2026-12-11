//! 复制 Prompt / MCP 配置 / 验收 / 运行查询（docs/06 v2 §11.1）。
//!
//! push 方向的派发命令（dispatch_run / cancel_run / 派发配置系列）已随 v2 移除；
//! 回执只经 MCP server（agents::mcp）进入，命令层不再有 spawn 逻辑。

use std::collections::{HashMap, HashSet};

use serde::Serialize;
use tauri::{AppHandle, Emitter, State};

use crate::AppState;
use crate::agents::{self, PromptVariant};
use crate::db::{exec, queries, runs};
use crate::error::{AppError, AppResult};
use crate::history;
use crate::model::{Affected, Node, RunStatus, RunView};

fn now() -> String {
    chrono::Utc::now().to_rfc3339()
}

fn children_map(all: &[Node]) -> HashMap<String, Vec<String>> {
    let mut map: HashMap<String, Vec<String>> = HashMap::new();
    for n in all {
        if let Some(p) = &n.parent_id {
            map.entry(p.clone()).or_default().push(n.id.clone());
        }
    }
    for v in map.values_mut() {
        v.sort_by(|a, b| {
            let pa = all
                .iter()
                .find(|n| &n.id == a)
                .map(|n| n.position)
                .unwrap_or(0.0);
            let pb = all
                .iter()
                .find(|n| &n.id == b)
                .map(|n| n.position)
                .unwrap_or(0.0);
            pa.partial_cmp(&pb).unwrap_or(std::cmp::Ordering::Equal)
        });
    }
    map
}

/// 组装 Prompt 的公共输入：选中节点 + 全节点映射 + 子节点映射 + 文档名 + 约束段。
struct PromptInputs {
    selected: Vec<Node>,
    all: HashMap<String, Node>,
    children: HashMap<String, Vec<String>>,
    doc_name: String,
    /// 设置页自定义的「约束」段（已规整，非空）。
    constraints: String,
}

/// 组装 Prompt 的公共部分：选中节点（已归一化）+ 文档名 + 约束。
fn prompt_inputs(state: &State<'_, AppState>, node_ids: &[String]) -> AppResult<PromptInputs> {
    let doc = state.current.lock().expect("current doc mutex poisoned");
    let all_nodes = queries::all_nodes(&doc.db.conn)?;
    let map: HashMap<String, Node> = all_nodes
        .iter()
        .cloned()
        .map(|n| (n.id.clone(), n))
        .collect();
    let raw: Vec<Node> = node_ids
        .iter()
        .filter_map(|id| map.get(id).cloned())
        .collect();
    // 去重 + 剔除祖先已选中的后代 + 按树前序排列：顺序与「复制几次」都由 Rust 定，前端只报选区。
    let selected = agents::normalize_selection(&raw, &map);
    if selected.is_empty() {
        return Err(AppError::BadRequest("没有可复制的节点".into()));
    }
    let children = children_map(&all_nodes);
    let idx = state.docs.load_index().ok();
    let doc_name = idx
        .as_ref()
        .and_then(|i| i.documents.iter().find(|d| d.id == doc.id))
        .map(|d| d.name.clone())
        .unwrap_or_else(|| "未命名文档".into());
    let constraints = idx
        .as_ref()
        .map(|i| agents::normalize_constraints(&i.prompt_constraints))
        .unwrap_or_else(|| agents::DEFAULT_PROMPT_CONSTRAINTS.to_string());
    Ok(PromptInputs {
        selected,
        all: map,
        children,
        doc_name,
        constraints,
    })
}

/// 「复制 Prompt」的结果：带回执变体携带 run_id（前端 toast 与测试定位用）。
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CopyResult {
    pub prompt: String,
    pub run_id: Option<String>,
    /// true = 复用了同集合的 dispatched / running run（D31 幂等，running 只换 prompt 快照）。
    pub reused: bool,
    /// 归一化后的任务数（前端 toast 提示「几个任务」，与 Prompt 段落数一致）。
    pub task_count: usize,
}

/// 复制 Prompt（docs/06 v2 §5.1 两个变体）。
///
/// - `plain`：纯文本，不建 run、不碰任何状态。
/// - `receipt`：建/复用 dispatched run（节点无投影，D29），Prompt 带完成协议。
#[tauri::command]
pub fn copy_prompt(
    app: AppHandle,
    state: State<'_, AppState>,
    node_ids: Vec<String>,
    variant: String,
) -> AppResult<CopyResult> {
    let variant = PromptVariant::parse(&variant)
        .ok_or_else(|| AppError::BadRequest(format!("未知变体: {variant}")))?;
    // 归一化（去重 / 剔后代 / 树序）在 prompt_inputs 里完成；
    // ids 一律取归一化结果，保证 Prompt 段落数、run_nodes、幂等键三者一致。
    let inputs = prompt_inputs(&state, &node_ids)?;
    let ids: Vec<String> = inputs.selected.iter().map(|n| n.id.clone()).collect();
    let task_count = ids.len();

    if variant == PromptVariant::Plain {
        let prompt = agents::build_prompt(&agents::PromptOptions {
            doc_name: &inputs.doc_name,
            nodes: &inputs.selected,
            all_nodes: &inputs.all,
            children_of: &inputs.children,
            run_id: None,
            variant,
            constraints: &inputs.constraints,
        });
        return Ok(CopyResult {
            prompt,
            run_id: None,
            reused: false,
            task_count,
        });
    }

    // ── 带回执：复用 / 收口空闲轮 / 新建（D31）──
    let mut doc = state.current.lock().expect("current doc mutex poisoned");

    // 复用 = 节点集合完全一致的 dispatched / running run。
    // running 复用只换 prompt 快照：不收口、不重置 started_at ——
    // 否则「执行中」徽标与计时会被一次复制清掉。
    let reuse = runs::find_reusable_by_nodes(&doc.db.conn, &ids)?;
    let run_id = reuse
        .as_ref()
        .map(|r| r.id.clone())
        .unwrap_or_else(|| format!("run_{}", uuid::Uuid::new_v4().simple()));

    let mode = if ids.len() > 1 { "copy-multi" } else { "copy" };
    let prompt = agents::build_prompt(&agents::PromptOptions {
        doc_name: &inputs.doc_name,
        nodes: &inputs.selected,
        all_nodes: &inputs.all,
        children_of: &inputs.children,
        run_id: Some(&run_id),
        variant,
        constraints: &inputs.constraints,
    });

    let db_path = state.docs.db_path(&doc.id);
    // 三条路径（复用 / 收口 / 新建）必须在同一事务里，避免中途失败留下半截状态。
    let tx = doc.db.conn.transaction()?;
    match &reuse {
        Some(run) if run.status == RunStatus::Dispatched => {
            // 还没人接手：刷新快照，并把 24h 过期计时从这次复制重新算。
            tx.execute(
                "UPDATE runs SET prompt = ?2, started_at = ?3 WHERE id = ?1",
                rusqlite::params![run_id, prompt, now()],
            )?;
        }
        Some(_) => {
            // 执行中：只换 prompt 快照，计时起点 / Agent 名 / 状态一律保持原样。
            tx.execute(
                "UPDATE runs SET prompt = ?2 WHERE id = ?1",
                rusqlite::params![run_id, prompt],
            )?;
        }
        None => {
            // 只收口空闲轮（dispatched / awaiting_review）；执行中的 run 绝不打断。
            runs::supersede_idle_runs(&tx, &ids, None)?;
            let run = runs::new_dispatched_run(&run_id, &prompt, mode);
            runs::insert_run(&tx, &run, &ids)?;
        }
    }
    tx.commit()?;
    drop(doc);

    state.runtime.register(&run_id, db_path);
    let _ = app.emit(
        "run:status",
        serde_json::json!({ "runId": run_id, "reason": "copied" }),
    );
    Ok(CopyResult {
        prompt,
        run_id: Some(run_id),
        reused: reuse.is_some(),
        task_count,
    })
}

/// 预览 Prompt（无副作用：不建 run、不写库）。
#[tauri::command]
pub fn preview_prompt(
    state: State<'_, AppState>,
    node_ids: Vec<String>,
    variant: String,
) -> AppResult<String> {
    let variant = PromptVariant::parse(&variant)
        .ok_or_else(|| AppError::BadRequest(format!("未知变体: {variant}")))?;
    let inputs = prompt_inputs(&state, &node_ids)?;
    Ok(agents::build_prompt(&agents::PromptOptions {
        doc_name: &inputs.doc_name,
        nodes: &inputs.selected,
        all_nodes: &inputs.all,
        children_of: &inputs.children,
        run_id: None,
        variant,
        constraints: &inputs.constraints,
    }))
}

#[tauri::command]
pub fn list_runs(state: State<'_, AppState>) -> AppResult<Vec<RunView>> {
    let doc = state.current.lock().expect("current doc mutex poisoned");
    let list = runs::list_runs(&doc.db.conn, 100)?;
    let mut out = Vec::with_capacity(list.len());
    for run in list {
        let nodes = runs::run_nodes(&doc.db.conn, &run.id)?;
        out.push(RunView { run, nodes });
    }
    Ok(out)
}

#[tauri::command]
pub fn get_run(state: State<'_, AppState>, run_id: String) -> AppResult<RunView> {
    let doc = state.current.lock().expect("current doc mutex poisoned");
    runs::get_run_view(&doc.db.conn, &run_id)
}

/// running 卡死时的手动收口（docs/06 v2 §6.2「标记结束」，D33）。
#[tauri::command]
pub fn close_run(
    app: AppHandle,
    state: State<'_, AppState>,
    run_id: String,
    reason: Option<String>,
) -> AppResult<()> {
    let mut doc = state.current.lock().expect("current doc mutex poisoned");
    let tx = doc.db.conn.transaction()?;
    let run = runs::get_run(&tx, &run_id)?;
    if !run.status.is_active() {
        return Err(AppError::BadRequest(format!(
            "该运行已收口（{}），无需结束",
            run.status.as_str()
        )));
    }
    let summary = reason.unwrap_or_else(|| "manual-close".into());
    let now_ts = chrono::Utc::now().timestamp_millis();
    let duration = chrono::DateTime::parse_from_rfc3339(&run.started_at)
        .ok()
        .map(|t| (now_ts - t.timestamp_millis()).max(0));
    runs::set_status(
        &tx,
        &run_id,
        runs::StatusUpdate {
            status: crate::model::RunStatus::Cancelled,
            exit_code: None,
            error: None,
            needs_confirmation: false,
            finished_at: Some(&now()),
            duration_ms: duration,
        },
    )?;
    tx.execute(
        "UPDATE runs SET summary = ?2 WHERE id = ?1",
        rusqlite::params![run_id, summary],
    )?;
    exec::sync_run(&tx, &run_id)?;
    tx.commit()?;
    drop(doc);
    state.runtime.unregister(&run_id);
    let _ = app.emit(
        "run:status",
        serde_json::json!({ "runId": run_id, "reason": "closed" }),
    );
    Ok(())
}

fn before_of(conn: &rusqlite::Connection, ids: &[String]) -> AppResult<Vec<Node>> {
    let mut seen = HashSet::new();
    let mut out = Vec::new();
    for id in ids {
        for n in queries::subtree_nodes(conn, id)? {
            if seen.insert(n.id.clone()) {
                out.push(n);
            }
        }
        if let Ok(node) = queries::get_node(conn, id) {
            for n in queries::ancestors(conn, node.parent_id.as_deref())? {
                if seen.insert(n.id.clone()) {
                    out.push(n);
                }
            }
        }
    }
    Ok(out)
}

#[tauri::command]
pub fn accept_run(
    app: AppHandle,
    state: State<'_, AppState>,
    run_id: String,
    node_ids: Vec<String>,
) -> AppResult<Affected> {
    let mut doc = state.current.lock().expect("current doc mutex poisoned");
    let doc_id = doc.id.clone();
    let before = before_of(&doc.db.conn, &node_ids)?;
    let tx = doc.db.conn.transaction()?;
    let mut history = state.history.lock().expect("history mutex poisoned");
    let affected = history::run_with_history(&tx, before, &mut history, |tx| {
        runs::set_review(tx, &run_id, &node_ids, "accepted")?;
        let mut upserted: HashMap<String, Node> = HashMap::new();
        for id in &node_ids {
            exec::clear_node(tx, id)?;
            if let Ok(node) = queries::get_node(tx, id)
                && node.status != crate::model::NodeStatus::Done
            {
                for n in crate::propagate::complete(tx, id)? {
                    upserted.insert(n.id.clone(), n);
                }
            }
        }
        runs::maybe_mark_reviewed(tx, &run_id)?;
        exec::sync_run(tx, &run_id)?;
        Ok(Affected {
            upserted: upserted.into_values().collect(),
            removed: Vec::new(),
        })
    })?;
    tx.commit()?;
    drop(doc);
    state.stats.mark_dirty(&doc_id);
    let _ = app.emit(
        "run:status",
        serde_json::json!({ "runId": run_id, "reason": "accepted" }),
    );
    Ok(affected)
}

#[tauri::command]
pub fn reject_run(
    app: AppHandle,
    state: State<'_, AppState>,
    run_id: String,
    node_ids: Vec<String>,
    feedback: String,
) -> AppResult<()> {
    let mut doc = state.current.lock().expect("current doc mutex poisoned");
    let tx = doc.db.conn.transaction()?;
    runs::set_review(&tx, &run_id, &node_ids, "rejected")?;
    for id in &node_ids {
        exec::clear_node(&tx, id)?;
        if !feedback.trim().is_empty()
            && let Ok(node) = queries::get_node(&tx, id)
        {
            let stamp = chrono::Local::now().format("%Y-%m-%d %H:%M");
            let note = if node.note.trim().is_empty() {
                format!("## 执行反馈（{stamp}）\n{}", feedback.trim())
            } else {
                format!(
                    "{}\n\n## 执行反馈（{stamp}）\n{}",
                    node.note,
                    feedback.trim()
                )
            };
            queries::update_note(&tx, id, &note, &now())?;
        }
    }
    runs::maybe_mark_reviewed(&tx, &run_id)?;
    exec::sync_run(&tx, &run_id)?;
    tx.commit()?;
    drop(doc);
    let _ = app.emit(
        "run:status",
        serde_json::json!({ "runId": run_id, "reason": "rejected" }),
    );
    Ok(())
}

#[tauri::command]
pub fn accept_node(
    app: AppHandle,
    state: State<'_, AppState>,
    node_id: String,
) -> AppResult<Affected> {
    let mut doc = state.current.lock().expect("current doc mutex poisoned");
    let doc_id = doc.id.clone();
    let node = queries::get_node(&doc.db.conn, &node_id)?;
    let mut before = vec![node.clone()];
    before.extend(queries::ancestors(&doc.db.conn, node.parent_id.as_deref())?);
    let tx = doc.db.conn.transaction()?;
    let mut history = state.history.lock().expect("history mutex poisoned");
    let affected = history::run_with_history(&tx, before, &mut history, |tx| {
        exec::clear_node(tx, &node_id)?;
        let upserted = if node.status == crate::model::NodeStatus::Done {
            vec![queries::get_node(tx, &node_id)?]
        } else {
            crate::propagate::complete(tx, &node_id)?
        };
        Ok(Affected {
            upserted,
            removed: Vec::new(),
        })
    })?;
    tx.commit()?;
    state.stats.mark_dirty(&doc_id);
    let _ = app.emit(
        "run:status",
        serde_json::json!({ "runId": "", "reason": "accepted-node" }),
    );
    Ok(affected)
}

#[tauri::command]
pub fn dismiss_node(state: State<'_, AppState>, node_id: String) -> AppResult<Affected> {
    let mut doc = state.current.lock().expect("current doc mutex poisoned");
    let tx = doc.db.conn.transaction()?;
    exec::clear_node(&tx, &node_id)?;
    // 忽略 = 这条执行记录就此收口：run_nodes 置 dismissed，
    // 若其所在 run 已无待验收节点 → run 收口 reviewed。
    // 否则 run 永远卡在 awaiting_review，节点也无法再次派发。
    let ts = now();
    tx.execute(
        "UPDATE run_nodes SET review = 'dismissed', reviewed_at = ?2
         WHERE node_id = ?1 AND review = 'pending'",
        rusqlite::params![node_id, ts],
    )?;
    let affected_runs: Vec<String> = {
        let mut stmt = tx.prepare("SELECT DISTINCT run_id FROM run_nodes WHERE node_id = ?1")?;
        let rows = stmt.query_map(rusqlite::params![node_id], |r| r.get::<_, String>(0))?;
        rows.collect::<Result<Vec<_>, _>>()?
    };
    for rid in &affected_runs {
        tx.execute(
            "UPDATE runs SET status = 'reviewed', reviewed_at = COALESCE(reviewed_at, ?2)
             WHERE id = ?1 AND status = 'awaiting_review'
               AND NOT EXISTS (SELECT 1 FROM run_nodes WHERE run_id = runs.id AND review = 'pending')",
            rusqlite::params![rid, ts],
        )?;
        runs::maybe_mark_reviewed(&tx, rid)?;
        exec::sync_run(&tx, rid)?;
    }
    let node = queries::get_node(&tx, &node_id)?;
    tx.commit()?;
    Ok(Affected {
        upserted: vec![node],
        removed: Vec::new(),
    })
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ExecCounts {
    pub running: i64,
    pub awaiting: i64,
    pub failed: i64,
}

#[tauri::command]
pub fn exec_counts(state: State<'_, AppState>) -> AppResult<ExecCounts> {
    let doc = state.current.lock().expect("current doc mutex poisoned");
    let (running, awaiting, failed) = exec::counts(&doc.db.conn)?;
    Ok(ExecCounts {
        running,
        awaiting,
        failed,
    })
}

/// 待验收的运行（顶部徽标 / 平铺视图筛选）。
#[tauri::command]
pub fn list_pending_reviews(state: State<'_, AppState>) -> AppResult<Vec<RunView>> {
    let doc = state.current.lock().expect("current doc mutex poisoned");
    let mut out = Vec::new();
    for run in runs::active_runs(&doc.db.conn)? {
        if run.status != crate::model::RunStatus::AwaitingReview {
            continue;
        }
        let nodes = runs::run_nodes(&doc.db.conn, &run.id)?;
        out.push(RunView { run, nodes });
    }
    Ok(out)
}

/// 清理已收口的运行记录。`before_days = 0` 表示全清。
#[tauri::command]
pub fn purge_runs(state: State<'_, AppState>, before_days: i64) -> AppResult<u64> {
    let doc = state.current.lock().expect("current doc mutex poisoned");
    let n = if before_days <= 0 {
        runs::purge_all_closed(&doc.db.conn)?
    } else {
        runs::purge_old(&doc.db.conn, before_days)?
    };
    Ok(n)
}

#[tauri::command]
pub fn open_path(path: String) -> AppResult<()> {
    #[cfg(windows)]
    {
        std::process::Command::new("cmd")
            .args(["/C", "start", "", &path])
            .spawn()?;
    }
    #[cfg(target_os = "macos")]
    {
        std::process::Command::new("open").arg(&path).spawn()?;
    }
    #[cfg(all(unix, not(target_os = "macos")))]
    {
        std::process::Command::new("xdg-open").arg(&path).spawn()?;
    }
    Ok(())
}

/// 写系统剪贴板（纯文本）。复制 Prompt 与复制节点都复用它。
///
/// 为什么不走前端 `navigator.clipboard`：WebView2 里它依赖 secure context 与权限，
/// 实测会静默失败（用户点「复制 Prompt」剪贴板是空的）。统一走原生实现，前端仅兜底。
pub(crate) fn write_clipboard_text(text: &str) -> AppResult<()> {
    arboard::Clipboard::new()
        .and_then(|mut c| c.set_text(text.to_string()))
        .map_err(|e| AppError::BadRequest(format!("写入剪贴板失败: {e}")))?;
    Ok(())
}

#[tauri::command]
pub fn copy_text(text: String) -> AppResult<()> {
    if text.is_empty() {
        return Err(AppError::BadRequest("没有可复制的内容".into()));
    }
    write_clipboard_text(&text)
}

/// 读系统剪贴板（纯文本）。编辑菜单把内容粘贴进输入框时使用。
#[tauri::command]
pub fn read_clipboard_text() -> AppResult<String> {
    arboard::Clipboard::new()
        .and_then(|mut c| c.get_text())
        .map_err(|e| AppError::BadRequest(format!("读取剪贴板失败: {e}")))
}

// ── MCP 集成（设置页，docs/06 v2 §4.4 / §9.3）──

/// MCP 配置视图。token 明文返回：设置页要把它复制进 Agent 配置。
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct McpConfigView {
    /// 用户开关（持久化，默认开启）。
    pub enabled: bool,
    /// 本次运行是否真正监听成功（关闭 / 端口被占用时为 false）。
    pub running: bool,
    pub port: Option<u16>,
    pub url: Option<String>,
    pub token: String,
}

fn mcp_view(state: &State<'_, AppState>) -> AppResult<McpConfigView> {
    Ok(McpConfigView {
        enabled: state.docs.mcp_enabled().unwrap_or(true),
        running: state.runtime.running(),
        port: state.runtime.port(),
        url: state.runtime.url(),
        token: state.runtime.token(),
    })
}

#[tauri::command]
pub fn get_mcp_config(state: State<'_, AppState>) -> AppResult<McpConfigView> {
    mcp_view(&state)
}

/// 开关 MCP 服务：关闭立即停止监听并释放端口；开启时重新绑定（端口沿用 mcp.json）。
#[tauri::command]
pub fn set_mcp_enabled(state: State<'_, AppState>, enabled: bool) -> AppResult<McpConfigView> {
    if enabled {
        let started = state.runtime.enable();
        // 即使端口全被占用也保存开关：下次启动会自动重试，设置页也能看到「开关开、服务未运行」。
        state.docs.set_mcp_enabled(true)?;
        started?;
    } else {
        state.runtime.disable();
        state.docs.set_mcp_enabled(false)?;
    }
    mcp_view(&state)
}

#[tauri::command]
pub fn reset_mcp_token(state: State<'_, AppState>) -> AppResult<McpConfigView> {
    state.runtime.reset_token()?;
    mcp_view(&state)
}
