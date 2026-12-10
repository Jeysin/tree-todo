/**
 * WebDAV 备份状态（docs/14）：配置、运行状态、手动操作。
 * 数据真相在 Rust；这里只做设置页展示与操作编排。
 */
import { create } from 'zustand';
import { listen } from '@tauri-apps/api/event';

import { ipc } from '../ipc';
import type {
  BackupConfigInput,
  BackupConfigView,
  BackupRunResult,
  BackupStatus,
  BackupTestResult,
  RemoteBackup,
  RestoreStageResult,
} from '../ipc/types';

interface BackupState {
  config: BackupConfigView | null;
  status: BackupStatus | null;
  loading: boolean;
  saving: boolean;
  testing: boolean;
  backingUp: boolean;
  restoring: boolean;

  load: () => Promise<void>;
  refreshStatus: () => Promise<void>;
  save: (input: BackupConfigInput) => Promise<BackupConfigView>;
  test: (input: BackupConfigInput) => Promise<BackupTestResult>;
  backupNow: () => Promise<BackupRunResult>;
  listRemote: () => Promise<RemoteBackup[]>;
  stageRestore: (fileName: string) => Promise<RestoreStageResult>;
}

let listening = false;

export const useBackupStore = create<BackupState>((set, get) => ({
  config: null,
  status: null,
  loading: false,
  saving: false,
  testing: false,
  backingUp: false,
  restoring: false,

  async load() {
    set({ loading: true });
    try {
      const [config, status] = await Promise.all([ipc.getBackupConfig(), ipc.getBackupStatus()]);
      set({ config, status });
    } finally {
      set({ loading: false });
    }
  },

  async refreshStatus() {
    try {
      const status = await ipc.getBackupStatus();
      set({ status });
      // 自动备份成功后配置视图里的最近备份时间也要刷新。
      const config = get().config;
      if (config) set({ config: { ...config, ...status } });
    } catch (e) {
      console.error('getBackupStatus failed', e);
    }
  },

  async save(input) {
    set({ saving: true });
    try {
      const config = await ipc.saveBackupConfig(input);
      set({ config, status: { ...(get().status ?? config), ...config } });
      return config;
    } finally {
      set({ saving: false });
    }
  },

  async test(input) {
    set({ testing: true });
    try {
      return await ipc.testBackupConnection(input);
    } finally {
      set({ testing: false });
    }
  },

  async backupNow() {
    set({ backingUp: true });
    try {
      const result = await ipc.backupNow();
      await get().refreshStatus();
      return result;
    } finally {
      set({ backingUp: false });
    }
  },

  async listRemote() {
    return ipc.listRemoteBackups();
  },

  async stageRestore(fileName) {
    set({ restoring: true });
    try {
      const result = await ipc.restoreBackup(fileName);
      await get().refreshStatus();
      return result;
    } finally {
      set({ restoring: false });
    }
  },
}));

/** 订阅后端状态事件；只注册一次。 */
export function initBackupEvents(): () => void {
  if (listening) return () => {};
  listening = true;
  const off = listen<BackupStatus>('backup:status', event => {
    const status = event.payload;
    const config = useBackupStore.getState().config;
    useBackupStore.setState({
      status,
      ...(config ? { config: { ...config, ...status } } : {}),
    });
  });
  return () => {
    listening = false;
    void off.then(unlisten => unlisten()).catch(() => {});
  };
}
