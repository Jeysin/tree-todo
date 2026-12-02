import { create } from 'zustand';

/** 跨组件的轻量 UI 状态：标题栏菜单需要打开 TopBar 里的快捷键面板 / 关于弹窗。 */
interface UiState {
  shortcutHelpOpen: boolean;
  aboutOpen: boolean;
  setShortcutHelpOpen: (open: boolean) => void;
  setAboutOpen: (open: boolean) => void;
}

export const useUiStore = create<UiState>(set => ({
  shortcutHelpOpen: false,
  aboutOpen: false,
  setShortcutHelpOpen: open => set({ shortcutHelpOpen: open }),
  setAboutOpen: open => set({ aboutOpen: open }),
}));
