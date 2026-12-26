import type { YxinClient } from '@renderer/lib/yxin-client'
import {
  WinCloseIcon,
  WinMaximizeIcon,
  WinMinimizeIcon,
  WinRestoreIcon,
} from './Icons'

type WinWindowControlsProps = {
  client: YxinClient
  isMaximized: boolean
}

/**
 * Windows WeChat 4.0 style persistent top-right window controls (win32 only).
 * - Strictly invokes whitelisted `window.minimize`, `window.toggleMaximize`, `window.close` on click.
 * - Never passes window IDs; hover close turns red with white cross; full keyboard focus & Chinese a11y labels.
 */
export function WinWindowControls({ client, isMaximized }: WinWindowControlsProps) {
  return (
    <div
      role="group"
      aria-label="窗口控制按钮"
      data-testid="win-window-controls"
      className="no-drag fixed top-0 right-0 z-[60] flex items-center select-none"
      style={{ width: 120, height: 32 }}
    >
      <button
        type="button"
        title="最小化"
        aria-label="最小化"
        onClick={() => void client.window.minimize()}
        className="no-drag flex items-center justify-center text-[#4C4C4E] hover:bg-black/[0.06] active:bg-black/[0.10] transition-colors cursor-pointer focus:outline-none focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-[#07C160]"
        style={{ width: 40, height: 32 }}
      >
        <WinMinimizeIcon size={11} />
      </button>

      <button
        type="button"
        title={isMaximized ? '还原' : '最大化'}
        aria-label={isMaximized ? '还原' : '最大化'}
        onClick={() => void client.window.toggleMaximize()}
        className="no-drag flex items-center justify-center text-[#4C4C4E] hover:bg-black/[0.06] active:bg-black/[0.10] transition-colors cursor-pointer focus:outline-none focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-[#07C160]"
        style={{ width: 40, height: 32 }}
      >
        {isMaximized ? <WinRestoreIcon size={11} /> : <WinMaximizeIcon size={11} />}
      </button>

      <button
        type="button"
        title="关闭"
        aria-label="关闭"
        onClick={() => void client.window.close()}
        className="no-drag flex items-center justify-center text-[#4C4C4E] hover:bg-[#E81123] hover:text-white active:bg-[#C50F1F] active:text-white transition-colors cursor-pointer focus:outline-none focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-[#07C160]"
        style={{ width: 40, height: 32 }}
      >
        <WinCloseIcon size={11} />
      </button>
    </div>
  )
}
