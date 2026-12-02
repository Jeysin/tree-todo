/**
 * 归档相关的纯函数（v2.2）：
 * - 归档状态判定：自身标记或任一祖先目录标记；
 * - 活动树过滤：侧栏 / 拖拽目标只保留未归档条目；
 * - 归档页日期分组：本地自然日、归档时间倒序。
 */
import { getLang, t } from '../i18n';
import type { ArchiveItem, DocMeta, FolderMeta } from '../ipc/types';

/** 目录自身或任一祖先是否归档。 */
export function isFolderArchived(folderId: string | null, folders: FolderMeta[]): boolean {
  if (!folderId) return false;
  const byId = new Map(folders.map(f => [f.id, f]));
  const seen = new Set<string>();
  let cursor: string | null = folderId;
  while (cursor && !seen.has(cursor)) {
    seen.add(cursor);
    const folder = byId.get(cursor);
    if (!folder) return false;
    if (folder.archivedAt) return true;
    cursor = folder.parentId;
  }
  return false;
}

/** 文档自身归档，或所在目录被归档。 */
export function isDocArchived(doc: DocMeta, folders: FolderMeta[]): boolean {
  return !!doc.archivedAt || isFolderArchived(doc.folderId, folders);
}

/**
 * 过滤出活动文档 / 活动目录：归档目录的**整棵子树**都要排除。
 * 不能只过滤带标记的条目，否则子目录会在父级消失后被提升到根层级。
 */
export function splitActiveTree(
  documents: DocMeta[],
  folders: FolderMeta[],
): { activeDocuments: DocMeta[]; activeFolders: FolderMeta[] } {
  const byId = new Map(folders.map(f => [f.id, f]));
  const memo = new Map<string, boolean>();

  const folderArchived = (id: string, visiting: Set<string>): boolean => {
    const cached = memo.get(id);
    if (cached !== undefined) return cached;
    if (visiting.has(id)) return false;
    const folder = byId.get(id);
    if (!folder) return false;
    if (folder.archivedAt) {
      memo.set(id, true);
      return true;
    }
    visiting.add(id);
    const inherited = folder.parentId ? folderArchived(folder.parentId, visiting) : false;
    visiting.delete(id);
    memo.set(id, inherited);
    return inherited;
  };

  const activeFolders = folders.filter(f => !folderArchived(f.id, new Set()));
  const activeDocuments = documents.filter(
    d => !d.archivedAt && !(d.folderId ? folderArchived(d.folderId, new Set()) : false),
  );
  return { activeDocuments, activeFolders };
}

export interface ArchiveDayGroup {
  /** 本地日期 YYYY-MM-DD；非法时间戳为 "unknown"。 */
  key: string;
  /** 今日 / 昨日 / 10月01日 / 2025年1月2日 */
  label: string;
  items: ArchiveItem[];
}

const pad2 = (n: number): string => String(n).padStart(2, '0');

const startOfDay = (d: Date): number =>
  new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();

function dayLabel(date: Date, now: Date): string {
  const diffDays = Math.round((startOfDay(now) - startOfDay(date)) / 86400000);
  if (diffDays === 0) return t('今日');
  if (diffDays === 1) return t('昨日');
  if (getLang() === 'en') {
    return date.toLocaleDateString('en-US', {
      month: 'short',
      day: 'numeric',
      ...(date.getFullYear() === now.getFullYear() ? {} : { year: 'numeric' }),
    });
  }
  if (date.getFullYear() === now.getFullYear()) {
    return `${pad2(date.getMonth() + 1)}月${pad2(date.getDate())}日`;
  }
  return `${date.getFullYear()}年${date.getMonth() + 1}月${date.getDate()}日`;
}

/** 按本地自然日分组；组间与组内都保持归档时间倒序。 */
export function groupArchiveByDay(items: ArchiveItem[], now = new Date()): ArchiveDayGroup[] {
  const sorted = [...items].sort((a, b) => {
    const ta = Date.parse(a.archivedAt);
    const tb = Date.parse(b.archivedAt);
    if (Number.isNaN(ta) && Number.isNaN(tb)) return 0;
    if (Number.isNaN(ta)) return 1;
    if (Number.isNaN(tb)) return -1;
    return tb - ta;
  });

  const groups: ArchiveDayGroup[] = [];
  const byKey = new Map<string, ArchiveDayGroup>();
  for (const item of sorted) {
    const date = new Date(item.archivedAt);
    const valid = !Number.isNaN(date.getTime());
    const key = valid
      ? `${date.getFullYear()}-${pad2(date.getMonth() + 1)}-${pad2(date.getDate())}`
      : 'unknown';
    let group = byKey.get(key);
    if (!group) {
      group = { key, label: valid ? dayLabel(date, now) : t('日期未知'), items: [] };
      byKey.set(key, group);
      groups.push(group);
    }
    group.items.push(item);
  }
  return groups;
}

/** 归档条目的时刻（HH:mm，与项目现有 24 小时制一致）。 */
export function formatArchiveClock(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '';
  return `${pad2(date.getHours())}:${pad2(date.getMinutes())}`;
}
