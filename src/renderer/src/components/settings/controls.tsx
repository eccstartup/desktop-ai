export function Toggle({
  value,
  onChange,
  disabled,
  label
}: {
  value: boolean
  onChange: (v: boolean) => void
  disabled?: boolean
  label?: string
}) {
  return (
    <button
      className={`toggle ${value ? 'toggle--on' : ''}`}
      role="switch"
      aria-checked={value}
      aria-label={label}
      disabled={disabled}
      onClick={() => onChange(!value)}
    >
      <span />
    </button>
  )
}

export function Num({
  value,
  onChange,
  min,
  max,
  label
}: {
  value: number
  onChange: (v: number) => void
  min?: number
  max?: number
  label?: string
}) {
  return (
    <label className="num-field">
      {label ? <span>{label}</span> : null}
      <input
        className="input input--mini"
        type="number"
        aria-label={label}
        min={min}
        max={max}
        value={value}
        onChange={(e) => onChange(Number(e.target.value))}
      />
    </label>
  )
}

/** 抽屉里的搜索框 + 分页条 */
export function DrawerSearch({
  value,
  onChange,
  placeholder = '搜索…'
}: {
  value: string
  onChange: (value: string) => void
  placeholder?: string
}) {
  return (
    <input
      className="input records-search"
      placeholder={placeholder}
      value={value}
      onChange={(e) => onChange(e.target.value)}
    />
  )
}

export function DrawerPager({
  page,
  pageCount,
  total,
  onPage
}: {
  page: number
  pageCount: number
  total: number
  onPage: (page: number) => void
}) {
  if (pageCount <= 1) {
    return <div className="records-count">共 {total} 条</div>
  }
  return (
    <div className="records-pager">
      <span className="records-count">
        共 {total} 条 · 第 {page + 1} / {pageCount} 页
      </span>
      <div className="row-actions">
        <button
          className="btn btn--ghost btn--sm"
          disabled={page <= 0}
          onClick={() => onPage(Math.max(0, page - 1))}
        >
          上一页
        </button>
        <button
          className="btn btn--ghost btn--sm"
          disabled={page >= pageCount - 1}
          onClick={() => onPage(Math.min(pageCount - 1, page + 1))}
        >
          下一页
        </button>
      </div>
    </div>
  )
}
