import React from 'react';
import { ChevronLeft, ChevronRight } from 'lucide-react';
import { COLORS } from './tokens.js';

export const PAGE_SIZES = [10, 20, 50, 100];

// 1 … 4 5 6 … 20: the first and last page, and the current page with a neighbour on each side.
const pageList = (page, pages) => {
  if (pages <= 7) return Array.from({ length: pages }, (_, i) => i + 1);
  const set = new Set([1, pages, page - 1, page, page + 1]);
  if (page <= 3) { set.add(2); set.add(3); set.add(4); }
  if (page >= pages - 2) { set.add(pages - 1); set.add(pages - 2); set.add(pages - 3); }
  const sorted = [...set].filter((n) => n >= 1 && n <= pages).sort((a, b) => a - b);
  const out = [];
  sorted.forEach((n, i) => {
    if (i > 0 && n - sorted[i - 1] > 1) out.push(`gap-${n}`);
    out.push(n);
  });
  return out;
};

const fmt = (n) => Number(n || 0).toLocaleString();

/**
 * Bid Bison's table footer: a rows-per-page select and "Showing Rows 1 to 20 of 134" on the left,
 * page buttons on the right (the current page is a solid red rounded square).
 *
 * `shown` is how many rows are on screen now, so the range stays right when a page holds fewer rows
 * than the page size.
 */
const TablePagination = ({ page = 1, pageSize = 20, total = 0, shown, onPage, onPageSize, sizes = PAGE_SIZES, loading = false }) => {
  if (!total) return null;
  const pages = Math.max(1, Math.ceil(total / pageSize));
  const from = (page - 1) * pageSize + 1;
  const to = Math.min(total, shown != null && shown > 0 ? from + shown - 1 : page * pageSize);

  const btn = (active, disabled) => ({
    minWidth: 32,
    height: 32,
    borderRadius: active ? '0.5281rem' : 8,
    border: '1px solid ' + (active ? COLORS.accent : 'transparent'),
    background: active ? COLORS.accent : 'transparent',
    color: active ? '#fff' : COLORS.textMuted,
    opacity: disabled ? 0.4 : 1,
    cursor: disabled ? 'not-allowed' : 'pointer',
  });

  return (
    <div className="flex flex-wrap items-center justify-between gap-3 pt-4" data-testid="table-pagination">
      <div className="flex items-center gap-3 text-[0.875rem] font-semibold" style={{ color: COLORS.textSecondary }}>
        <select
          aria-label="Rows per page"
          value={pageSize}
          disabled={loading}
          onChange={(e) => onPageSize?.(Number(e.target.value))}
          className="h-8 px-2 rounded-[0.5281rem] text-[0.875rem] font-medium focus:outline-none"
          style={{ background: COLORS.surfaceElevated, border: `1px solid ${COLORS.border}`, color: COLORS.textPrimary, width: 75 }}
        >
          {sizes.map((s) => <option key={s} value={s}>{s}</option>)}
        </select>
        <span>{`Showing Rows ${fmt(from)} to ${fmt(to)} of ${fmt(total)}`}</span>
      </div>

      {pages > 1 && (
        <nav className="flex items-center gap-1" aria-label="Pagination">
          <button type="button" aria-label="Previous page" disabled={page <= 1 || loading} onClick={() => onPage?.(page - 1)} className="grid place-items-center hover:text-[#E5484D]" style={btn(false, page <= 1 || loading)}>
            <ChevronLeft size={16} />
          </button>
          {pageList(page, pages).map((n) => (typeof n === 'string' ? (
            <span key={n} className="px-1 text-[0.875rem]" style={{ color: COLORS.textMuted }} aria-hidden="true">…</span>
          ) : (
            <button
              key={n}
              type="button"
              aria-label={`Page ${n}`}
              aria-current={n === page ? 'page' : undefined}
              disabled={loading}
              onClick={() => n !== page && onPage?.(n)}
              className={`grid place-items-center text-[0.875rem] ${n === page ? 'font-medium' : 'hover:text-[#E5484D] hover:bg-[rgba(229,72,77,0.08)] hover:border-[#E5484D]'}`}
              style={btn(n === page, loading)}
            >
              {n}
            </button>
          )))}
          <button type="button" aria-label="Next page" disabled={page >= pages || loading} onClick={() => onPage?.(page + 1)} className="grid place-items-center hover:text-[#E5484D]" style={btn(false, page >= pages || loading)}>
            <ChevronRight size={16} />
          </button>
        </nav>
      )}
    </div>
  );
};

export default TablePagination;
