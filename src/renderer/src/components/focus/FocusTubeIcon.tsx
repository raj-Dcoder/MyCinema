import React from 'react'

export interface FocusTubeIconProps {
  size?: number
  className?: string
  /** Kept for compatibility with existing FocusTube call sites. */
  variant?: 'auto' | 'wireframe' | 'compact'
  /** Kept for compatibility; the refined mark is intentionally static. */
  pulse?: boolean
}

/** Quiet Screen mark: a clean display outline, play glyph, and small stand. */
export const FocusTubeIcon: React.FC<FocusTubeIconProps> = ({
  size = 22,
  className = '',
}) => (
  <svg
    width={size}
    height={size}
    viewBox="0 0 124 112"
    fill="none"
    xmlns="http://www.w3.org/2000/svg"
    className={`shrink-0 ${className}`}
    role="img"
    aria-label="FocusTube"
  >
    <rect x="12" y="10" width="100" height="72" rx="15" stroke="currentColor" strokeWidth="8" />
    <path d="M51 29v34l29-17-29-17Z" fill="currentColor" />
    <path d="M43 101h38" stroke="currentColor" strokeWidth="7" strokeLinecap="round" />
    <circle cx="62" cy="87" r="3.5" fill="currentColor" />
  </svg>
)

export default FocusTubeIcon
