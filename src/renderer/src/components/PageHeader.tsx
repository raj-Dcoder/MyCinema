import React from 'react'

interface PageHeaderProps {
  icon: React.ReactNode
  title: React.ReactNode
  subtitle?: React.ReactNode
  titleExtra?: React.ReactNode
  actions?: React.ReactNode
  className?: string
}

/**
 * Unified Option-1 Soft-Tile page header used across all non-Home tabs so icon size,
 * tile geometry, title typography, and spacing stay 100% consistent.
 */
const PageHeader: React.FC<PageHeaderProps> = ({
  icon,
  title,
  subtitle,
  titleExtra,
  actions,
  className = ''
}) => {
  return (
    <div className={`flex flex-wrap items-start justify-between gap-4 ${className}`}>
      <div className="flex min-w-0 items-center gap-3.5">
        <div className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl border border-primary/15 bg-primary/10 text-primary">
          {icon}
        </div>
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-2.5">
            <h2 className="truncate text-[26px] font-bold leading-tight tracking-tight text-text">
              {title}
            </h2>
            {titleExtra}
          </div>
          {subtitle && (
            <div className="mt-0.5 text-xs font-medium text-muted">
              {subtitle}
            </div>
          )}
        </div>
      </div>

      {actions && (
        <div className="flex max-w-full flex-wrap items-center gap-2.5">
          {actions}
        </div>
      )}
    </div>
  )
}

export default React.memo(PageHeader)
