// ============================================================
// Shared Date Filter Presets & Range Calculator
// ============================================================

export const DATE_FILTER_OPTIONS = [
  { value: 'today', label: 'Today' },
  { value: 'yesterday', label: 'Yesterday' },
  { value: 'tomorrow', label: 'Tomorrow' },
  { value: 'last_7_days', label: 'Last 7 days' },
  { value: 'this_week', label: 'This week' },
  { value: 'last_week', label: 'Last week' },
  { value: 'this_month', label: 'This month' },
  { value: 'last_month', label: 'Last month' },
  { value: 'last_365_days', label: 'Last 365 days' },
  { value: 'this_quarter', label: 'This quarter' },
  { value: 'last_quarter', label: 'Last quarter' },
  { value: 'this_fiscal_year', label: 'This Fiscal year' },
  { value: 'last_fiscal_year', label: 'Last Fiscal year' },
  { value: 'alltime', label: 'All Time' }
];

function formatISO(dateObj) {
  const yy = dateObj.getFullYear();
  const mm = String(dateObj.getMonth() + 1).padStart(2, '0');
  const dd = String(dateObj.getDate()).padStart(2, '0');
  return `${yy}-${mm}-${dd}`;
}

function startOfLocalDay(baseDate = new Date()) {
  return new Date(baseDate.getFullYear(), baseDate.getMonth(), baseDate.getDate());
}

/**
 * Computes { start, end, label, value } as YYYY-MM-DD strings.
 * Fiscal year runs April 1 to March 31 (e.g., Apr 1, 2026 – Mar 31, 2027).
 */
export function getDateRange(filterVal, baseDate = new Date()) {
  const today = startOfLocalDay(baseDate);
  const y = today.getFullYear();
  const m = today.getMonth(); // 0 = Jan .. 11 = Dec
  const d = today.getDate();

  const startOfWeek = new Date(y, m, d - today.getDay());

  // Indian Fiscal Year: starts April 1 (month index 3)
  const fyStartYear = m >= 3 ? y : y - 1;

  switch (filterVal) {
    case 'today':
      return { value: 'today', label: 'Today', start: formatISO(today), end: formatISO(today) };

    case 'yesterday': {
      const yd = new Date(y, m, d - 1);
      return { value: 'yesterday', label: 'Yesterday', start: formatISO(yd), end: formatISO(yd) };
    }

    case 'tomorrow': {
      const tm = new Date(y, m, d + 1);
      return { value: 'tomorrow', label: 'Tomorrow', start: formatISO(tm), end: formatISO(tm) };
    }

    case 'last_7_days': {
      const start = new Date(y, m, d - 6);
      return { value: 'last_7_days', label: 'Last 7 days', start: formatISO(start), end: formatISO(today) };
    }

    case 'this_week': {
      const end = new Date(startOfWeek.getFullYear(), startOfWeek.getMonth(), startOfWeek.getDate() + 6);
      return { value: 'this_week', label: 'This week', start: formatISO(startOfWeek), end: formatISO(end) };
    }

    case 'last_week': {
      const start = new Date(startOfWeek.getFullYear(), startOfWeek.getMonth(), startOfWeek.getDate() - 7);
      const end = new Date(start.getFullYear(), start.getMonth(), start.getDate() + 6);
      return { value: 'last_week', label: 'Last week', start: formatISO(start), end: formatISO(end) };
    }

    case 'this_month': {
      const start = new Date(y, m, 1);
      const end = new Date(y, m + 1, 0);
      return { value: 'this_month', label: 'This month', start: formatISO(start), end: formatISO(end) };
    }

    case 'last_month': {
      const start = new Date(y, m - 1, 1);
      const end = new Date(y, m, 0);
      return { value: 'last_month', label: 'Last month', start: formatISO(start), end: formatISO(end) };
    }

    case 'last_365_days': {
      const start = new Date(y, m, d - 364);
      return { value: 'last_365_days', label: 'Last 365 days', start: formatISO(start), end: formatISO(today) };
    }

    case 'this_quarter': {
      const qStartMonth = Math.floor(m / 3) * 3;
      const start = new Date(y, qStartMonth, 1);
      const end = new Date(y, qStartMonth + 3, 0);
      return { value: 'this_quarter', label: 'This quarter', start: formatISO(start), end: formatISO(end) };
    }

    case 'last_quarter': {
      const qStartMonth = Math.floor(m / 3) * 3 - 3;
      const start = new Date(y, qStartMonth, 1);
      const end = new Date(y, qStartMonth + 3, 0);
      return { value: 'last_quarter', label: 'Last quarter', start: formatISO(start), end: formatISO(end) };
    }

    case 'this_fiscal_year': {
      const start = new Date(fyStartYear, 3, 1);       // Apr 1
      const end = new Date(fyStartYear + 1, 2, 31);    // Mar 31 next year
      return {
        value: 'this_fiscal_year',
        label: 'This Fiscal year',
        start: formatISO(start),
        end: formatISO(end)
      };
    }

    case 'last_fiscal_year': {
      const prevFyStartYear = fyStartYear - 1;
      const start = new Date(prevFyStartYear, 3, 1);   // Apr 1 prior FY
      const end = new Date(prevFyStartYear + 1, 2, 31); // Mar 31 prior FY end
      return {
        value: 'last_fiscal_year',
        label: 'Last Fiscal year',
        start: formatISO(start),
        end: formatISO(end)
      };
    }

    case 'alltime':
      return {
        value: 'alltime',
        label: 'All Time',
        start: '0000-01-01',
        end: '9999-12-31'
      };

    default:
      return { value: 'today', label: 'Today', start: formatISO(today), end: formatISO(today) };
  }
}

/**
 * Populates a <select> element with the shared date filter options and wires change events.
 */
export function populateDateFilterSelect(selectEl, defaultValue = 'this_month') {
  if (!selectEl) return;

  selectEl.innerHTML = DATE_FILTER_OPTIONS.map(
    (opt) => `<option value="${opt.value}"${opt.value === defaultValue ? ' selected' : ''}>${opt.label}</option>`
  ).join('');

  if (!selectEl.value) {
    selectEl.value = defaultValue;
  }
}

export function wireDateFilter(selectEl, onChange, defaultValue = 'this_month') {
  if (!selectEl) return;

  populateDateFilterSelect(selectEl, defaultValue);

  const emit = () => {
    onChange(getDateRange(selectEl.value));
  };

  selectEl.addEventListener('change', emit);
  emit();
}