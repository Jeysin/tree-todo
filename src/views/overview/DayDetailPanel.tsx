/**
 * 当日明细（docs/13 §3.7）：完成 / 创建两套口径，点行跳到对应文档并定位节点。
 * 点热力图格子或柱状图柱子只切换日期，不改变这里自己的口径。
 */
import { Loader2 } from 'lucide-react';

import { locale, useT } from '../../i18n';
import { formatDateCN } from '../../lib/heatmap';
import { useOverviewStore } from '../../stores/overviewStore';
import { useTodoStore } from '../../stores/todoStore';
import { MetricToggle } from './MetricToggle';

function timeOf(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '--:--';
  return date.toLocaleTimeString(locale(), {
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  });
}

export function DayDetailPanel({ wide = false }: { wide?: boolean }) {
  const t = useT();
  const selectedDate = useOverviewStore(s => s.selectedDate);
  const detail = useOverviewStore(s => s.detail);
  const loading = useOverviewStore(s => s.detailLoading);
  const metric = useOverviewStore(s => s.metric);
  const setMetric = useOverviewStore(s => s.setMetric);
  const days = useOverviewStore(s => s.response?.days);
  const switchDocument = useTodoStore(s => s.switchDocument);
  const revealNode = useTodoStore(s => s.revealNode);

  const dayCount = selectedDate ? days?.find(day => day.date === selectedDate) : undefined;
  const doneCount = dayCount?.leafDone ?? 0;
  const createdCount = dayCount?.leafCreated ?? 0;
  // 切换口径时旧请求的结果可能还在 store 里；先按 kind 过滤，避免短暂显示错口径的行。
  const visibleDetail = detail.filter(item => item.kind === metric);

  const open = async (docId: string, nodeId: string) => {
    await switchDocument(docId);
    await revealNode(nodeId);
  };

  return (
    <section
      className={[
        'flex flex-col rounded-xl border border-border bg-surface p-4',
        wide ? 'h-full min-h-[420px]' : 'max-h-[520px]',
      ].join(' ')}
    >
      <header className="shrink-0 border-b border-border/70 pb-2.5">
        <div className="flex items-center justify-between gap-2">
          <h2 className="shrink-0 text-[13px] font-semibold text-primary">{t('当日明细')}</h2>
          <MetricToggle
            value={metric}
            onChange={setMetric}
            ariaLabel={t('明细口径')}
            counts={{ done: doneCount, created: createdCount }}
          />
        </div>
        <p className="mt-1 truncate text-[11px] text-muted">
          {selectedDate ? formatDateCN(selectedDate) : t('选择一天')}
        </p>
      </header>

      <div className="min-h-0 flex-1 overflow-y-auto pt-1">
        {loading && visibleDetail.length === 0 ? (
          <div className="py-8 text-center text-[12px] text-muted">{t('读取中…')}</div>
        ) : visibleDetail.length === 0 ? (
          <div className="py-8 text-center">
            <p className="text-[12px] text-muted">
              {metric === 'done' ? t('这天没有完成记录') : t('这天没有创建记录')}
            </p>
            <p className="mt-1 text-[11px] text-muted/70">
              {metric === 'done'
                ? t('勾选一个叶子任务，这里就会亮起来')
                : t('新建一个叶子任务，这里就会出现记录')}
            </p>
          </div>
        ) : (
          <table className="w-full table-fixed border-collapse text-left">
            <thead>
              <tr className="text-[10.5px] text-muted">
                <th className="sticky top-0 z-10 w-[44px] bg-surface py-1.5 font-medium">
                  {t('时间')}
                </th>
                <th className="sticky top-0 z-10 bg-surface py-1.5 font-medium">{t('任务')}</th>
                <th className="sticky top-0 z-10 w-[92px] bg-surface py-1.5 font-medium">
                  {t('所属文档')}
                </th>
              </tr>
            </thead>
            <tbody>
              {visibleDetail.map(item => (
                <tr
                  key={`${item.docId}-${item.nodeId}`}
                  tabIndex={0}
                  title={t('在「{name}」中定位', { name: item.docName })}
                  onClick={() => void open(item.docId, item.nodeId)}
                  onKeyDown={e => {
                    if (e.key === 'Enter' || e.key === ' ') {
                      e.preventDefault();
                      void open(item.docId, item.nodeId);
                    }
                  }}
                  className="h-9 cursor-pointer border-t border-border/40 transition-colors hover:bg-base focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-accent/60"
                >
                  <td className="align-middle text-[11px] tabular-nums text-muted">
                    {timeOf(item.time)}
                  </td>
                  <td className="align-middle pr-2">
                    <div className="flex min-w-0 items-center gap-1.5">
                      {metric === 'created' && (
                        <span
                          aria-label={item.status === 'done' ? t('已完成') : t('待办')}
                          title={item.status === 'done' ? t('已完成') : t('待办')}
                          className={[
                            'h-[5px] w-[5px] shrink-0 rounded-full',
                            item.status === 'done' ? 'bg-success' : 'bg-muted/40',
                          ].join(' ')}
                        />
                      )}
                      <span
                        className="truncate text-[12.5px] leading-5 text-primary"
                        title={item.content}
                      >
                        {item.content}
                      </span>
                    </div>
                  </td>
                  <td className="align-middle">
                    <span className="block truncate text-[10.5px] text-muted" title={item.docName}>
                      {item.docName}
                    </span>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>

      <div className="mt-3 flex shrink-0 items-center justify-between gap-2 border-t border-border/70 pt-2.5 text-[10.5px] leading-4 text-muted/80">
        <span>{t('只统计当前仍存在的叶子任务；删除任务或把文档移入回收站，对应数字会减少。')}</span>
        {loading && visibleDetail.length > 0 && (
          <Loader2 className="h-3 w-3 shrink-0 animate-spin text-muted" />
        )}
      </div>
    </section>
  );
}
