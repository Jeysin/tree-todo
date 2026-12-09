/** 完成 / 创建口径分段控件（柱状图与明细表共用）。 */
import { useT } from '../../i18n';
import type { OverviewMetric } from '../../ipc/types';

interface Props {
  value: OverviewMetric;
  onChange: (metric: OverviewMetric) => void;
  ariaLabel: string;
  /** 传入后在标签里同时显示数量，避免另起一行重复展示。 */
  counts?: { done: number; created: number };
}

export function MetricToggle({ value, onChange, ariaLabel, counts }: Props) {
  const t = useT();
  return (
    <div
      role="radiogroup"
      aria-label={ariaLabel}
      className="flex h-7 shrink-0 items-center rounded-md border border-border bg-base p-0.5"
    >
      <Button
        active={value === 'done'}
        label={counts ? t('完成 {n}', { n: counts.done }) : t('完成')}
        onClick={() => onChange('done')}
      />
      <Button
        active={value === 'created'}
        label={counts ? t('创建 {n}', { n: counts.created }) : t('创建')}
        onClick={() => onChange('created')}
      />
    </div>
  );
}

function Button({
  active,
  label,
  onClick,
}: {
  active: boolean;
  label: string;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      role="radio"
      aria-checked={active}
      onClick={onClick}
      className={[
        'h-6 rounded px-2 text-[11px] capitalize transition-colors',
        active ? 'bg-surface text-primary shadow-sm' : 'text-muted hover:text-primary',
      ].join(' ')}
    >
      {label}
    </button>
  );
}
