import { useState } from 'react'
import type { ApiView, DeleteReview } from '@shared/contracts'
import { AlertTriangleIcon, YChatAppIcon } from './Icons'

/* ============================================================================
 * 1. Delete API Service Protection Modal (P3-C4)
 * ========================================================================== */
export function DeleteApiModal({
  endpoint,
  review,
  onClose,
  onGoToContacts,
  onConfirmDelete,
}: {
  endpoint: ApiView
  review: DeleteReview
  onClose: () => void
  onGoToContacts: () => void
  onConfirmDelete: () => Promise<void>
}) {
  const [busy, setBusy] = useState(false)
  const isArchive = review.disposition === 'archive'
  const names = review.affectedContacts.map((c) => c.displayName).join('、')

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label={`删除 API 服务“${endpoint.label}”`}
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/25 px-4"
      onClick={onClose}
    >
      <div
        onClick={(e) => e.stopPropagation()}
        className="wx-popover w-[380px] max-w-full rounded-[12px] p-5"
      >
        <h2 className="text-[15px] font-semibold text-[#111111]">
          {isArchive ? `删除 API 服务“${endpoint.label}”？` : `删除 API 服务“${endpoint.label}”`}
        </h2>

        {isArchive ? (
          <div
            className="mt-3 rounded-[8px] border p-3 text-[12.5px] leading-[1.6]"
            style={{
              backgroundColor: 'var(--wx-status-warn-bg)',
              borderColor: 'var(--wx-status-warn-border)',
              color: '#7A5915',
            }}
          >
            <div className="flex items-start gap-1.5 font-medium text-[#B26A00]">
              <AlertTriangleIcon size={14} className="shrink-0 mt-[3px]" />
              <span>
                {review.affectedCount > 0
                  ? review.affectedCount > review.affectedContacts.length
                    ? `「${names}」等 ${review.affectedCount} 位联系人正在使用此服务。`
                    : `「${names}」共 ${review.affectedCount} 位联系人正在使用此服务。`
                  : '该服务仍存在历史对话或归档联系人关联，将转为停用归档。'}
              </span>
            </div>
            <p className="mt-1.5">
              停用服务并清理本机加密凭证后，这些联系人的历史聊天记录与独立记忆仍完整保留，不会删除，但在名片中更换新服务前将暂时无法回复。
            </p>
          </div>
        ) : (
          <p className="mt-2.5 text-[13px] text-[#555555] leading-[1.6]">
            删除后将同时清理本机加密凭证，确定删除吗？
          </p>
        )}

        <div className="mt-5 flex items-center justify-between gap-2">
          <div>
            {isArchive && review.hasAlternativeReadyEndpoint && (
              <button
                type="button"
                onClick={() => {
                  onClose()
                  onGoToContacts()
                }}
                className="text-[12.5px] text-[#07C160] hover:underline font-medium cursor-pointer"
              >
                去通讯录更换服务
              </button>
            )}
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={onClose}
              className="px-3.5 py-1.5 rounded-[6px] bg-[#EFEFEF] hover:bg-[#E5E5E7] text-[13px] text-[#333333] cursor-pointer"
            >
              取消
            </button>
            <button
              type="button"
              disabled={busy}
              onClick={async () => {
                setBusy(true)
                await onConfirmDelete()
                setBusy(false)
              }}
              className="px-3.5 py-1.5 rounded-[6px] bg-[#FA5151] hover:bg-[#E04343] text-white text-[13px] font-medium cursor-pointer disabled:opacity-50"
            >
              {busy ? '处理中…' : isArchive ? '仍要删除' : '确认删除'}
            </button>
          </div>
        </div>
      </div>
    </div>
  )
}

/* ============================================================================
 * 2. About Y信 Dialog (ui-spec §4.2, dynamic version from app.info)
 * ========================================================================== */
export function AboutYChatModal({
  version,
  onClose,
}: {
  version: string
  onClose: () => void
}) {
  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="关于 Y信"
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/25 px-4"
      onClick={onClose}
    >
      <div
        className="wx-popover w-[340px] max-w-full rounded-[12px] p-5 text-center"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex justify-center">
          <YChatAppIcon size={48} />
        </div>
        <div className="mt-3 flex items-center justify-center gap-2">
          <h3 className="text-[15px] font-semibold text-[#111111]">Y信（YChat）</h3>
          <span className="px-2 py-0.5 rounded-full bg-[#F2F2F3] text-[11px] font-mono text-[#6E6E70]">
            v{version}
          </span>
        </div>
        <p className="mt-1.5 text-[12.5px] text-[#555555]">
          只要会用微信，就会用多模型协作。
        </p>
        <p className="mt-1.5 text-[12px] text-[#7A7A7D] leading-[1.55]">
          聊天记录与角色记忆保存在本机；API 密钥由操作系统保护，加密保存在本机。
        </p>
        <div className="mt-3 text-[11.5px] text-[#6E6E70] bg-[#F7F7F8] rounded-[8px] px-3 py-2 text-left leading-[1.6]">
          Enter 发送 · Shift+Enter 换行 · @ 群内点名 · ⌘F 搜索 · ⌘, 服务与模型
        </div>
        <div className="mt-3 space-y-1 text-[11px] text-[#8C8C8C] leading-[1.5]">
          <div>开源协议：MIT License · 独立开源项目，与微信及各模型服务商无隶属关系</div>
          <div>开源致谢：本机引擎交互与任务生命周期管理参考了 stablyai/orca（MIT）</div>
        </div>
        <button
          type="button"
          onClick={onClose}
          className="mt-4 w-full py-1.5 rounded-[6px] bg-[#07C160] hover:bg-[#06AD56] text-white text-[13px] font-medium cursor-pointer"
        >
          知道了
        </button>
      </div>
    </div>
  )
}
