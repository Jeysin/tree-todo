import { useEffect, useState } from 'react';
import { X } from 'lucide-react';

import { AppIcon } from './AppIcon';
import { useT } from '../i18n';
import { ipc } from '../ipc';
import { useUiStore } from '../stores/uiStore';
import { useUpdateStore } from '../stores/updateStore';

/** 帮助 → 关于：版本、发布页与检查更新。 */
export function AboutDialog() {
  const t = useT();
  const open = useUiStore(s => s.aboutOpen);
  const setOpen = useUiStore(s => s.setAboutOpen);
  const checkUpdate = useUpdateStore(s => s.check);
  const openDownloadPage = useUpdateStore(s => s.openDownloadPage);
  const [version, setVersion] = useState('');

  useEffect(() => {
    if (!open) return;
    void ipc
      .getAppVersion()
      .then(v => setVersion(v))
      .catch(() => {});
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpen(false);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, setOpen]);

  if (!open) return null;

  const close = () => setOpen(false);
  const check = () => {
    close();
    void checkUpdate({ manual: true });
  };

  return (
    <div
      className="fixed inset-0 z-[100] flex items-center justify-center bg-black/45 p-6"
      onMouseDown={e => {
        if (e.target === e.currentTarget) close();
      }}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="about-dialog-title"
        className="w-[380px] max-w-full overflow-hidden rounded-xl border border-border bg-elevated shadow-2xl"
      >
        <header className="flex h-11 items-center justify-between border-b border-border px-4">
          <h2 id="about-dialog-title" className="text-[13px] font-medium text-primary">
            {t('关于 Tree Todo')}
          </h2>
          <button
            onClick={close}
            className="flex h-7 w-7 items-center justify-center rounded-md text-muted transition-colors hover:bg-base hover:text-primary"
            title={t('关闭')}
            aria-label={t('关闭')}
          >
            <X className="h-4 w-4" />
          </button>
        </header>

        <div className="px-5 py-5">
          <div className="flex items-center gap-3">
            <AppIcon size={44} />
            <div className="min-w-0">
              <div className="text-[16px] font-semibold tracking-tight text-primary">Tree Todo</div>
              <div className="mt-0.5 text-[11.5px] tabular-nums text-muted">
                {t('版本')} v{version || '…'}
              </div>
            </div>
          </div>

          <p className="mt-4 text-[12.5px] leading-5 text-muted">
            {t('本地优先的树形待办工具，数据保存在本机。')}
          </p>

          <div className="mt-5 flex items-center justify-between gap-2">
            <button
              onClick={() => void openDownloadPage().catch(() => {})}
              className="text-[12px] text-muted underline decoration-border underline-offset-2 transition-colors hover:text-primary"
            >
              {t('查看发布页')}
            </button>
            <div className="flex items-center gap-2">
              <button
                onClick={close}
                className="h-8 rounded-md border border-border px-3 text-[12.5px] text-muted transition-colors hover:bg-base hover:text-primary"
              >
                {t('关闭')}
              </button>
              <button
                onClick={check}
                className="h-8 rounded-md bg-accent px-3 text-[12.5px] font-medium text-white transition-opacity hover:opacity-90"
              >
                {t('检查更新')}
              </button>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
