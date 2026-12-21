// ============================================================
// Dashboard View Controller
//
// Controller for /dashboard
// ============================================================

import { isAdmin } from './lib/auth-guards.js';
import { getActiveClinicId, getSharedPatientClinicIds, clinicCode, clinicBadgeHtml } from './lib/clinic-context.js';
import { getCachedClinicCollections } from './lib/clinic-cache.js';
import { getDateRange, populateDateFilterSelect } from './lib/date-filter.js';
import { todayISO, addDays, fmtDate, fmtSlot, isoToDate } from './date-utils.js';
import { esc } from './lib/format.js';
import { syncSlidingPill } from './lib/ui-fx.js';

const $ = (sel) => document.querySelector(sel);

const state = {
  clinicId: null,
  sharedClinicIds: [],
  viewClinicFilter: null,
  allAppointments: [],
  allFollowUps: [],
  allCalls: [],
  appointments: [],
  followUps: [],
  calls: [],        // Problem calls
  callAppts: [],    // Scheduled call-mode appointments
  patientsById: new Map(),
  currentRange: { value: 'today', start: '', end: '', label: 'Today' }
};

export async function startDashboard() {
  if (!isAdmin()) {
    location.replace('/day');
    return;
  }

  state.clinicId = getActiveClinicId();
  if (!state.clinicId) return;

  state.sharedClinicIds = getSharedPatientClinicIds(state.clinicId);
  state.viewClinicFilter = state.sharedClinicIds.length > 1 ? 'all' : state.clinicId;
  renderClinicFilter();

  const filterEl = $('#dash-filter');
  if (filterEl) {
    populateDateFilterSelect(filterEl, 'today');
    filterEl.addEventListener('change', () => {
      state.currentRange = getDateRange(filterEl.value);
      render();
    });
  }

  const refreshBtn = $('#dash-refresh');
  if (refreshBtn) {
    refreshBtn.addEventListener('click', () => {
      refreshDashboardData();
    });
  }

  state.currentRange = getDateRange(filterEl?.value || 'today');
  await loadData({ forceRefresh: false });
  render();
}

export async function refreshDashboardData() {
  await loadData({ forceRefresh: true });
  render();
}

function renderClinicFilter() {
  const root = $('#dash-clinic-filter');
  if (!root) return;
  if (state.sharedClinicIds.length <= 1) {
    root.classList.add('hidden');
    return;
  }
  root.classList.remove('hidden');
  const allCodes = state.sharedClinicIds.map((cid) => clinicCode(cid)).join(' + ');
  const options = [
    { value: 'all', label: `All (${allCodes})` },
    ...state.sharedClinicIds.map((cid) => ({ value: cid, label: clinicCode(cid) }))
  ];
  root.innerHTML = options.map((opt) => {
    const active = state.viewClinicFilter === opt.value;
    const cls = active
      ? 'relative z-10 px-2.5 h-7 rounded-lg text-[11.5px] font-bold text-white transition-colors cursor-pointer whitespace-nowrap'
      : 'relative z-10 px-2.5 h-7 rounded-lg text-[11.5px] font-semibold text-ink-mute hover:text-ink transition-colors cursor-pointer whitespace-nowrap';
    return `<button type="button" data-dash-clinic="${esc(opt.value)}" ${active ? 'data-active-pill="1"' : ''} class="${cls}">${esc(opt.label)}</button>`;
  }).join('');

  const activeBtn = root.querySelector('[data-active-pill="1"]');
  if (activeBtn) syncSlidingPill(root, activeBtn, 'bg-blue-700 rounded-lg shadow-2xs');

  root.querySelectorAll('[data-dash-clinic]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const next = btn.getAttribute('data-dash-clinic');
      if (!next || next === state.viewClinicFilter) return;
      state.viewClinicFilter = next;
      renderClinicFilter();
      applyClinicScope();
      render();
    });
  });
}

function applyClinicScope() {
  const scopeSet = new Set(
    state.viewClinicFilter === 'all' ? state.sharedClinicIds : [state.viewClinicFilter]
  );
  state.appointments = state.allAppointments.filter((x) => scopeSet.has(x.clinicId || state.clinicId));
  state.callAppts = state.appointments.filter((x) => x.mode === 'call' && x.status !== 'cancelled');
  state.followUps = state.allFollowUps.filter((x) => scopeSet.has(x.clinicId || state.clinicId));
  state.calls = state.allCalls.filter((x) => scopeSet.has(x.clinicId || state.clinicId));
}

async function loadData({ forceRefresh = false } = {}) {
  $('#dash-loading')?.classList.remove('hidden');
  try {
    const ids = state.sharedClinicIds.length > 0 ? state.sharedClinicIds : [state.clinicId];
    const [appts, fus, cls, pts] = await Promise.all([
      getCachedClinicCollections(ids, 'appointments', { forceRefresh }),
      getCachedClinicCollections(ids, 'followUps', { forceRefresh }),
      getCachedClinicCollections(ids, 'calls', { forceRefresh }),
      getCachedClinicCollections(ids, 'patients', { forceRefresh })
    ]);

    state.allAppointments = appts.filter((x) => x && x.deleted !== true);
    state.allFollowUps = fus.filter((x) => x && x.deleted !== true && x.status !== 'cancelled');
    state.allCalls = cls.filter((x) => x && x.deleted !== true);

    applyClinicScope();

    const pMap = new Map();
    pts.forEach((data) => {
      if (data && data.deleted !== true) {
        pMap.set(data.id, data);
      }
    });
    state.patientsById = pMap;
  } catch (err) {
    console.error(err);
  } finally {
    $('#dash-loading')?.classList.add('hidden');
  }
}

function renderAppointmentList() {
  const list = $('#dash-list');
  if (!list) return;

  const { start, end } = state.currentRange;
  const rangeAppts = state.appointments.filter((a) => a.date >= start && a.date <= end);

  if (rangeAppts.length === 0) {
    list.innerHTML = `<div class="p-8 text-center text-ink-faint text-[13px]">No appointments in this range.</div>`;
    return;
  }

  rangeAppts.sort((a, b) => (a.date + a.slot).localeCompare(b.date + b.slot));
  const showClinicBadge = state.sharedClinicIds.length > 1;
  list.innerHTML = rangeAppts
    .map((a, idx) => {
      const isNoMed = a.status === 'cancelled' && a.cancelledReason === 'no_medicine';
      const statusCls = a.status === 'seen'
        ? 'bg-emerald-100 text-emerald-700'
        : isNoMed
          ? 'bg-slate-200 text-slate-700'
          : a.status === 'cancelled'
            ? 'bg-red-100 text-red-700'
            : 'bg-surface-hover text-ink-mute';
      const statusText = isNoMed ? 'No Med' : a.status;
      const newBadge = a.type === 'new'
        ? `<span class="px-1.5 py-0.5 rounded text-[9px] font-bold uppercase bg-indigo-600 text-white">New</span>`
        : '';
      const clinicBadge = showClinicBadge && a.clinicId
        ? clinicBadgeHtml(a.clinicId, { compact: true })
        : '';
      return `
      <div data-href="/appointment?id=${encodeURIComponent(a.id)}" class="flex items-center gap-3 px-4 py-2.5 hover:bg-surface-hover transition-colors border-b border-hairline/50 last:border-b-0 cursor-pointer">
        <div class="w-5 shrink-0 text-[11px] font-bold text-ink-faint tnum text-right">${idx + 1}</div>
        <div class="w-[70px] shrink-0">
          <div class="text-[12px] font-bold text-ink tnum">${esc(fmtSlot(a.slot))}</div>
          <div class="text-[10px] text-ink-faint tnum">${esc(fmtDate(a.date))}</div>
        </div>
        <div class="flex-1 min-w-0">
          <div class="text-[13.5px] font-semibold text-ink truncate">${esc(a.patientName)}</div>
          <div class="flex flex-wrap gap-1 mt-0.5 items-center">
            ${clinicBadge}
            ${newBadge}
            <span class="px-1.5 py-0.5 rounded text-[9px] font-bold uppercase ${a.mode === 'call' ? 'bg-pink-100 text-pink-700' : 'bg-blue-100 text-blue-700'}">${esc(a.mode || 'Visit')}</span>
            <span class="px-1.5 py-0.5 rounded text-[9px] font-bold uppercase ${statusCls}">${esc(statusText)}</span>
          </div>
        </div>
      </div>`;
    })
    .join('');

  list.querySelectorAll('[data-href]').forEach((row) => {
    row.addEventListener('click', () => {
      const href = row.getAttribute('data-href');
      if (href) window.location.href = href;
    });
  });
}

function renderCallRows(targetEl, merged) {
  if (merged.length === 0) {
    targetEl.innerHTML = `<div class="p-8 text-center text-ink-faint text-[13px]">No calls in this range.</div>`;
    return;
  }

  const months = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  const showClinicBadge = state.sharedClinicIds.length > 1;

  targetEl.innerHTML = merged
    .map((item) => {
      const isProblem = item._type === 'problem';
      let timeStr = '—';
      let dateStr = '';

      if (isProblem) {
        if (item.createdAt && typeof item.createdAt.seconds === 'number') {
          const cDate = new Date(item.createdAt.seconds * 1000);
          timeStr = `${String(cDate.getHours()).padStart(2, '0')}:${String(cDate.getMinutes()).padStart(2, '0')}`;
          dateStr = `${String(cDate.getDate()).padStart(2, '0')} ${months[cDate.getMonth()]}`;
        }
      } else {
        timeStr = fmtSlot(item.slot);
        dateStr = fmtDate(item.date);
      }

      const url = isProblem
        ? `/call?id=${encodeURIComponent(item.id)}`
        : `/appointment?id=${encodeURIComponent(item.id)}`;
      const clinicBadge = showClinicBadge && item.clinicId
        ? clinicBadgeHtml(item.clinicId, { compact: true })
        : '';

      return `
        <div data-href="${url}" class="flex items-center gap-3 px-4 py-2.5 hover:bg-surface-hover transition-colors border-b border-hairline/50 last:border-b-0 cursor-pointer">
          <div class="w-[70px] shrink-0">
            <div class="text-[12px] font-bold text-ink tnum">${esc(timeStr)}</div>
            <div class="text-[10px] text-ink-faint tnum">${esc(dateStr)}</div>
          </div>
          <div class="flex-1 min-w-0">
            <div class="text-[13.5px] font-semibold text-ink truncate">${esc(item.patientName)}</div>
            <div class="text-[11px] text-ink-mute truncate">${esc(isProblem ? item.reason || 'No reason' : 'Scheduled Call')}</div>
          </div>
          <div class="shrink-0 flex items-center gap-1">
            ${clinicBadge}
            <span class="px-1.5 py-0.5 rounded text-[9px] font-bold uppercase ${
              isProblem ? 'bg-pink-100 text-pink-700' : 'bg-blue-100 text-blue-700'
            }">${isProblem ? 'Problem' : 'Scheduled'}</span>
          </div>
        </div>`;
    })
    .join('');

  targetEl.querySelectorAll('[data-href]').forEach((row) => {
    row.addEventListener('click', () => {
      const href = row.getAttribute('data-href');
      if (href) window.location.href = href;
    });
  });
}

function renderCallsFiltered() {
  const targetEl = $('#dash-calls-desktop');
  if (!targetEl) return;

  const { start, end } = state.currentRange;

  const rangeCalls = state.calls
    .filter((c) => {
      if (!c.createdAt || typeof c.createdAt.seconds !== 'number') return false;
      if (c.status !== 'pending') return false;
      const cDate = new Date(c.createdAt.seconds * 1000);
      const iso = `${cDate.getFullYear()}-${String(cDate.getMonth() + 1).padStart(2, '0')}-${String(cDate.getDate()).padStart(2, '0')}`;
      return iso >= start && iso <= end;
    })
    .map((c) => ({ ...c, _type: 'problem' }));

  const rangeCallAppts = state.callAppts
    .filter((a) => a.date >= start && a.date <= end && a.status === 'booked')
    .map((a) => ({ ...a, _type: 'scheduled' }));

  const merged = [...rangeCalls, ...rangeCallAppts];

  if (merged.length === 0) {
    targetEl.innerHTML = `<div class="p-8 text-center text-ink-faint text-[13px]">No pending calls.</div>`;
    return;
  }

  merged.sort((a, b) => {
    const aTime = a.createdAt?.seconds || (a.date ? new Date(a.date).getTime() / 1000 : 0);
    const bTime = b.createdAt?.seconds || (b.date ? new Date(b.date).getTime() / 1000 : 0);
    return bTime - aTime;
  });

  renderCallRows(targetEl, merged);
}

function renderCallsMobile() {
  const targetEl = $('#dash-mobile-calls');
  if (!targetEl) return;

  const pendingProblems = state.calls
    .filter((c) => c.status === 'pending')
    .map((c) => ({ ...c, _type: 'problem' }));

  const pendingScheduled = state.callAppts
    .filter((a) => a.status === 'booked' && a.date >= todayISO())
    .map((a) => ({ ...a, _type: 'scheduled' }));

  const merged = [...pendingProblems, ...pendingScheduled];

  if (merged.length === 0) {
    targetEl.innerHTML = `<div class="p-8 text-center text-ink-faint text-[13px]">No pending calls.</div>`;
    return;
  }

  merged.sort((a, b) => {
    const aTime = a.createdAt?.seconds || (a.date ? new Date(a.date).getTime() / 1000 : 0);
    const bTime = b.createdAt?.seconds || (b.date ? new Date(b.date).getTime() / 1000 : 0);
    return bTime - aTime;
  });

  renderCallRows(targetEl, merged);
}

function renderNewPatientSources(activeAppts) {
  const root = $('#dash-new-sources');
  if (!root) return;

  const newAppts = activeAppts.filter((a) => a.type === 'new');
  if (newAppts.length === 0) {
    root.innerHTML = `<div class="text-[12px] text-ink-faint">No new patients in this range.</div>`;
    return;
  }

  const seenPatientIds = new Set();
  const counts = new Map();

  newAppts.forEach((a) => {
    if (a.patientId) {
      if (seenPatientIds.has(a.patientId)) return;
      seenPatientIds.add(a.patientId);
    }
    const patient = a.patientId ? state.patientsById.get(a.patientId) : null;
    const rawSource = String(a.referral || patient?.referral || '').trim();
    const label = rawSource || 'Unspecified';
    counts.set(label, (counts.get(label) || 0) + 1);
  });

  const sorted = [...counts.entries()].sort((a, b) => b[1] - a[1]);
  const total = sorted.reduce((sum, [, count]) => sum + count, 0) || 1;

  root.innerHTML = sorted
    .map(([label, count]) => {
      const pct = Math.round((count / total) * 100);
      return `
        <div class="flex flex-col gap-1">
          <div class="flex items-center justify-between text-[12.5px]">
            <span class="font-medium text-ink">${esc(label)}</span>
            <span class="font-bold text-ink tnum">${count} <span class="text-ink-faint font-normal">(${pct}%)</span></span>
          </div>
          <div class="w-full h-1.5 bg-surface-hover rounded-full overflow-hidden">
            <div class="h-full bg-blue-500 rounded-full transition-all duration-500" style="width: ${pct}%"></div>
          </div>
        </div>`;
    })
    .join('');
}

function render() {
  const { start, end } = state.currentRange;
  const today = todayISO();

  const rangeAppts = state.appointments.filter((a) => a.date >= start && a.date <= end);
  const activeAppts = rangeAppts.filter((a) => a.status !== 'cancelled');

  const total = activeAppts.length;
  const seen = activeAppts.filter((a) => a.status === 'seen').length;
  const newPts = activeAppts.filter((a) => a.type === 'new').length;
  const followupAppts = activeAppts.filter((a) => a.type === 'followup').length;

  const unpaid = activeAppts.filter(
    (a) =>
      a.status === 'seen' &&
      !(a.notes && (a.notes.includes('Invoice:') || a.notes.includes('[No Bill]')))
  ).length;

  const problemCallsInRange = state.calls.filter((c) => {
    if (!c.createdAt || typeof c.createdAt.seconds !== 'number') return false;
    if (c.status !== 'pending') return false;
    const cDate = new Date(c.createdAt.seconds * 1000);
    const iso = `${cDate.getFullYear()}-${String(cDate.getMonth() + 1).padStart(2, '0')}-${String(cDate.getDate()).padStart(2, '0')}`;
    return iso >= start && iso <= end;
  }).length;

  const scheduledCallsInRange = state.callAppts.filter(
    (a) => a.date >= start && a.date <= end && a.status === 'booked'
  ).length;

  const totalCalls = problemCallsInRange + scheduledCallsInRange;

  if ($('#stat-total')) $('#stat-total').textContent = total;
  if ($('#stat-seen')) $('#stat-seen').textContent = seen;
  const showAllSub = state.sharedClinicIds.length > 1 && state.viewClinicFilter === 'all';
  const totalSubEl = $('#stat-total-sub');
  const seenSubEl = $('#stat-seen-sub');
  if (totalSubEl) {
    if (showAllSub) {
      totalSubEl.textContent = state.sharedClinicIds
        .map((cid) => `${activeAppts.filter((a) => (a.clinicId || state.clinicId) === cid).length} ${clinicCode(cid)}`)
        .join(' · ');
      totalSubEl.classList.remove('hidden');
    } else {
      totalSubEl.classList.add('hidden');
    }
  }
  if (seenSubEl) {
    if (showAllSub) {
      seenSubEl.textContent = state.sharedClinicIds
        .map((cid) => `${activeAppts.filter((a) => a.status === 'seen' && (a.clinicId || state.clinicId) === cid).length} ${clinicCode(cid)}`)
        .join(' · ');
      seenSubEl.classList.remove('hidden');
    } else {
      seenSubEl.classList.add('hidden');
    }
  }
  if ($('#stat-new')) $('#stat-new').textContent = newPts;
  if ($('#stat-fu')) $('#stat-fu').textContent = followupAppts;
  if ($('#stat-unpaid')) $('#stat-unpaid').textContent = unpaid;
  if ($('#stat-calls')) $('#stat-calls').textContent = totalCalls;
  if ($('#stat-calls-sub')) {
    $('#stat-calls-sub').textContent =
      totalCalls === 0
        ? 'none pending'
        : `${problemCallsInRange} problem · ${scheduledCallsInRange} scheduled`;
  }

  renderAppointmentList();
  renderCallsFiltered();
  renderCallsMobile();
  renderNewPatientSources(activeAppts);

  // Last 7 Days Trend (exclude cancelled)
  const trendEl = $('#dash-trend');
  if (trendEl) {
    const last7 = [];
    for (let i = 6; i >= 0; i--) {
      const d = addDays(today, -i);
      const count = state.appointments.filter((a) => a.date === d && a.status !== 'cancelled').length;
      last7.push({ date: d, count });
    }
    const maxTrend = Math.max(...last7.map((x) => x.count), 1);

    trendEl.innerHTML = last7
      .map((t) => {
        const h = (t.count / maxTrend) * 100;
        const day = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'][isoToDate(t.date).getDay()];
        return `
          <div class="flex-1 flex flex-col items-center justify-end h-full gap-1 group">
            <div class="text-[10px] font-bold text-ink-mute opacity-0 group-hover:opacity-100 transition-opacity mb-1">${t.count}</div>
            <div class="w-full bg-accent/20 rounded-t-sm group-hover:bg-accent transition-colors" style="height: ${h}%; min-height: ${t.count > 0 ? '4px' : '0'};"></div>
            <div class="text-[10px] font-medium text-ink-faint">${day}</div>
          </div>`;
      })
      .join('');
  }

  // New vs Returning Mix (active appointments only)
  let newCount = 0;
  let returningCount = 0;

  const uniquePatients = new Set(activeAppts.map((a) => a.patientId).filter(Boolean));
  uniquePatients.forEach((pId) => {
    const apptsForP = activeAppts.filter((a) => a.patientId === pId);
    const isNew = apptsForP.some((a) => a.type === 'new');
    if (isNew) newCount++;
    else returningCount++;
  });

  const totalUnique = newCount + returningCount || 1;
  const newPct = Math.round((newCount / totalUnique) * 100);
  const retPct = 100 - newPct;

  if ($('#mix-new')) $('#mix-new').textContent = newCount;
  if ($('#mix-returning')) $('#mix-returning').textContent = returningCount;
  if ($('#mix-bar-new')) $('#mix-bar-new').style.width = `${newPct}%`;
  if ($('#mix-bar-returning')) $('#mix-bar-returning').style.width = `${retPct}%`;
}