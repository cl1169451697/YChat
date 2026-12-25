import { useState } from 'react'
import { attachmentUrl, isId, type Id, type PreviewVariant } from '@shared/contracts'

export type MockImageArtKind = 'architecture' | 'ui-mockup' | 'picked'

/**
 * Renders an attachment image strictly via controlled `yxin-asset://attachment(-thumb)/<previewId>`
 * in live Electron mode, or CSP-safe inline SVG preview art in Mock/browser preview mode.
 */
export function AttachmentVisual({
  previewId,
  variant,
  alt,
  width,
  height,
  preferRemoteProtocol,
  mockArtKind = 'ui-mockup',
  className,
  style,
}: {
  previewId: Id | null
  variant: PreviewVariant
  alt: string
  width?: number
  height?: number
  preferRemoteProtocol: boolean
  mockArtKind?: MockImageArtKind
  className?: string
  style?: React.CSSProperties
}) {
  const [failedId, setFailedId] = useState<Id | null>(null)

  if (preferRemoteProtocol && previewId && isId(previewId) && failedId !== previewId) {
    return (
      <img
        src={attachmentUrl(previewId, variant)}
        alt={alt}
        width={width}
        height={height}
        onError={() => setFailedId(previewId)}
        className={className}
        style={style}
      />
    )
  }

  if (preferRemoteProtocol && (!previewId || failedId === previewId)) {
    return (
      <div
        role="img"
        aria-label={`${alt}（图片不可用）`}
        className={`flex items-center justify-center bg-[#EFEFF1] text-[11.5px] text-[#9E9E9E] select-none ${className ?? ''}`}
        style={{ width: width ?? 180, height: height ?? 120, ...style }}
      >
        图片不可用
      </div>
    )
  }

  // Mock / browser preview crisp vector illustration (no data: URLs, 100% CSP compatible)
  if (mockArtKind === 'architecture') {
    return (
      <svg
        role="img"
        aria-label={alt}
        viewBox="0 0 320 200"
        className={className}
        style={{ display: 'block', background: '#F6F8FA', ...style }}
      >
        <rect width="320" height="200" fill="#F6F8FA" />
        <rect x="16" y="16" width="288" height="28" rx="6" fill="#FFFFFF" stroke="#E5E7EB" />
        <circle cx="30" cy="30" r="4" fill="#FF5F56" />
        <circle cx="43" cy="30" r="4" fill="#FFBD2E" />
        <circle cx="56" cy="30" r="4" fill="#27C93F" />
        <rect x="76" y="25" width="90" height="10" rx="3" fill="#EAECEF" />
        <rect x="24" y="64" width="84" height="54" rx="8" fill="#E8F8EF" stroke="#07C160" strokeWidth="1.2" />
        <rect x="36" y="80" width="60" height="8" rx="3" fill="#07C160" opacity="0.7" />
        <rect x="36" y="94" width="44" height="6" rx="2" fill="#4B8A65" opacity="0.55" />
        <path d="M108 91h24" stroke="#9AA3AD" strokeWidth="1.6" strokeDasharray="3 2" />
        <rect x="132" y="64" width="84" height="54" rx="8" fill="#FFFFFF" stroke="#D5DBE2" strokeWidth="1.2" />
        <rect x="144" y="80" width="58" height="8" rx="3" fill="#5B7699" opacity="0.7" />
        <rect x="144" y="94" width="46" height="6" rx="2" fill="#9AA3AD" opacity="0.65" />
        <path d="M216 91h20" stroke="#9AA3AD" strokeWidth="1.6" />
        <rect x="236" y="64" width="60" height="54" rx="8" fill="#FFF7E6" stroke="#E8A825" strokeWidth="1.2" />
        <rect x="246" y="80" width="40" height="8" rx="3" fill="#E8A825" opacity="0.75" />
        <rect x="246" y="94" width="32" height="6" rx="2" fill="#B26A00" opacity="0.5" />
        <rect x="24" y="138" width="272" height="42" rx="8" fill="#FFFFFF" stroke="#E5E7EB" />
        <rect x="38" y="151" width="128" height="7" rx="3" fill="#D5DBE2" />
        <rect x="38" y="164" width="186" height="6" rx="3" fill="#EAECEF" />
      </svg>
    )
  }

  if (mockArtKind === 'picked') {
    return (
      <svg
        role="img"
        aria-label={alt}
        viewBox="0 0 320 200"
        className={className}
        style={{ display: 'block', background: '#F3F7F5', ...style }}
      >
        <rect width="320" height="200" fill="#F3F7F5" />
        <rect x="22" y="20" width="276" height="160" rx="10" fill="#FFFFFF" stroke="#DCE5DF" />
        <circle cx="88" cy="84" r="22" fill="#E7F8EE" />
        <circle cx="88" cy="84" r="10" fill="#07C160" opacity="0.8" />
        <path d="M40 154l64-56 44 38 48-44 64 62H40Z" fill="#CFEAD9" />
        <rect x="148" y="48" width="118" height="10" rx="4" fill="#E5E8EC" />
        <rect x="148" y="66" width="84" height="8" rx="3" fill="#EFEFEF" />
      </svg>
    )
  }

  // Default: 'ui-mockup' (WeChat-style clean UI draft preview)
  return (
    <svg
      role="img"
      aria-label={alt}
      viewBox="0 0 320 200"
      className={className}
      style={{ display: 'block', background: '#F5F5F7', ...style }}
    >
      <rect width="320" height="200" fill="#F5F5F7" />
      <rect x="14" y="14" width="292" height="172" rx="10" fill="#FFFFFF" stroke="#E5E5E7" />
      <rect x="14" y="14" width="26" height="172" rx="10" fill="#E7E6E4" />
      <rect x="32" y="14" width="8" height="172" fill="#E7E6E4" />
      <rect x="40" y="14" width="68" height="172" fill="#F2F2F3" />
      <rect x="46" y="42" width="56" height="20" rx="4" fill="#06B783" />
      <rect x="46" y="68" width="56" height="18" rx="4" fill="#E5E5E7" />
      <rect x="46" y="92" width="56" height="18" rx="4" fill="#EAEAEB" />
      <rect x="118" y="26" width="110" height="10" rx="3" fill="#2B2B2E" opacity="0.8" />
      <line x1="108" y1="46" x2="306" y2="46" stroke="#EFEFEF" />
      <rect x="118" y="52" width="176" height="12" rx="3" fill="#FFF7E6" />
      <rect x="122" y="76" width="116" height="22" rx="6" fill="#F2F2F4" />
      <rect x="184" y="106" width="108" height="22" rx="6" fill="#95EC69" />
      <rect x="118" y="140" width="176" height="36" rx="6" fill="#FBFBFB" stroke="#E5E5E5" />
      <rect x="258" y="156" width="28" height="14" rx="4" fill="#07C160" />
    </svg>
  )
}
