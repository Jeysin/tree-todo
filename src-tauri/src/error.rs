use serde::{Serialize, ser::SerializeStruct};

/// 统一错误类型（docs/01 D6）：带错误码，便于前端做 i18n 与分支处理。
#[derive(Debug, thiserror::Error)]
pub enum AppError {
    #[error("数据库错误: {0}")]
    Db(#[from] rusqlite::Error),

    #[error("IO 错误: {0}")]
    Io(#[from] std::io::Error),

    #[error("节点不存在: {0}")]
    NodeNotFound(String),

    /// v0.2 拖拽移动时使用：不允许把节点移动到它自己的子树内（docs/02 CC8）。
    #[error("不允许把节点移动到它自己的子树内")]
    CyclicMove,

    /// 导入文件格式错误（docs/02 §5）。
    #[error("导入文件格式错误: {0}")]
    ImportFormat(String),

    /// 多文档：至少需要保留一个文档（docs/05 M3）。
    #[error("至少需要保留一个文档")]
    LastDocument,

    /// 单根模型：根任务不可删除、不可移动。
    #[error("根任务不可删除或移动")]
    RootProtected,

    /// 文档由更高版本创建：只读打开，不迁移。
    #[error("此文档由更高版本创建（schema v{0}），请升级应用后再打开")]
    SchemaTooNew(u32),

    /// 迁移失败（校验不通过 / 数据异常）。
    #[error("数据迁移失败: {0}")]
    Migration(String),

    #[error("运行记录不存在: {0}")]
    RunNotFound(String),

    #[error("参数错误: {0}")]
    BadRequest(String),

    /// WebDAV 备份（docs/14）。
    #[error("备份配置错误: {0}")]
    BackupConfig(String),

    #[error("备份网络错误: {0}")]
    BackupNetwork(String),

    #[error("WebDAV 请求失败（HTTP {status}）: {message}")]
    BackupRemote { status: u16, message: String },

    #[error("备份格式错误: {0}")]
    BackupFormat(String),

    #[error("已有备份或恢复任务正在进行")]
    BackupBusy,
}

impl Serialize for AppError {
    fn serialize<S>(&self, serializer: S) -> Result<S::Ok, S::Error>
    where
        S: serde::Serializer,
    {
        let code = match self {
            AppError::Db(_) => "Db",
            AppError::Io(_) => "Io",
            AppError::NodeNotFound(_) => "NodeNotFound",
            AppError::CyclicMove => "CyclicMove",
            AppError::ImportFormat(_) => "ImportFormat",
            AppError::LastDocument => "LastDocument",
            AppError::RootProtected => "RootProtected",
            AppError::SchemaTooNew(_) => "SchemaTooNew",
            AppError::Migration(_) => "Migration",
            AppError::RunNotFound(_) => "RunNotFound",
            AppError::BadRequest(_) => "BadRequest",
            AppError::BackupConfig(_) => "BackupConfig",
            AppError::BackupNetwork(_) => "BackupNetwork",
            AppError::BackupRemote { .. } => "BackupRemote",
            AppError::BackupFormat(_) => "BackupFormat",
            AppError::BackupBusy => "BackupBusy",
        };
        let mut s = serializer.serialize_struct("AppError", 2)?;
        s.serialize_field("code", code)?;
        s.serialize_field("message", &self.to_string())?;
        s.end()
    }
}

pub type AppResult<T> = Result<T, AppError>;
