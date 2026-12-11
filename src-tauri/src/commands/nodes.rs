//! IPC 命令层（AGENTS.md：薄层——参数校验、事务编排与历史记录；领域逻辑全部在 propagate.rs）。
//! 约定（docs/01 D6）：变更类 command 返回「受影响快照」，前端以返回结果为准受控刷新。
//! 撤销（docs/05 M2）：除视图类（set_collapsed / expand_nodes / collapse_all）外，
//! 所有变更均记录 history entry（before 快照 + after 变更）。
//! v0.3：数据源为「当前文档」（state.current），切换文档不影响其他文档。

use std::collections::HashSet;

use tauri::{AppHandle, Emitter, State};

use crate::AppState;
use crate::clipboard::{self, ClipboardInfo, CutResult};
use crate::db::{Db, exec, queries, runs};
use crate::error::{AppError, AppResult};
use crate::history;
use crate::model::{Affected, CreateResult, ExecState, Node, NodeStatus, PasteResult};
use crate::propagate;

fn now() -> String {
    chrono::Utc::now().to_rfc3339()
}

/// 全量树：启动 / 切换文档时加载一次，此后靠变更快照增量合并。
#[tauri::command]
pub fn get_tree(state: State<'_, AppState>) -> AppResult<Vec<Node>> {
    let doc = state.current.lock().expect("current doc mutex poisoned");
    queries::all_nodes(&doc.db.conn)
}

/// 创建节点（C1）：父节点为 None 时创建根；`position` 用于“插入为兄弟”保持顺序。
#[tauri::command]
pub fn create_node(
    state: State<'_, AppState>,
    parent_id: Option<String>,
    content: String,
    position: Option<f64>,
) -> AppResult<CreateResult> {
    let mut doc = state.current.lock().expect("current doc mutex poisoned");
    let doc_id = doc.id.clone();
    let tx = doc.db.conn.transaction()?;
    if let Some(pid) = parent_id.as_deref() {
        let _ = queries::get_node(&tx, pid)?; // 父不存在 → NodeNotFound
    } else if queries::root_id(&tx)?.is_some() {
        // 单根模型：根由数据库保证存在，业务层不再创建第二个根。
        return Err(crate::error::AppError::RootProtected);
    }
    let before = queries::ancestors(&tx, parent_id.as_deref())?;
    let mut new_id = String::new();
    let mut history = state.history.lock().expect("history mutex poisoned");
    let affected = history::run_with_history(&tx, before, &mut history, |tx| {
        let (id, mut upserted) =
            propagate::create_node_at(tx, parent_id.as_deref(), &content, position)?;
        new_id = id.clone();
        upserted.push(queries::get_node(tx, &id)?);
        Ok(Affected {
            upserted,
            removed: Vec::new(),
        })
    })?;
    tx.commit()?;
    state.stats.mark_dirty(&doc_id);
    Ok(CreateResult {
        new_id,
        upserted: affected.upserted,
    })
}

/// 编辑内容（E1）：不触发任何状态变化。
#[tauri::command]
pub fn update_content(
    state: State<'_, AppState>,
    id: String,
    content: String,
) -> AppResult<Affected> {
    let mut doc = state.current.lock().expect("current doc mutex poisoned");
    let doc_id = doc.id.clone();
    let tx = doc.db.conn.transaction()?;
    let before = vec![queries::get_node(&tx, &id)?];
    let mut history = state.history.lock().expect("history mutex poisoned");
    let affected = history::run_with_history(&tx, before, &mut history, |tx| {
        queries::update_content(tx, &id, &content, &now())?;
        Ok(Affected {
            upserted: vec![queries::get_node(tx, &id)?],
            removed: Vec::new(),
        })
    })?;
    tx.commit()?;
    state.stats.mark_dirty(&doc_id);
    Ok(affected)
}

/// 编辑备注（E1：不触发状态变化）。
#[tauri::command]
pub fn update_note(state: State<'_, AppState>, id: String, note: String) -> AppResult<Affected> {
    let mut doc = state.current.lock().expect("current doc mutex poisoned");
    let doc_id = doc.id.clone();
    let tx = doc.db.conn.transaction()?;
    let before = vec![queries::get_node(&tx, &id)?];
    let mut history = state.history.lock().expect("history mutex poisoned");
    let affected = history::run_with_history(&tx, before, &mut history, |tx| {
        queries::update_note(tx, &id, &note, &now())?;
        Ok(Affected {
            upserted: vec![queries::get_node(tx, &id)?],
            removed: Vec::new(),
        })
    })?;
    tx.commit()?;
    state.stats.mark_dirty(&doc_id);
    Ok(affected)
}

/// 切换状态：pending → complete（M1/M2 级联）；done → uncomplete（M3 级联）。
#[tauri::command]
pub fn toggle_status(
    app: AppHandle,
    state: State<'_, AppState>,
    id: String,
) -> AppResult<Affected> {
    let mut doc = state.current.lock().expect("current doc mutex poisoned");
    let doc_id = doc.id.clone();
    let tx = doc.db.conn.transaction()?;
    let node = queries::get_node(&tx, &id)?;
    let mut before = queries::subtree_nodes(&tx, &id)?;
    before.extend(queries::ancestors(&tx, node.parent_id.as_deref())?);
    let mut history = state.history.lock().expect("history mutex poisoned");
    // 本次操作隐式验收过的 run：提交后要通知前端刷新运行账本。
    let mut touched_runs: HashSet<String> = HashSet::new();
    let affected = history::run_with_history(&tx, before, &mut history, |tx| {
        // 手动勾选待验收节点 = 隐式验收；顺手清掉执行态，避免徽标残留。
        if let Some(rid) = node.execution.as_ref().and_then(|e| e.run_id.clone()) {
            runs::set_review(tx, &rid, std::slice::from_ref(&id), "accepted")?;
            touched_runs.insert(rid);
        }
        exec::clear_node(tx, &id)?;
        let mut upserted = match node.status {
            NodeStatus::Pending => propagate::complete(tx, &id)?,
            NodeStatus::Done => propagate::uncomplete(tx, &id)?,
        };
        // 勾选会把整棵子树置 done：后代里仍在「待验收」的节点同样视为隐式验收。
        // 不处理的话，它们会以 done 状态继续挂在运行抽屉的待验收列表里（状态机分叉）。
        let mut cleared: Vec<String> = Vec::new();
        for n in upserted.iter_mut() {
            if n.status != NodeStatus::Done {
                continue;
            }
            let (exec_state, run_id) = match n.execution.as_ref() {
                Some(e) => (e.state, e.run_id.clone()),
                None => continue,
            };
            if exec_state != ExecState::AwaitingReview {
                continue;
            }
            if let Some(rid) = run_id {
                runs::set_review(tx, &rid, std::slice::from_ref(&n.id), "accepted")?;
                touched_runs.insert(rid);
            }
            exec::clear_node(tx, &n.id)?;
            cleared.push(n.id.clone());
        }
        for rid in &touched_runs {
            runs::maybe_mark_reviewed(tx, rid)?;
            exec::sync_run(tx, rid)?;
        }
        // 执行态是在快照之后清掉的：把这些节点重新读一遍，前端才能看到徽标消失。
        for nid in cleared {
            if let Some(slot) = upserted.iter_mut().find(|n| n.id == nid) {
                *slot = queries::get_node(tx, &nid)?;
            }
        }
        Ok(Affected {
            upserted,
            removed: Vec::new(),
        })
    })?;
    tx.commit()?;
    state.stats.mark_dirty(&doc_id);
    // 先释放文档锁再广播：前端收到 run:status 会立刻回读运行账本，
    // 持锁 emit 会让那些读请求排在锁后面自等。
    drop(doc);
    if !touched_runs.is_empty() {
        let run_id = touched_runs.iter().next().cloned().unwrap_or_default();
        let _ = app.emit(
            "run:status",
            serde_json::json!({ "runId": run_id, "reason": "accepted-node" }),
        );
    }
    Ok(affected)
}

/// 物理删除节点前，把它名下的待验收运行记录收口，避免 run 永远卡在 awaiting_review。
/// 单节点删除与剪切多条子树共用，保证两条路径行为一致。
fn close_pending_runs(
    tx: &rusqlite::Transaction<'_>,
    node_ids: &[String],
    ts: &str,
) -> AppResult<()> {
    for nid in node_ids {
        tx.execute(
            "UPDATE run_nodes SET review = 'rejected', reviewed_at = ?2
             WHERE node_id = ?1 AND review = 'pending'",
            rusqlite::params![nid, ts],
        )?;
    }
    tx.execute(
        "UPDATE runs SET status = 'reviewed', reviewed_at = ?1
         WHERE status = 'awaiting_review'
           AND NOT EXISTS (SELECT 1 FROM run_nodes WHERE run_id = runs.id AND review = 'pending')",
        rusqlite::params![ts],
    )?;
    Ok(())
}

/// 删除节点（D1）：物理删除整棵子树；根任务不可删除。
#[tauri::command]
pub fn delete_node(state: State<'_, AppState>, id: String) -> AppResult<Affected> {
    let mut doc = state.current.lock().expect("current doc mutex poisoned");
    let doc_id = doc.id.clone();
    let tx = doc.db.conn.transaction()?;
    let node = queries::get_node(&tx, &id)?;
    if node.parent_id.is_none() {
        return Err(crate::error::AppError::RootProtected);
    }
    let mut before = queries::subtree_nodes(&tx, &id)?;
    before.extend(queries::ancestors(&tx, node.parent_id.as_deref())?);
    let mut history = state.history.lock().expect("history mutex poisoned");
    let affected = history::run_with_history(&tx, before, &mut history, |tx| {
        let ids = queries::subtree_ids(tx, &id)?;
        let ts = now();
        close_pending_runs(tx, &ids, &ts)?;
        let (removed, upserted) = propagate::delete_node(tx, &id)?;
        Ok(Affected { upserted, removed })
    })?;
    tx.commit()?;
    state.stats.mark_dirty(&doc_id);
    Ok(affected)
}

/// 移动节点（MV1）：拖拽移动 / Alt 排序；防环（CC8），新旧两路传播。
#[tauri::command]
pub fn move_node(
    state: State<'_, AppState>,
    id: String,
    new_parent_id: Option<String>,
    position: Option<f64>,
) -> AppResult<Affected> {
    let mut doc = state.current.lock().expect("current doc mutex poisoned");
    let doc_id = doc.id.clone();
    let tx = doc.db.conn.transaction()?;
    let node = queries::get_node(&tx, &id)?;
    if node.parent_id.is_none() || new_parent_id.is_none() {
        return Err(crate::error::AppError::RootProtected);
    }
    let mut before = vec![node.clone()];
    let mut seen: std::collections::HashSet<String> = before.iter().map(|n| n.id.clone()).collect();
    for chain in [
        queries::ancestors(&tx, node.parent_id.as_deref())?,
        queries::ancestors(&tx, new_parent_id.as_deref())?,
    ] {
        for n in chain {
            if seen.insert(n.id.clone()) {
                before.push(n);
            }
        }
    }
    let mut history = state.history.lock().expect("history mutex poisoned");
    let affected = history::run_with_history(&tx, before, &mut history, |tx| {
        let upserted = propagate::move_node(tx, &id, new_parent_id.as_deref(), position)?;
        Ok(Affected {
            upserted,
            removed: Vec::new(),
        })
    })?;
    tx.commit()?;
    state.stats.mark_dirty(&doc_id);
    Ok(affected)
}

/// 折叠/展开（视图状态持久化，不计入撤销历史）。
#[tauri::command]
pub fn set_collapsed(
    state: State<'_, AppState>,
    id: String,
    collapsed: bool,
) -> AppResult<Affected> {
    let mut doc = state.current.lock().expect("current doc mutex poisoned");
    let tx = doc.db.conn.transaction()?;
    let current = queries::get_node(&tx, &id)?;
    // 根任务在 Mind Elixir 中始终展开，不持久化根折叠。
    if !(current.parent_id.is_none() && collapsed) {
        queries::set_collapsed(&tx, &id, collapsed, &now())?;
    }
    let node = queries::get_node(&tx, &id)?;
    tx.commit()?;
    Ok(Affected {
        upserted: vec![node],
        removed: Vec::new(),
    })
}

/// 批量展开（跳转定位：一次性展开祖先链，避免 N 次 IPC 往返）。
#[tauri::command]
pub fn expand_nodes(state: State<'_, AppState>, ids: Vec<String>) -> AppResult<Affected> {
    let mut doc = state.current.lock().expect("current doc mutex poisoned");
    let tx = doc.db.conn.transaction()?;
    let mut upserted = Vec::with_capacity(ids.len());
    for id in &ids {
        queries::set_collapsed(&tx, id, false, &now())?;
        upserted.push(queries::get_node(&tx, id)?);
    }
    tx.commit()?;
    Ok(Affected {
        upserted,
        removed: Vec::new(),
    })
}

/// 折叠/展开全部（视图操作，不计入撤销历史）。
#[tauri::command]
pub fn collapse_all(state: State<'_, AppState>, collapsed: bool) -> AppResult<Affected> {
    let mut doc = state.current.lock().expect("current doc mutex poisoned");
    let tx = doc.db.conn.transaction()?;
    let upserted = queries::collapse_all(&tx, collapsed, &now())?;
    tx.commit()?;
    Ok(Affected {
        upserted,
        removed: Vec::new(),
    })
}

/// 撤销：返回可直接合并的 patch（无历史时为 null）。
#[tauri::command]
pub fn undo(state: State<'_, AppState>) -> AppResult<Option<Affected>> {
    let mut doc = state.current.lock().expect("current doc mutex poisoned");
    let doc_id = doc.id.clone();
    let tx = doc.db.conn.transaction()?;
    let mut history = state.history.lock().expect("history mutex poisoned");
    let patch = history::undo(&tx, &mut history)?;
    tx.commit()?;
    if patch.is_some() {
        state.stats.mark_dirty(&doc_id);
    }
    Ok(patch)
}

/// 重做。
#[tauri::command]
pub fn redo(state: State<'_, AppState>) -> AppResult<Option<Affected>> {
    let mut doc = state.current.lock().expect("current doc mutex poisoned");
    let doc_id = doc.id.clone();
    let tx = doc.db.conn.transaction()?;
    let mut history = state.history.lock().expect("history mutex poisoned");
    let patch = history::redo(&tx, &mut history)?;
    tx.commit()?;
    if patch.is_some() {
        state.stats.mark_dirty(&doc_id);
    }
    Ok(patch)
}

// ───────────────────── 节点复制 / 粘贴（文档内 + 跨文档）─────────────────────
// 剪贴板是 Rust 侧内存快照：切换文档只清撤销历史，不清剪贴板（docs/03 §4）。
// 粘贴保留源节点完成状态（I4 例外），状态传播与历史记录都在同一事务内完成。

/// 复制：把选中节点及其完整子树（含结构与顺序）存入应用内剪贴板。
///
/// 只读操作，不进撤销历史；顺带把缩进纯文本写进系统剪贴板，方便粘到别的应用，
/// 但系统剪贴板写入失败不影响应用内复制（后者才是粘贴的数据源）。
#[tauri::command]
pub fn copy_nodes(state: State<'_, AppState>, ids: Vec<String>) -> AppResult<ClipboardInfo> {
    let doc = state.current.lock().expect("current doc mutex poisoned");
    let index = state.docs.load_index()?;
    let doc_name = index
        .documents
        .iter()
        .find(|d| d.id == doc.id)
        .map(|d| d.name.clone())
        .unwrap_or_default();
    let clip = clipboard::capture(&doc.db.conn, &ids, &doc.id, &doc_name)?;
    let info = clip.info.clone();
    if let Err(err) = crate::commands::agent::write_clipboard_text(&clip.plain_text) {
        eprintln!("写系统剪贴板失败: {err}");
    }
    *state.clipboard.lock().expect("clipboard mutex poisoned") = Some(clip);
    Ok(info)
}

/// 当前剪贴板摘要（无内容时返回 null）：前端据此决定「粘贴」菜单项是否可用。
#[tauri::command]
pub fn clipboard_info(state: State<'_, AppState>) -> AppResult<Option<ClipboardInfo>> {
    let guard = state.clipboard.lock().expect("clipboard mutex poisoned");
    Ok(guard.as_ref().map(|c| c.info.clone()))
}

/// 剪切的事务编排：抓快照 → 同一事务删除全部顶层节点 → 只记一条撤销历史。
///
/// 快照必须先于删除生成，因此剪贴板里的内容与删除前的树完全一致；顶层节点取
/// 快照里 `parent_source_id == None` 的节点（`capture` 已剔除被选中祖先覆盖的后代），
/// 删除路径与 `delete_node` 共用 `close_pending_runs`，不会漏掉运行账本收口。
fn cut_in_db(
    db: &mut Db,
    ids: &[String],
    source_doc_id: &str,
    source_doc_name: &str,
    history: &mut history::History,
) -> AppResult<(clipboard::Clipboard, Affected)> {
    let clip = clipboard::capture(&db.conn, ids, source_doc_id, source_doc_name)?;
    let top_ids: Vec<String> = clip
        .nodes
        .iter()
        .filter(|n| n.parent_source_id.is_none())
        .map(|n| n.source_id.clone())
        .collect();
    if top_ids.is_empty() {
        return Err(AppError::BadRequest("没有选中的节点".into()));
    }

    let tx = db.conn.transaction()?;
    let mut before = Vec::new();
    let mut before_seen = HashSet::new();
    for id in &top_ids {
        let node = queries::get_node(&tx, id)?;
        if node.parent_id.is_none() {
            return Err(AppError::RootProtected);
        }
        for n in queries::subtree_nodes(&tx, id)? {
            if before_seen.insert(n.id.clone()) {
                before.push(n);
            }
        }
        for n in queries::ancestors(&tx, node.parent_id.as_deref())? {
            if before_seen.insert(n.id.clone()) {
                before.push(n);
            }
        }
    }

    let affected = history::run_with_history(&tx, before, history, |tx| {
        let ts = now();
        let mut deleted_ids = Vec::new();
        for id in &top_ids {
            deleted_ids.extend(queries::subtree_ids(tx, id)?);
        }
        close_pending_runs(tx, &deleted_ids, &ts)?;

        let mut removed = Vec::new();
        let mut removed_seen = HashSet::new();
        let mut ancestor_ids = Vec::new();
        let mut ancestor_seen = HashSet::new();
        for id in &top_ids {
            let (removed_here, changed) = propagate::delete_node(tx, id)?;
            for nid in removed_here {
                if removed_seen.insert(nid.clone()) {
                    removed.push(nid);
                }
            }
            for n in changed {
                if ancestor_seen.insert(n.id.clone()) {
                    ancestor_ids.push(n.id);
                }
            }
        }
        // 多次删除可能反复修改同一祖先：统一回读最终状态，避免 redo 拿到中间态。
        let mut upserted = Vec::with_capacity(ancestor_ids.len());
        for id in ancestor_ids {
            upserted.push(queries::get_node(tx, &id)?);
        }
        Ok(Affected { upserted, removed })
    })?;
    tx.commit()?;
    Ok((clip, affected))
}

/// 剪切：把选中节点及其子树存入剪贴板，并在同一事务内从当前文档物理删除。
///
/// 语义与 `copy_nodes` / `paste_nodes` 对齐：剪切本身是「复制 + 删除」；
/// 粘贴时按现有粘贴路径重建新节点，因此 id 重新分配、执行态不随剪切保留。
/// 根任务不可剪切（`RootProtected`）；剪贴板跨文档保留，所以「文档 A 剪切 →
/// 文档 B 粘贴」与复制粘贴走同一套流程。整次剪切只记一条历史，`Cmd+Z` 整体恢复。
#[tauri::command]
pub fn cut_nodes(state: State<'_, AppState>, ids: Vec<String>) -> AppResult<CutResult> {
    let mut doc = state.current.lock().expect("current doc mutex poisoned");
    let doc_id = doc.id.clone();
    let index = state.docs.load_index()?;
    let doc_name = index
        .documents
        .iter()
        .find(|d| d.id == doc_id)
        .map(|d| d.name.clone())
        .unwrap_or_default();
    let mut history = state.history.lock().expect("history mutex poisoned");
    let (clip, affected) = cut_in_db(&mut doc.db, &ids, &doc_id, &doc_name, &mut history)?;
    let info = clip.info.clone();
    if let Err(err) = crate::commands::agent::write_clipboard_text(&clip.plain_text) {
        eprintln!("写系统剪贴板失败: {err}");
    }
    *state.clipboard.lock().expect("clipboard mutex poisoned") = Some(clip);
    state.stats.mark_dirty(&doc_id);
    Ok(CutResult { info, affected })
}

/// 粘贴：把剪贴板里的所有顶层节点挂为 `parent_id` 的子节点，子孙按原结构整棵重建。
///
/// - 单根模型：绝不会产生第二个根；
/// - 新节点继承源节点的 `status` / `completed_at`（I4 例外）；子树内部原本满足 I2，
///   目标节点与祖先链由 `propagate_upward` 重算：全 done 子树保持父 done，
///   含 pending 子树则让已完成的父回退 pending（CC9）；
/// - 执行态不复制；目标节点折叠时自动展开，保证结果立即可见；
/// - 整次粘贴是一次历史记录，撤销时删除全部新节点并恢复祖先状态。
#[tauri::command]
pub fn paste_nodes(state: State<'_, AppState>, parent_id: String) -> AppResult<PasteResult> {
    let mut doc = state.current.lock().expect("current doc mutex poisoned");
    let doc_id = doc.id.clone();
    let clip = state
        .clipboard
        .lock()
        .expect("clipboard mutex poisoned")
        .clone()
        .ok_or_else(|| AppError::BadRequest("剪贴板为空，请先复制节点".into()))?;
    if clip.nodes.is_empty() {
        return Err(AppError::BadRequest("剪贴板为空，请先复制节点".into()));
    }

    let tx = doc.db.conn.transaction()?;
    let _ = queries::get_node(&tx, &parent_id)?; // 目标必须存在
    let before = queries::ancestors(&tx, Some(&parent_id))?;
    let base_position = queries::next_position(&tx, Some(&parent_id))?;
    let ts = now();
    let (new_nodes, new_ids) = clipboard::materialize(&clip, &parent_id, base_position, &ts);

    let mut history = state.history.lock().expect("history mutex poisoned");
    let affected = history::run_with_history(&tx, before, &mut history, |tx| {
        for node in &new_nodes {
            queries::insert_node(tx, node)?;
        }
        queries::set_collapsed(tx, &parent_id, false, &ts)?;
        let mut upserted = new_nodes.clone();
        upserted.push(queries::get_node(tx, &parent_id)?);
        upserted.append(&mut propagate::propagate_upward(tx, Some(&parent_id))?);
        // 同一节点可能被传播再次写入：逆序去重，保留最新的一份快照。
        let mut seen = HashSet::new();
        let mut dedup = Vec::with_capacity(upserted.len());
        for node in upserted.into_iter().rev() {
            if seen.insert(node.id.clone()) {
                dedup.push(node);
            }
        }
        dedup.reverse();
        Ok(Affected {
            upserted: dedup,
            removed: Vec::new(),
        })
    })?;
    tx.commit()?;
    state.stats.mark_dirty(&doc_id);
    Ok(PasteResult { new_ids, affected })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn db() -> Db {
        Db::open_in_memory().unwrap()
    }

    fn create(db: &mut Db, parent: Option<&str>, content: &str) -> String {
        let tx = db.conn.unchecked_transaction().unwrap();
        let (id, _) = propagate::create_node_at(&tx, parent, content, None).unwrap();
        tx.commit().unwrap();
        id
    }

    fn status(db: &Db, id: &str) -> NodeStatus {
        queries::get_node(&db.conn, id).unwrap().status
    }

    /// CUT1：剪切 = 抓快照 + 物理删除；祖先按 I2 重算，撤销一次恢复整棵子树。
    #[test]
    fn cut01_removes_subtree_and_undo_restores_it() {
        let mut db = db();
        let root = create(&mut db, None, "R");
        let a = create(&mut db, Some(&root), "A");
        let _b = create(&mut db, Some(&a), "B");
        let c = create(&mut db, Some(&root), "C");
        {
            let tx = db.conn.unchecked_transaction().unwrap();
            propagate::complete(&tx, &c).unwrap();
            tx.commit().unwrap();
        }
        assert_eq!(status(&db, &root), NodeStatus::Pending, "A 仍 pending");

        let mut history = crate::history::History::new();
        let (clip, affected) = cut_in_db(
            &mut db,
            std::slice::from_ref(&a),
            "doc",
            "文档",
            &mut history,
        )
        .unwrap();
        assert_eq!(clip.info.node_count, 1);
        assert_eq!(clip.info.total_count, 2);
        assert_eq!(clip.info.summary, "A");
        assert_eq!(clip.info.source_doc_name, "文档");
        assert!(matches!(
            queries::get_node(&db.conn, &a),
            Err(AppError::NodeNotFound(_))
        ));
        assert_eq!(queries::all_nodes(&db.conn).unwrap().len(), 2, "只剩根与 C");
        assert_eq!(
            status(&db, &root),
            NodeStatus::Done,
            "A 删除后只剩 done 的 C"
        );
        assert_eq!(affected.removed.len(), 2);
        assert!(
            affected
                .upserted
                .iter()
                .any(|n| n.id == root && n.status == NodeStatus::Done)
        );

        let tx = db.conn.unchecked_transaction().unwrap();
        let patch = crate::history::undo(&tx, &mut history).unwrap().unwrap();
        tx.commit().unwrap();
        assert!(patch.removed.is_empty());
        assert_eq!(queries::all_nodes(&db.conn).unwrap().len(), 4);
        assert_eq!(status(&db, &root), NodeStatus::Pending);
        let restored = queries::get_node(&db.conn, &a).unwrap();
        assert_eq!(restored.parent_id.as_deref(), Some(root.as_str()));
        assert_eq!(queries::child_count(&db.conn, &a).unwrap(), 1, "B 也恢复");

        let tx = db.conn.unchecked_transaction().unwrap();
        crate::history::redo(&tx, &mut history).unwrap().unwrap();
        tx.commit().unwrap();
        assert_eq!(
            queries::all_nodes(&db.conn).unwrap().len(),
            2,
            "重做再次删除子树"
        );
        assert_eq!(status(&db, &root), NodeStatus::Done);
        assert!(matches!(
            queries::get_node(&db.conn, &a),
            Err(AppError::NodeNotFound(_))
        ));
    }

    /// CUT2：多选时后代去重；一次剪切只记一条历史，撤销整体恢复。
    #[test]
    fn cut02_multiple_selection_dedups_descendants_and_is_one_history_entry() {
        let mut db = db();
        let root = create(&mut db, None, "R");
        let a = create(&mut db, Some(&root), "A");
        let b = create(&mut db, Some(&a), "B");
        let c = create(&mut db, Some(&root), "C");
        let d = create(&mut db, Some(&root), "D");

        let mut history = crate::history::History::new();
        let (clip, affected) = cut_in_db(
            &mut db,
            &[a.clone(), b.clone(), c.clone()],
            "doc",
            "文档",
            &mut history,
        )
        .unwrap();
        assert_eq!(clip.info.node_count, 2, "顶层 A + C");
        assert_eq!(clip.info.total_count, 3, "A、B、C");
        assert_eq!(clip.info.summary, "A 等 2 项");
        let left: Vec<String> = queries::all_nodes(&db.conn)
            .unwrap()
            .into_iter()
            .map(|n| n.id)
            .collect();
        assert_eq!(left.len(), 2, "只剩根与 D");
        assert!(left.contains(&root));
        assert!(left.contains(&d));
        assert_eq!(affected.removed.len(), 3);

        let tx = db.conn.unchecked_transaction().unwrap();
        crate::history::undo(&tx, &mut history).unwrap().unwrap();
        tx.commit().unwrap();
        assert_eq!(queries::all_nodes(&db.conn).unwrap().len(), 5);
        assert_eq!(
            queries::get_node(&db.conn, &b)
                .unwrap()
                .parent_id
                .as_deref(),
            Some(a.as_str())
        );
    }

    /// CUT3：根任务不可剪切；即使选区里还有普通节点，也整体拒绝且不落历史。
    #[test]
    fn cut03_root_is_protected_and_nothing_changes() {
        let mut db = db();
        let root = create(&mut db, None, "R");
        let a = create(&mut db, Some(&root), "A");
        let mut history = crate::history::History::new();

        let err = cut_in_db(
            &mut db,
            &[root.clone(), a.clone()],
            "doc",
            "文档",
            &mut history,
        )
        .unwrap_err();
        assert!(matches!(err, AppError::RootProtected));
        assert_eq!(queries::all_nodes(&db.conn).unwrap().len(), 2);
        assert!(history.undo().is_none(), "拒绝剪切不能留下历史");
    }

    /// CUT4：剪贴板快照保留完成状态；粘贴重建出来的节点仍是 done，执行态不复制。
    #[test]
    fn cut04_clipboard_preserves_done_status() {
        let mut db = db();
        let root = create(&mut db, None, "R");
        let a = create(&mut db, Some(&root), "A");
        let b = create(&mut db, Some(&a), "B");
        {
            let tx = db.conn.unchecked_transaction().unwrap();
            propagate::complete(&tx, &b).unwrap();
            tx.commit().unwrap();
        }
        assert_eq!(status(&db, &a), NodeStatus::Done);

        let mut history = crate::history::History::new();
        let (clip, _) = cut_in_db(&mut db, &[a], "doc", "文档", &mut history).unwrap();
        assert!(clip.nodes.iter().all(|n| n.status == NodeStatus::Done));
        assert!(clip.nodes.iter().all(|n| n.completed_at.is_some()));

        let (nodes, new_ids) =
            clipboard::materialize(&clip, "TARGET", 1024.0, "2026-01-01T00:00:00Z");
        assert_eq!(new_ids.len(), 1);
        assert!(nodes.iter().all(|n| n.status == NodeStatus::Done));
        assert!(nodes.iter().all(|n| n.execution.is_none()));
    }

    /// CUT5：空选区 / 不存在的节点要在动数据库之前失败，不能剪出半截。
    #[test]
    fn cut05_rejects_empty_and_missing_ids_without_side_effects() {
        let mut db = db();
        let root = create(&mut db, None, "R");
        let _ = create(&mut db, Some(&root), "A");
        let mut history = crate::history::History::new();

        assert!(matches!(
            cut_in_db(&mut db, &[], "doc", "文档", &mut history),
            Err(AppError::BadRequest(_))
        ));
        assert!(matches!(
            cut_in_db(
                &mut db,
                &["missing".to_string()],
                "doc",
                "文档",
                &mut history
            ),
            Err(AppError::NodeNotFound(_))
        ));
        assert_eq!(queries::all_nodes(&db.conn).unwrap().len(), 2);
        assert!(history.undo().is_none());
    }
}
