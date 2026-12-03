// ============================================================
// Dashboard View Controller
//
// Controller for /dashboard
// ============================================================

import { isAdmin } from './lib/auth-guards.js';
import { getActiveClinicId } from './lib/clinic-context.js';
import { todayISO, addDays, fmtDate, fmtSlot, isoToDate } from './date-utils.js';
import { esc } from './lib/format.js';
import { collection, query, where, getDocs } from 'https://www.gstatic.com/firebasejs/10.12.2/firebase-firestore.js';
import { db } from './lib/firebase-init.js';

const $ = (sel) => document.querySelector(sel);

const state = {
  clinicId: null,
  appointments: [],
  followUps: [],
  calls: [],        // Problem calls
  callAppts: [],    // Scheduled call-mode appointments
  patientsById: new Map(),
  currentRange: { start: '', end: '', label: 'Today' }
};

export async function startDashboard() {
  if (!isAdmin()) {
    location.replace('/day');
    return;
  }

  state.clinicId = getActiveClinicId();
  await loadData();

  const filterEl = $('#dash-filter');
  if (filterEl) {
    filterEl.addEventListener('change', () => {
      state.currentRange = getDateRange(filterEl.value);
      render();
    });
  }

  state.currentRange = getDateRange('today');
  render();
}

function getDateRange(filterVal) {
  const today = new Date();
  const y = today.getFullYear();
  const m = today.getMonth();
  const d = today.getDate();

  const fmt = (dateObj) => {
    const yy = dateObj.getFullYear();
    const mm = String(dateObj.getMonth() + 1).padStart(2, '0');
    const dd = String(dateObj.getDate()).padStart(2, '0');
    return `${yy}-${mm}-${dd}`;
  };

  const startOfWeek = new Date(today);
  startOfWeek.setDate(d - today.getDay());

  switch (filterVal) {
    case 'today':
      return { start: fmt(today), end: fmt(today), label: 'Today' };
    case 'yesterday': {
      const yd = new Date(today);
      yd.setDate(d - 1);
      return { start: fmt(yd), end: fmt(yd), label: 'Yesterday' };
    }
    case 'tomorrow': {
      const tm = new Date(today);
      tm.setDate(d + 1);
      return { start: fmt(tm), end: fmt(tm), label: 'Tomorrow' };
    }
    case 'this_week': {
      const end = new Date(startOfWeek);
      end.setDate(startOfWeek.getDate() + 6);
      return { start: fmt(startOfWeek), end: fmt(end), label: 'This Week' };
    }
    case 'last_week': {
      const start = new Date(startOfWeek);
      start.setDate(start.getDate() - 7);
      const end = new Date(start);
      end.setDate(start.getDate() + 6);
      return { start: fmt(start), end: fmt(end), label: 'Last Week' };
    }
    case 'last_7': {
      const start = new Date(today);
      start.setDate(d - 6);
      return { start: fmt(start), end: fmt(today), label: 'Last 7 Days' };
    }
    case 'last_15': {
      const start = new Date(today);
      start.setDate(d - 14);
      return { start: fmt(start), end: fmt(today), label: 'Last 15 Days' };
    }
    case 'last_21': {
      const start = new Date(today);
      start.setDate(d - 20);
      return { start: fmt(start), end: fmt(today), label: 'Last 21 Days' };
    }
    case 'this_month': {
      const start = new Date(y, m, 1);
      const end = new Date(y, m + 1, 0);
      return { start: fmt(start), end: fmt(end), label: 'This Month' };
    }
    case 'last_month': {
      const start = new Date(y, m - 1, 1);
      const end = new Date(y, m, 0);
      return { start: fmt(start), end: fmt(end), label: 'Last Month' };
    }
    case 'this_quarter': {
      const q = Math.floor(m / 3);
      const start = new Date(y, q * 3, 1);
      const end = new Date(y, (q + 1) * 3, 0);
      return { start: fmt(start), end: fmt(end), label: 'This Quarter' };
    }
    case 'last_quarter': {
      const q = Math.floor(m / 3) - 1;
      const start = new Date(y, q * 3, 1);
      const end = new Date(y, (q + 1) * 3, 0);
      return { start: fmt(start), end: fmt(end), label: 'Last Quarter' };
    }
    case 'this_year':
      return { start: `${y}-01-01`, end: `${y}-12-31`, label: 'This Year' };
    case 'last_year':
      return { start: `${y - 1}-01-01`, end: `${y - 1}-12-31`, label: 'Last Year' };
    case 'last_365': {
      const start = new Date(today);
      start.setDate(d - 364);
      return { start: fmt(start), end: fmt(today), label: 'Last 365 Days' };
    }
    default:
      return { start: fmt(today), end: fmt(today), label: 'Today' };
  }
}

async function loadData() {
  $('#dash-loading')?.classList.remove('hidden');
  try {
    const cId = state.clinicId;
    const [appts, fus, cls, pts] = await Promise.all([
      getDocs(query(collection(db, 'appointments'), where('clinicId', '==', cId))),
      getDocs(query(collection(db, 'followUps'), where('clinicId', '==', cId))),
      getDocs(query(collection(db, 'calls'), where('clinicId', '==', cId))),
      getDocs(query(collection(db, 'patients'), where('clinicId', '==', cId)))
    ]);

    const allAppts = appts.docs
      .map((d) => ({ id: d.id, ...d.data() }))
      .filter((x) => x.deleted !== true);

    state.appointments = allAppts;
    state.callAppts = allAppts.filter((x) => x.mode === 'call' && x.status !== 'cancelled');
    state.followUps = fus.docs
      .map((d) => ({ id: d.id, ...d.data() }))
      .filter((x) => x.deleted !== true && x.status !== 'cancelled');
    state.calls = cls.docs
      .map((d) => ({ id: d.id, ...d.data() }))
      .filter((x) => x.deleted !== true);

    const pMap = new Map();
    pts.docs.forEach((d) => {
      const data = d.data();
      if (data.deleted !== true) {
        pMap.set(d.id, { id: d.id, ...data });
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
  list.innerHTML = rangeAppts
    .map(
      (a) => {
        const statusCls = a.status === 'seen'
          ? 'bg-emerald-100 text-emerald-700'
          : a.status === 'cancelled'
            ? 'bg-red-100 text-red-700'
            : 'bg-surface-hover text-ink-mute';
        return `
      <div data-href="/appointment?id=${encodeURIComponent(a.id)}" class="flex items-center gap-3 px-4 py-2.5 hover:bg-surface-hover transition-colors border-b border-hairline/50 last:border-b-0 cursor-pointer">
        <div class="w-[70px] shrink-0">
          <div class="text-[12px] font-bold text-ink tnum">${esc(fmtSlot(a.slot))}</div>
          <div class="text-[10px] text-ink-faint tnum">${esc(fmtDate(a.date))}</div>
        </div>
        <div class="flex-1 min-w-0">
          <div class="text-[13.5px] font-semibold text-ink truncate">${esc(a.patientName)}</div>
          <div class="flex gap-1 mt-0.5">
            <span class="px-1.5 py-0.5 rounded text-[9px] font-bold uppercase ${a.mode === 'call' ? 'bg-pink-100 text-pink-700' : 'bg-blue-100 text-blue-700'}">${esc(a.mode || 'Visit')}</span>
            <span class="px-1.5 py-0.5 rounded text-[9px] font-bold uppercase ${statusCls}">${esc(a.status)}</span>
          </div>
        </div>
      </div>`;
      }
    )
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
          <div class="shrink-0">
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