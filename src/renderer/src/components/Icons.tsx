import type { SVGProps } from 'react'

type IconProps = SVGProps<SVGSVGElement> & { size?: number }

export function ChatIcon({ size = 22, filled = false, ...props }: IconProps & { filled?: boolean }) {
  if (filled) {
    return (
      <svg width={size} height={size} viewBox="0 0 24 24" fill="currentColor" aria-hidden="true" {...props}>
        <path d="M12 3C6.8 3 2.5 6.6 2.5 11.1c0 2.5 1.3 4.8 3.4 6.3l-.8 3.1 3.3-1.6c1.1.3 2.3.5 3.6.5 5.2 0 9.5-3.6 9.5-8.2S17.2 3 12 3Z" />
      </svg>
    )
  }
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.65" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" {...props}>
      <path d="M12 3.5c-4.97 0-9 3.36-9 7.5 0 2.32 1.26 4.4 3.24 5.77l-.74 2.98 3.12-1.52c1.05.29 2.19.45 3.38.45 4.97 0 9-3.36 9-7.68S16.97 3.5 12 3.5Z" />
    </svg>
  )
}

export function ContactsIcon({ size = 22, filled = false, ...props }: IconProps & { filled?: boolean }) {
  if (filled) {
    return (
      <svg width={size} height={size} viewBox="0 0 24 24" fill="currentColor" aria-hidden="true" {...props}>
        <circle cx="10.5" cy="8" r="3.6" />
        <path d="M3.8 19.5c0-3.3 3-5.6 6.7-5.6s6.7 2.3 6.7 5.6v.5H3.8v-.5Z" />
        <path d="M17.2 8.2h3.3M17.2 11.4h3.3M17.2 14.6h2.6" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" />
      </svg>
    )
  }
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.65" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" {...props}>
      <circle cx="10.2" cy="8.2" r="3.2" />
      <path d="M4.2 19.2c0-3 2.7-5 6-5s6 2 6 5" />
      <path d="M17 8.4h3.4M17 11.6h3.4M17 14.8h2.6" />
    </svg>
  )
}

export function CubeIcon({ size = 22, filled = false, ...props }: IconProps & { filled?: boolean }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill={filled ? 'currentColor' : 'none'} stroke="currentColor" strokeWidth="1.65" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" {...props}>
      <path d="M12 3.2 4.5 7.5v9L12 20.8l7.5-4.3v-9L12 3.2Z" />
      <path d="M4.5 7.5 12 11.8l7.5-4.3M12 11.8v9" stroke={filled ? '#E7E6E4' : 'currentColor'} />
    </svg>
  )
}

export function CompassIcon({ size = 22, filled = false, ...props }: IconProps & { filled?: boolean }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill={filled ? 'currentColor' : 'none'} stroke="currentColor" strokeWidth="1.65" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" {...props}>
      <circle cx="12" cy="12" r="8.6" />
      <polygon
        points="15.4,8.6 13.4,13.4 8.6,15.4 10.6,10.6"
        fill={filled ? '#E7E6E4' : 'none'}
        stroke={filled ? '#E7E6E4' : 'currentColor'}
        strokeWidth="1.4"
      />
    </svg>
  )
}

export function DeviceStatusIcon({ size = 20, ...props }: IconProps) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" {...props}>
      <rect x="6.5" y="3.5" width="11" height="17" rx="2" />
      <line x1="10.5" y1="17.2" x2="13.5" y2="17.2" />
    </svg>
  )
}

export function MenuIcon({ size = 20, ...props }: IconProps) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.65" strokeLinecap="round" aria-hidden="true" {...props}>
      <line x1="4.5" y1="7" x2="19.5" y2="7" />
      <line x1="4.5" y1="12" x2="19.5" y2="12" />
      <line x1="4.5" y1="17" x2="19.5" y2="17" />
    </svg>
  )
}

export function SearchIcon({ size = 14, ...props }: IconProps) {
  return (
    <svg width={size} height={size} viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" aria-hidden="true" {...props}>
      <circle cx="8.8" cy="8.8" r="5.5" />
      <line x1="13" y1="13" x2="16.8" y2="16.8" />
    </svg>
  )
}

export function PlusCircleIcon({ size = 18, ...props }: IconProps) {
  return (
    <svg width={size} height={size} viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" aria-hidden="true" {...props}>
      <circle cx="10" cy="10" r="7.8" />
      <line x1="10" y1="6.4" x2="10" y2="13.6" />
      <line x1="6.4" y1="10" x2="13.6" y2="10" />
    </svg>
  )
}

export function PlusIcon({ size = 15, ...props }: IconProps) {
  return (
    <svg width={size} height={size} viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" aria-hidden="true" {...props}>
      <line x1="10" y1="4.5" x2="10" y2="15.5" />
      <line x1="4.5" y1="10" x2="15.5" y2="10" />
    </svg>
  )
}

export function MinusIcon({ size = 15, ...props }: IconProps) {
  return (
    <svg width={size} height={size} viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" aria-hidden="true" {...props}>
      <line x1="4.5" y1="10" x2="15.5" y2="10" />
    </svg>
  )
}

export function FolderIcon({ size = 18, ...props }: IconProps) {
  return (
    <svg width={size} height={size} viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" {...props}>
      <path d="M2.8 5.4A1.6 1.6 0 0 1 4.4 3.8h3.5l1.6 1.8h6.1a1.6 1.6 0 0 1 1.6 1.6v7.4a1.6 1.6 0 0 1-1.6 1.6H4.4a1.6 1.6 0 0 1-1.6-1.6V5.4Z" />
    </svg>
  )
}

export function MoreHorizontalIcon({ size = 18, ...props }: IconProps) {
  return (
    <svg width={size} height={size} viewBox="0 0 20 20" fill="currentColor" aria-hidden="true" {...props}>
      <circle cx="4.5" cy="10" r="1.4" />
      <circle cx="10" cy="10" r="1.4" />
      <circle cx="15.5" cy="10" r="1.4" />
    </svg>
  )
}

export function AtSignIcon({ size = 17, ...props }: IconProps) {
  return (
    <svg width={size} height={size} viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.55" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" {...props}>
      <circle cx="10" cy="10" r="3.1" />
      <path d="M13.1 10v1.1a2.1 2.1 0 0 0 4.2 0V10a7.3 7.3 0 1 0-2.9 5.8" />
    </svg>
  )
}

export function FilePlusIcon({ size = 17, ...props }: IconProps) {
  return (
    <svg width={size} height={size} viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" {...props}>
      <path d="M5 3.2h6.4L15 6.8v9.8a1.2 1.2 0 0 1-1.2 1.2H5A1.2 1.2 0 0 1 3.8 16.6V4.4A1.2 1.2 0 0 1 5 3.2Z" />
      <path d="M11.2 3.2V7H15" />
      <line x1="9.4" y1="10.2" x2="9.4" y2="14.6" />
      <line x1="7.2" y1="12.4" x2="11.6" y2="12.4" />
    </svg>
  )
}

export function CloseIcon({ size = 14, ...props }: IconProps) {
  return (
    <svg width={size} height={size} viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" aria-hidden="true" {...props}>
      <line x1="5" y1="5" x2="15" y2="15" />
      <line x1="15" y1="5" x2="5" y2="15" />
    </svg>
  )
}

export function ChevronRightIcon({ size = 14, ...props }: IconProps) {
  return (
    <svg width={size} height={size} viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" {...props}>
      <polyline points="7.5,5 12.5,10 7.5,15" />
    </svg>
  )
}

export function ChevronDownIcon({ size = 14, ...props }: IconProps) {
  return (
    <svg width={size} height={size} viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" {...props}>
      <polyline points="5,7.5 10,12.5 15,7.5" />
    </svg>
  )
}

export function EditPencilIcon({ size = 14, ...props }: IconProps) {
  return (
    <svg width={size} height={size} viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.55" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" {...props}>
      <path d="M13.6 3.6a1.7 1.7 0 0 1 2.4 2.4L7.2 14.8l-3.4.9.9-3.4 8.9-8.7Z" />
    </svg>
  )
}

export function AlertTriangleIcon({ size = 15, ...props }: IconProps) {
  return (
    <svg width={size} height={size} viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" {...props}>
      <path d="M10 3.3 2.7 16h14.6L10 3.3Z" />
      <line x1="10" y1="8.2" x2="10" y2="11.6" />
      <circle cx="10" cy="13.9" r="0.6" fill="currentColor" />
    </svg>
  )
}

export function CheckIcon({ size = 14, ...props }: IconProps) {
  return (
    <svg width={size} height={size} viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" {...props}>
      <polyline points="4.5,10.5 8.2,14.2 15.5,6.5" />
    </svg>
  )
}

export function CopyIcon({ size = 13, ...props }: IconProps) {
  return (
    <svg width={size} height={size} viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" {...props}>
      <rect x="7" y="7" width="9.5" height="9.5" rx="1.6" />
      <path d="M4.5 13h-.3A1.4 1.4 0 0 1 2.8 11.6V4.2A1.4 1.4 0 0 1 4.2 2.8h7.4A1.4 1.4 0 0 1 13 4.2v.3" />
    </svg>
  )
}

export function ReplyQuoteIcon({ size = 13, ...props }: IconProps) {
  return (
    <svg width={size} height={size} viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" {...props}>
      <path d="M8 5.5 3.5 10 8 14.5" />
      <path d="M4 10h8.5a4 4 0 0 1 4 4v1" />
    </svg>
  )
}

export function StopSquareIcon({ size = 12, ...props }: IconProps) {
  return (
    <svg width={size} height={size} viewBox="0 0 16 16" fill="currentColor" aria-hidden="true" {...props}>
      <rect x="3.5" y="3.5" width="9" height="9" rx="1.5" />
    </svg>
  )
}

export function MegaphoneIcon({ size = 14, ...props }: IconProps) {
  return (
    <svg width={size} height={size} viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" {...props}>
      <path d="M15.8 4.4 7.5 7.5H4.2a1.4 1.4 0 0 0-1.4 1.4v2.2a1.4 1.4 0 0 0 1.4 1.4h3.3l8.3 3.1V4.4Z" />
      <path d="M5.6 12.5 6.8 16a1 1 0 0 0 1 .7h1.1" />
    </svg>
  )
}

export function ImageIcon({ size = 17, ...props }: IconProps) {
  return (
    <svg width={size} height={size} viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" {...props}>
      <rect x="2.8" y="3.8" width="14.4" height="12.4" rx="2" />
      <circle cx="7.2" cy="8" r="1.3" />
      <path d="m3.5 14.5 3.8-3.8a1.2 1.2 0 0 1 1.7 0l2.2 2.2 1.9-1.9a1.2 1.2 0 0 1 1.7 0l1.9 2" />
    </svg>
  )
}

export function PaperclipIcon({ size = 17, ...props }: IconProps) {
  return (
    <svg width={size} height={size} viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" {...props}>
      <path d="m14.8 9.2-5.6 5.6a3.2 3.2 0 1 1-4.5-4.5l6.4-6.4a2.1 2.1 0 1 1 3 3l-6.1 6.1a1 1 0 0 1-1.4-1.4l5.3-5.3" />
    </svg>
  )
}

export function ChevronLeftIcon({ size = 14, ...props }: IconProps) {
  return (
    <svg width={size} height={size} viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" {...props}>
      <polyline points="12.5,5 7.5,10 12.5,15" />
    </svg>
  )
}

export function DiffFileIcon({ size = 16, ...props }: IconProps) {
  return (
    <svg width={size} height={size} viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.55" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" {...props}>
      <path d="M5 3h6.6L15 6.4v10.2a1.2 1.2 0 0 1-1.2 1.2H5A1.2 1.2 0 0 1 3.8 16.6V4.2A1.2 1.2 0 0 1 5 3Z" />
      <path d="M11.4 3v3.6H15" />
      <line x1="7" y1="10.2" x2="12" y2="10.2" />
      <line x1="9.5" y1="7.8" x2="9.5" y2="12.6" />
      <line x1="7" y1="14.6" x2="12" y2="14.6" />
    </svg>
  )
}

export function ShieldAlertIcon({ size = 18, ...props }: IconProps) {
  return (
    <svg width={size} height={size} viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.55" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" {...props}>
      <path d="M10 2.6 4 5.2v4.6c0 3.7 2.5 6.8 6 7.8 3.5-1 6-4.1 6-7.8V5.2L10 2.6Z" />
      <line x1="10" y1="7" x2="10" y2="10.6" />
      <circle cx="10" cy="13.1" r="0.65" fill="currentColor" />
    </svg>
  )
}

export function LightbulbIcon({ size = 14, ...props }: IconProps) {
  return (
    <svg width={size} height={size} viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.55" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" {...props}>
      <path d="M10 3.2a4.6 4.6 0 0 0-2.8 8.2c.5.4.8 1 .9 1.6h3.8c.1-.6.4-1.2.9-1.6A4.6 4.6 0 0 0 10 3.2Z" />
      <line x1="8" y1="15.4" x2="12" y2="15.4" />
      <line x1="8.7" y1="17.2" x2="11.3" y2="17.2" />
    </svg>
  )
}

export function DownloadIcon({ size = 14, ...props }: IconProps) {
  return (
    <svg width={size} height={size} viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" {...props}>
      <path d="M10 3.8v8.4" />
      <polyline points="6.6,9.2 10,12.6 13.4,9.2" />
      <path d="M4 15.2h12" />
    </svg>
  )
}

export function TrashIcon({ size = 14, ...props }: IconProps) {
  return (
    <svg width={size} height={size} viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.55" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" {...props}>
      <path d="M4.2 5.6h11.6" />
      <path d="M7.6 5.6V4a1 1 0 0 1 1-1h2.8a1 1 0 0 1 1 1v1.6" />
      <path d="M5.6 5.6 6.4 16a1.3 1.3 0 0 0 1.3 1.2h4.6a1.3 1.3 0 0 0 1.3-1.2l.8-10.4" />
    </svg>
  )
}

export function FileCardIcon({ ext, width = 36, height = 42 }: { ext: string; width?: number; height?: number }) {
  const lower = ext.toLowerCase()
  const palette =
    lower === 'md' || lower === 'txt'
      ? { fill: '#4A90E2', fold: '#7BB0EC', label: lower.toUpperCase().slice(0, 4) }
      : lower === 'csv'
        ? { fill: '#34A853', fold: '#6DC484', label: 'CSV' }
        : lower === 'json'
          ? { fill: '#8B7355', fold: '#B09B7F', label: 'JSON' }
          : lower === 'html' || lower === 'css'
            ? { fill: '#D97742', fold: '#E8A078', label: lower.toUpperCase().slice(0, 4) }
            : { fill: '#6E7781', fold: '#9AA3AD', label: (lower || 'FILE').toUpperCase().slice(0, 4) }

  return (
    <svg width={width} height={height} viewBox="0 0 36 42" fill="none" aria-hidden="true" className="shrink-0 block">
      <path d="M4 2h19l9 9v27a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2Z" fill={palette.fill} />
      <path d="M23 2v7a2 2 0 0 0 2 2h7L23 2Z" fill={palette.fold} />
      <text
        x="17"
        y="30"
        textAnchor="middle"
        fill="#FFFFFF"
        fontSize="8.5"
        fontWeight="600"
        fontFamily="var(--wx-font-sans)"
      >
        {palette.label}
      </text>
    </svg>
  )
}

export function WeChatWatermark({ size = 84 }: { size?: number }) {
  return (
    <svg width={size} height={Math.round(size * 0.88)} viewBox="0 0 88 78" fill="none" aria-hidden="true">
      <path
        d="M34 10C18.5 10 6 20.6 6 33.7c0 7.4 4.1 14 10.4 18.4l-2.4 8.6 9.5-4.7c3.3 1 6.9 1.5 10.5 1.5 15.5 0 28-10.6 28-23.8S49.5 10 34 10Z"
        fill="#E6E6E8"
      />
      <circle cx="24.5" cy="29.5" r="3" fill="#FBFBFB" />
      <circle cx="43.5" cy="29.5" r="3" fill="#FBFBFB" />
      <path
        d="M57.5 29c-11.9 0-21.5 8.1-21.5 18.1 0 10 9.6 18.1 21.5 18.1 2.7 0 5.3-.4 7.7-1.2l7.1 3.6-1.8-6.4c5-3.4 8.5-8.5 8.5-14.1C79 37.1 69.4 29 57.5 29Z"
        fill="#ECECEE"
        stroke="#FBFBFB"
        strokeWidth="2.5"
      />
      <circle cx="50.5" cy="44.5" r="2.4" fill="#FBFBFB" />
      <circle cx="64.5" cy="44.5" r="2.4" fill="#FBFBFB" />
    </svg>
  )
}

/* ============================================================================
 * Phase 3: YChat App Icon, Keychain Lock, Visibility, Scroll Capsule & Win32 Controls
 * ========================================================================== */
export function YChatAppIcon({ size = 48 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 48 48" fill="none" aria-hidden="true" className="shrink-0">
      <rect width="48" height="48" rx="11" fill="#07C160" />
      <path
        d="M24 10.5c-8.2 0-14.8 5.4-14.8 12.1 0 3.7 2 7 5.2 9.2l-1.3 4.8 5.1-2.5c1.8.5 3.8.8 5.8.8 8.2 0 14.8-5.4 14.8-12.2S32.2 10.5 24 10.5Z"
        fill="#FFFFFF"
      />
      <path
        d="M19.3 17.6 24 23.8l4.7-6.2M24 23.8v5.8"
        stroke="#07C160"
        strokeWidth="3.1"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  )
}

export function LockSmallIcon({ size = 12, ...props }: IconProps) {
  return (
    <svg width={size} height={size} viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.45" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" {...props}>
      <rect x="3.2" y="7" width="9.6" height="6.8" rx="1.6" />
      <path d="M5.4 7V5.2a2.6 2.6 0 0 1 5.2 0V7" />
    </svg>
  )
}

export function EyeIcon({ size = 15, ...props }: IconProps) {
  return (
    <svg width={size} height={size} viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" {...props}>
      <path d="M2.2 10s2.8-5 7.8-5 7.8 5 7.8 5-2.8 5-7.8 5-7.8-5-7.8-5Z" />
      <circle cx="10" cy="10" r="2.2" />
    </svg>
  )
}

export function EyeOffIcon({ size = 15, ...props }: IconProps) {
  return (
    <svg width={size} height={size} viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" {...props}>
      <path d="M3 3l14 14" />
      <path d="M8.6 8.7a2.1 2.1 0 0 0 2.7 2.7" />
      <path d="M5.5 5.6C3.5 6.9 2.2 10 2.2 10s2.8 5 7.8 5c1.5 0 2.9-.4 4.1-1.1" />
      <path d="M12.2 5.4c3.4.9 5.6 4.6 5.6 4.6s-.8 1.5-2.3 2.8" />
    </svg>
  )
}

export function ArrowDownIcon({ size = 13, ...props }: IconProps) {
  return (
    <svg width={size} height={size} viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" {...props}>
      <path d="M8 3.2v9.4" />
      <polyline points="4.5,9.3 8,12.8 11.5,9.3" />
    </svg>
  )
}

export function DoubleArrowDownIcon({ size = 13, ...props }: IconProps) {
  return (
    <svg width={size} height={size} viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.65" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" {...props}>
      <polyline points="4.2,4.5 8,8.2 11.8,4.5" />
      <polyline points="4.2,8.5 8,12.2 11.8,8.5" />
    </svg>
  )
}

export function WinMinimizeIcon({ size = 11, ...props }: IconProps) {
  return (
    <svg width={size} height={size} viewBox="0 0 12 12" fill="none" stroke="currentColor" strokeWidth="1.15" aria-hidden="true" {...props}>
      <line x1="1" y1="6" x2="11" y2="6" />
    </svg>
  )
}

export function WinMaximizeIcon({ size = 11, ...props }: IconProps) {
  return (
    <svg width={size} height={size} viewBox="0 0 12 12" fill="none" stroke="currentColor" strokeWidth="1.15" aria-hidden="true" {...props}>
      <rect x="1.6" y="1.6" width="8.8" height="8.8" rx="0.6" />
    </svg>
  )
}

export function WinRestoreIcon({ size = 11, ...props }: IconProps) {
  return (
    <svg width={size} height={size} viewBox="0 0 12 12" fill="none" stroke="currentColor" strokeWidth="1.15" aria-hidden="true" {...props}>
      <rect x="1.6" y="3.4" width="7" height="7" rx="0.5" />
      <path d="M3.4 3.4V2a.4.4 0 0 1 .4-.4h6.2a.4.4 0 0 1 .4.4v6.2a.4.4 0 0 1-.4.4H8.6" />
    </svg>
  )
}

export function WinCloseIcon({ size = 11, ...props }: IconProps) {
  return (
    <svg width={size} height={size} viewBox="0 0 12 12" fill="none" stroke="currentColor" strokeWidth="1.2" strokeLinecap="round" aria-hidden="true" {...props}>
      <line x1="1.8" y1="1.8" x2="10.2" y2="10.2" />
      <line x1="10.2" y1="1.8" x2="1.8" y2="10.2" />
    </svg>
  )
}
