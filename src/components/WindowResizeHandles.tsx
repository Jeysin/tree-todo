import { getCurrentWindow } from '@tauri-apps/api/window';

const appWindow = getCurrentWindow();

type ResizeDirection =
  | 'East'
  | 'North'
  | 'NorthEast'
  | 'NorthWest'
  | 'South'
  | 'SouthEast'
  | 'SouthWest'
  | 'West';

/** 无边框窗口的八向缩放热区；视觉上不可见，只负责光标与 startResizeDragging。 */
const HANDLES: { direction: ResizeDirection; className: string }[] = [
  { direction: 'North', className: 'top-0 left-2 right-2 h-1 cursor-ns-resize' },
  { direction: 'South', className: 'bottom-0 left-2 right-2 h-1 cursor-ns-resize' },
  { direction: 'West', className: 'left-0 top-2 bottom-2 w-1 cursor-ew-resize' },
  { direction: 'East', className: 'right-0 top-2 bottom-2 w-1 cursor-ew-resize' },
  { direction: 'NorthWest', className: 'top-0 left-0 w-2 h-2 cursor-nwse-resize' },
  { direction: 'NorthEast', className: 'top-0 right-0 w-2 h-2 cursor-nesw-resize' },
  { direction: 'SouthWest', className: 'bottom-0 left-0 w-2 h-2 cursor-nesw-resize' },
  { direction: 'SouthEast', className: 'bottom-0 right-0 w-2 h-2 cursor-nwse-resize' },
];

export function WindowResizeHandles() {
  return (
    <>
      {HANDLES.map(({ direction, className }) => (
        <div
          key={direction}
          aria-hidden="true"
          className={`fixed z-[80] ${className}`}
          onPointerDown={e => {
            e.preventDefault();
            void appWindow.startResizeDragging(direction).catch(() => {});
          }}
        />
      ))}
    </>
  );
}
