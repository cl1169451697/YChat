import { useState } from 'react'
import { avatarUrl, isId, type Id } from '@shared/contracts'
import { computeGroupAvatarGrid, getAvatarFallbackColor, getAvatarInitial } from '@renderer/lib/mosaic'

/**
 * Curated warm, flat macOS-style illustrated SVG presets for built-in preset avatar IDs.
 * Rendered directly as inline <svg> (no data: URI), so 100% compatible with strict CSP.
 */
const PRESET_ART: Record<string, { bg: string; accent: string; hair: string; shirt: string }> = {
  '00000000-0000-4000-8000-000000000033': { bg: '#DDF0E6', accent: '#3E6B5B', hair: '#2F3E38', shirt: '#4B8A72' },
  '00000000-0000-4000-8000-000000000034': { bg: '#DDE8F5', accent: '#3D5C82', hair: '#2D3A4F', shirt: '#4C76A8' },
  '00000000-0000-4000-8000-000000000035': { bg: '#F4E5D8', accent: '#8A5B3E', hair: '#3B2B22', shirt: '#B27652' },
  '00000000-0000-4000-8000-000000000036': { bg: '#E6E2F3', accent: '#5D5184', hair: '#312C45', shirt: '#7669A3' },
  '00000000-0000-4000-8000-000000000037': { bg: '#E5EFE1', accent: '#537349', hair: '#2F3D2A', shirt: '#6F9363' },
  '00000000-0000-4000-8000-000000000038': { bg: '#F2E1E4', accent: '#8F5360', hair: '#452A30', shirt: '#B5707E' },
}

export function PresetAvatarSvg({
  presetId,
  size,
  radius = 6,
  label,
}: {
  presetId: Id
  size: number
  radius?: number
  label?: string
}) {
  const palette = PRESET_ART[presetId]
  if (!palette) {
    const bg = getAvatarFallbackColor(presetId)
    return (
      <div
        aria-label={label}
        className="shrink-0 select-none flex items-center justify-center font-medium text-white"
        style={{
          width: size,
          height: size,
          borderRadius: radius,
          backgroundColor: bg,
          fontSize: Math.max(9, Math.round(size * 0.44)),
          lineHeight: 1,
        }}
      >
        {getAvatarInitial(label ?? 'AI')}
      </div>
    )
  }

  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 64 64"
      aria-label={label}
      className="shrink-0 block"
      style={{ borderRadius: radius }}
    >
      <rect width="64" height="64" fill={palette.bg} />
      <path d="M12 64c2-13 10-19 20-19s18 6 20 19H12Z" fill={palette.shirt} />
      <circle cx="32" cy="27" r="12" fill="#F8E2D0" />
      <path d="M20 26c0-9 5.2-14 12-14s12 5 12 14c-2-3.5-6-5.5-12-5.5S22 22.5 20 26Z" fill={palette.hair} />
      <circle cx="27.5" cy="28" r="1.4" fill="#2B2B2B" />
      <circle cx="36.5" cy="28" r="1.4" fill="#2B2B2B" />
      <path d="M28.8 33.2c1.8 1.4 4.6 1.4 6.4 0" stroke={palette.accent} strokeWidth="1.6" strokeLinecap="round" fill="none" />
    </svg>
  )
}

export function UserAvatar({ size = 36, radius = 6 }: { size?: number; radius?: number }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 64 64"
      aria-label="我"
      className="shrink-0 block"
      style={{ borderRadius: radius }}
    >
      <rect width="64" height="64" fill="#E8DED5" />
      <path d="M11 64c2.4-13 10.6-19 21-19s18.6 6 21 19H11Z" fill="#5B4B49" />
      <circle cx="32" cy="28" r="12" fill="#FBE5D6" />
      <path d="M18.5 28c0-10.5 6-15.5 13.5-15.5S45.5 17.5 45.5 28c0 5-1.5 9-3.2 11.5-.8-6-2.8-12.5-10.3-12.5s-9.5 6.5-10.3 12.5C20 37 18.5 33 18.5 28Z" fill="#3C2D2B" />
      <circle cx="27.5" cy="28.5" r="1.4" fill="#2A2424" />
      <circle cx="36.5" cy="28.5" r="1.4" fill="#2A2424" />
      <path d="M29 33.6c1.6 1.2 4.4 1.2 6 0" stroke="#A66B63" strokeWidth="1.5" strokeLinecap="round" fill="none" />
    </svg>
  )
}

export function ContactAvatar({
  contactId,
  displayName,
  avatarAssetId,
  size = 36,
  radius = 6,
  preferRemoteProtocol = false,
}: {
  contactId: Id
  displayName: string
  avatarAssetId: Id | null
  size?: number
  radius?: number
  preferRemoteProtocol?: boolean
}) {
  const [failedId, setFailedId] = useState<Id | null>(null)

  // In live Electron mode (preferRemoteProtocol=true), always load from controlled yxin-asset://avatar/<id>
  // and fall back cleanly on error to preset SVG or deterministic Morandi initial tile.
  if (preferRemoteProtocol && avatarAssetId && isId(avatarAssetId) && failedId !== avatarAssetId) {
    return (
      <img
        src={avatarUrl(avatarAssetId)}
        alt={displayName}
        width={size}
        height={size}
        onError={() => setFailedId(avatarAssetId)}
        className="shrink-0 block object-cover select-none"
        style={{ width: size, height: size, borderRadius: radius }}
      />
    )
  }

  if (avatarAssetId && PRESET_ART[avatarAssetId]) {
    return <PresetAvatarSvg presetId={avatarAssetId} size={size} radius={radius} label={displayName} />
  }

  const bg = getAvatarFallbackColor(contactId || displayName)
  return (
    <div
      aria-label={displayName}
      className="shrink-0 select-none flex items-center justify-center font-medium text-white"
      style={{
        width: size,
        height: size,
        borderRadius: radius,
        backgroundColor: bg,
        fontSize: Math.max(9, Math.round(size * 0.44)),
        lineHeight: 1,
      }}
    >
      {getAvatarInitial(displayName)}
    </div>
  )
}

export type AvatarMemberLookup = (contactId: Id) => {
  displayName: string
  avatarAssetId: Id | null
}

/**
 * 1:1 macOS WeChat 4.0 1–9 member group mosaic avatar (`36x36px`, `r=6px`, bg `#E5E5E7`,
 * `2px` padding, `1.5px` gap, `2px` inner tile radius).
 */
export function GroupAvatarGrid({
  memberIds,
  resolveMember,
  preferRemoteProtocol = false,
}: {
  memberIds: readonly Id[]
  resolveMember: AvatarMemberLookup
  preferRemoteProtocol?: boolean
}) {
  const layout = computeGroupAvatarGrid(memberIds)

  if (layout.count === 0) {
    return (
      <div
        aria-label="空群头像"
        className="shrink-0 flex items-center justify-center text-[11px] font-medium text-[#8C8C8C] select-none"
        style={{
          width: 36,
          height: 36,
          borderRadius: 6,
          backgroundColor: 'var(--wx-mosaic-bg)',
        }}
      >
        群
      </div>
    )
  }

  return (
    <div
      aria-label={`群头像（${layout.count}人）`}
      className="shrink-0 flex flex-col items-center justify-center select-none overflow-hidden"
      style={{
        width: 36,
        height: 36,
        borderRadius: 6,
        backgroundColor: 'var(--wx-mosaic-bg)',
        padding: 2,
        gap: 1.5,
      }}
    >
      {layout.rows.map((row, rowIndex) => (
        <div
          key={rowIndex}
          className="flex items-center justify-center"
          style={{ gap: 1.5 }}
        >
          {row.map((memberId) => {
            const info = resolveMember(memberId)
            return (
              <ContactAvatar
                key={memberId}
                contactId={memberId}
                displayName={info.displayName}
                avatarAssetId={info.avatarAssetId}
                size={layout.tileSize}
                radius={2}
                preferRemoteProtocol={preferRemoteProtocol}
              />
            )
          })}
        </div>
      ))}
    </div>
  )
}
