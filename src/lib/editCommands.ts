import { t } from '../i18n';
import { ipc } from '../ipc';
import { useTodoStore } from '../stores/todoStore';

export type EditCommand = 'undo' | 'redo' | 'cut' | 'copy' | 'paste';

/** 输入框 / textarea / contenteditable 都按文本编辑处理。 */
export function isEditableElement(el: Element | null): el is HTMLElement {
  if (!(el instanceof HTMLElement)) return false;
  return el.tagName === 'INPUT' || el.tagName === 'TEXTAREA' || el.isContentEditable;
}

function inputSelection(el: HTMLInputElement | HTMLTextAreaElement): [number, number] {
  const start = el.selectionStart ?? el.value.length;
  const end = el.selectionEnd ?? start;
  return start < end ? [start, end] : [end, start];
}

/** 焦点在文本控件里时的选中文本；没有选中返回空串。 */
export function selectedText(el: Element | null): string {
  if (!isEditableElement(el)) return '';
  if (el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement) {
    const [start, end] = inputSelection(el);
    return el.value.slice(start, end);
  }
  return window.getSelection()?.toString() ?? '';
}

export function hasTextSelection(el: Element | null): boolean {
  return selectedText(el).length > 0;
}

/** 文本控件里的删除选中内容；execCommand 能正确触发 React 的 input 事件。 */
function deleteTextSelection(el: HTMLElement): void {
  if (document.execCommand('delete')) return;
  if (el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement) {
    const [start, end] = inputSelection(el);
    el.setRangeText('', start, end, 'end');
    el.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'deleteContentBackward' }));
    return;
  }
  const sel = window.getSelection();
  if (!sel || sel.rangeCount === 0) return;
  sel.getRangeAt(0).deleteContents();
  el.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'deleteContentBackward' }));
}

/** 向文本控件插入文本；优先走 WebView 的 insertText，失败再按控件类型兜底。 */
function insertText(el: HTMLElement, text: string): void {
  if (!text) return;
  el.focus();
  if (document.execCommand('insertText', false, text)) return;
  if (el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement) {
    const [start, end] = inputSelection(el);
    el.setRangeText(text, start, end, 'end');
    el.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'insertText', data: text }));
    return;
  }
  const sel = window.getSelection();
  if (!sel || sel.rangeCount === 0) return;
  const range = sel.getRangeAt(0);
  range.deleteContents();
  const node = document.createTextNode(text);
  range.insertNode(node);
  range.setStartAfter(node);
  range.collapse(true);
  sel.removeAllRanges();
  sel.addRange(range);
  el.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'insertText', data: text }));
}

async function runTextCommand(command: EditCommand, el: HTMLElement): Promise<void> {
  el.focus();
  if (command === 'undo' || command === 'redo') {
    document.execCommand(command);
    return;
  }
  if (command === 'copy') {
    const text = selectedText(el);
    if (text) await ipc.copyText(text);
    return;
  }
  if (command === 'cut') {
    const text = selectedText(el);
    if (!text) return;
    await ipc.copyText(text);
    deleteTextSelection(el);
    return;
  }
  const text = await ipc.readClipboardText();
  if (text) insertText(el, text);
}

/**
 * 编辑菜单的统一入口：焦点在文本控件时按文本编辑，否则按节点编辑。
 * target 由标题栏在菜单打开前捕获，避免点击菜单导致输入框失焦。
 */
export async function runEditCommand(
  command: EditCommand,
  target?: HTMLElement | null,
): Promise<void> {
  const candidate =
    target && target.isConnected
      ? target
      : document.activeElement instanceof HTMLElement
        ? document.activeElement
        : null;

  if (isEditableElement(candidate)) {
    try {
      await runTextCommand(command, candidate);
    } catch (e) {
      console.error('text edit command failed:', e);
      useTodoStore.getState().showToast(t('操作失败'));
    }
    return;
  }

  const st = useTodoStore.getState();
  if (command === 'undo') {
    await st.undo();
    return;
  }
  if (command === 'redo') {
    await st.redo();
    return;
  }
  if (st.viewMode !== 'tree') {
    st.showToast(t('请先切换到树形视图'));
    return;
  }
  if (command === 'paste') {
    if (!st.selectedId) {
      st.showToast(t('请先选中要粘贴到的节点'));
      return;
    }
    await st.pasteNodes(st.selectedId);
    return;
  }
  const ids =
    st.selectedIds.length > 0 ? st.selectedIds : st.selectedId ? [st.selectedId] : [];
  if (command === 'copy') await st.copyNodes(ids);
  else await st.cutNodes(ids);
}
