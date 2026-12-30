interface IconProps {
  size?: number
  className?: string
}

const base = (size: number) => ({
  width: size,
  height: size,
  viewBox: '0 0 24 24',
  fill: 'none',
  stroke: 'currentColor',
  strokeWidth: 1.8,
  strokeLinecap: 'round' as const,
  strokeLinejoin: 'round' as const,
  'aria-hidden': true
})

export function CodeIcon({ size = 17, className }: IconProps) {
  return (
    <svg {...base(size)} className={className}>
      <path d="M8.5 7 4 12l4.5 5" />
      <path d="m15.5 7 4.5 5-4.5 5" />
      <path d="m13.3 5.5-2.6 13" />
    </svg>
  )
}

export function FolderIcon({ size = 15, className }: IconProps) {
  return (
    <svg {...base(size)} className={className}>
      <path d="M3.5 7.5a2 2 0 0 1 2-2h3l1.8 2h8.2a2 2 0 0 1 2 2v7.5a2 2 0 0 1-2 2h-13a2 2 0 0 1-2-2z" />
    </svg>
  )
}

export function FolderOpenIcon({ size = 15, className }: IconProps) {
  return (
    <svg {...base(size)} className={className}>
      <path d="M3.5 18V7.5a2 2 0 0 1 2-2h3l1.8 2h7.2a2 2 0 0 1 2 2V11" />
      <path d="M3.5 18l2.2-5.2a2 2 0 0 1 1.8-1.3h12.3a1 1 0 0 1 .9 1.4L18.4 18a2 2 0 0 1-1.8 1.2H5.5a2 2 0 0 1-2-.5z" />
    </svg>
  )
}

export function ChevronIcon({
  size = 13,
  className,
  expanded
}: IconProps & { expanded?: boolean }) {
  return (
    <svg
      {...base(size)}
      className={className}
      style={{ transform: expanded ? 'rotate(90deg)' : undefined, transition: 'transform 0.12s' }}
    >
      <path d="m9 6 6 6-6 6" />
    </svg>
  )
}

export function SearchIcon({ size = 14, className }: IconProps) {
  return (
    <svg {...base(size)} className={className}>
      <circle cx="11" cy="11" r="6.5" />
      <path d="m16 16 4 4" />
    </svg>
  )
}

export function ExpandAllIcon({ size = 14, className }: IconProps) {
  return (
    <svg {...base(size)} className={className}>
      <path d="m7 8 5-4 5 4" />
      <path d="m7 16 5 4 5-4" />
    </svg>
  )
}

export function CollapseAllIcon({ size = 14, className }: IconProps) {
  return (
    <svg {...base(size)} className={className}>
      <path d="m7 4 5 4 5-4" />
      <path d="m7 20 5-4 5 4" />
    </svg>
  )
}

export function ProjectIcon({ size = 15, className }: IconProps) {
  return (
    <svg {...base(size)} className={className}>
      <path d="M4 7.5a2 2 0 0 1 2-2h4l1.6 1.8H18a2 2 0 0 1 2 2v7.2a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2z" />
      <path d="M8 12h8" />
      <path d="M12 8.5v7" />
    </svg>
  )
}

export function FileIcon({ size = 15, className }: IconProps) {
  return (
    <svg {...base(size)} className={className}>
      <path d="M6 3.5h7l5 5v12a1 1 0 0 1-1 1H6a1 1 0 0 1-1-1v-16a1 1 0 0 1 1-1z" />
      <path d="M13 3.5v5h5" />
    </svg>
  )
}

export function PanelRightIcon({ size = 16, className }: IconProps) {
  return (
    <svg {...base(size)} className={className}>
      <rect x="3.5" y="4.5" width="17" height="15" rx="2.5" />
      <path d="M14.5 4.5v15" />
    </svg>
  )
}

export function PanelLeftIcon({ size = 16, className }: IconProps) {
  return (
    <svg {...base(size)} className={className}>
      <rect x="3.5" y="4.5" width="17" height="15" rx="2.5" />
      <path d="M9.5 4.5v15" />
    </svg>
  )
}

export function LockIcon({ size = 13, className }: IconProps) {
  return (
    <svg {...base(size)} className={className}>
      <rect x="5" y="10.5" width="14" height="9.5" rx="2" />
      <path d="M8 10.5V8a4 4 0 0 1 8 0v2.5" />
    </svg>
  )
}

export function PlayIcon({ size = 13, className }: IconProps) {
  return (
    <svg {...base(size)} className={className}>
      <path d="M7 5.5 18 12 7 18.5z" fill="currentColor" stroke="none" />
    </svg>
  )
}
