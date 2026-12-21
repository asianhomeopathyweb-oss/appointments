// ============================================================
// Day view
// ============================================================

import { esc } from './lib/format.js';
import { me, isAdmin } from './lib/auth-guards.js';
import {
  getActiveClinicId,
  getClinic,
  getSharedPatientClinicIds,
  clinicName,
  clinicCode,
  clinicBadgeHtml
} from './lib/clinic-context.js';
import { subscribeForDay, updateStatus, reschedule as rescheduleAppt } from './appointments.js';
import { createFromVisit, replacePendingWithVisit, findPendingForPatient, supersede, FOLLOWUP_CATEGORIES } from './followups.js';
import { create as createCall, subscribeMergedPending, resolve as resolveCall, convertScheduledToVisit } from './calls.js';
import { searchByName } from './patients.js';
import { openBillingDrawer } from './lib/billing-drawer.js';
import { openWhatsApp } from './lib/whatsapp.js';
import { generateSlots, isDayOpen } from './slot-grid.js';
import { todayISO, addDays, fmtDate, fmtSlot, isToday, isoToDate, intervalToDate } from './date-utils.js';
import { showToast } from './lib/toast.js';
import { checkSlotOccupancy, invalidateOccupancy } from './booking-policy.js';
import { startInvoiceSync } from './lib/invoice-sync.js';
import { writeAudit } from './lib/activity-log.js';
import { syncSlidingPill, morphButton, waitMs, renderDayTableSkeleton } from './lib/ui-fx.js';
import { doc, getDoc, updateDoc } from 'https://www.gstatic.com/firebasejs/10.12.2/firebase-firestore.js';
import { db } from './lib/firebase-init.js';

const state = {
  dateISO: todayISO(),
  clinicId: null,
  sharedClinicIds: [],
  viewClinicFilter: null, // 'all' or specific clinicId
  clinic: null,
  schedules: {},          // { [clinicId]: scheduleData | null }
  appointments: [],
  loadingAppointments: true,
  pendingCalls: { problem: [], scheduled: [] },
  unsubscribe: null,
  callsUnsubscribe: null,
  invoiceSyncUnsubscribe: null,
  activeAppt: null,
  activeCall: null,
  billingAppt: null,
  pendingFollowup: null,
  qcPatient: null,
  cameFromFollowup: false
};

const $ = (sel) => document.querySelector(sel);

export async function startDayView() {
  const m = me();
  if (!m) return;

  state.clinicId = getActiveClinicId();
  if (!state.clinicId) return;

  state.sharedClinicIds = getSharedPatientClinicIds(state.clinicId);
  state.viewClinicFilter = state.sharedClinicIds.length > 1 ? 'all' : state.clinicId;

  readQueryParams();

  const [activeClinic, loadedSchedules] = await Promise.all([
    getClinic(state.clinicId),
    Promise.all(state.sharedClinicIds.map(async (cid) => [cid, await loadSchedule(cid)]))
  ]);
  state.clinic = activeClinic;
  state.schedules = Object.fromEntries(loadedSchedules);

  wireNavButtons();
  wireDatePickers();
  wireRowModal();
  wireQuickCallModal();
  wireCallActionModal();
  wireBillingSync();
  wireBillingPromptModal();

  renderClinicFilter();
  renderHeader();
  renderGrid();
  subscribe();
  startCallsSubscription();
  state.invoiceSyncUnsubscribe = startInvoiceSync(
    state.sharedClinicIds,
    () => state.appointments,
    { dateISO: state.dateISO }
  );
}

function readQueryParams() {
  const p = new URLSearchParams(location.search);
  const d = p.get('date');
  if (d) state.dateISO = d;
  const c = p.get('clinic');
  if (c && isAdmin() && state.sharedClinicIds.length > 1) {
    if (c === 'all' || state.sharedClinicIds.includes(c)) {
      state.viewClinicFilter = c;
    }
  }
}

function getVisibleClinicIds() {
  if (state.sharedClinicIds.length <= 1) return [state.clinicId];
  if (state.viewClinicFilter === 'all') return state.sharedClinicIds;
  if (state.sharedClinicIds.includes(state.viewClinicFilter)) return [state.viewClinicFilter];
  return [state.clinicId];
}

function getScheduleForClinic(clinicId) {
  return state.schedules[clinicId] || null;
}

async function loadSchedule(clinicId) {
  try {
    const snap = await getDoc(doc(db, 'clinicSchedule', clinicId));
    if (!snap.exists()) return null;
    return snap.data();
  } catch { return null; }
}

function renderClinicFilter() {
  const wrap = $('#day-clinic-filter-wrap');
  const root = $('#day-clinic-filter');
  const hint = $('#day-clinic-filter-hint');
  if (!wrap || !root) return;

  if (state.sharedClinicIds.length <= 1 || !isAdmin()) {
    wrap.classList.add('hidden');
    return;
  }

  wrap.classList.remove('hidden');

  const allCodes = state.sharedClinicIds.map((cid) => clinicCode(cid)).join(' + ');
  const options = [
    { value: 'all', label: `All (${allCodes})` },
    ...state.sharedClinicIds.map((cid) => ({ value: cid, label: clinicCode(cid) }))
  ];

  root.innerHTML = options.map((opt) => {
    const active = state.viewClinicFilter === opt.value;
    const cls = active
      ? 'relative z-10 px-2.5 h-7 rounded-md text-[11.5px] font-bold text-white transition-colors cursor-pointer whitespace-nowrap'
      : 'relative z-10 px-2.5 h-7 rounded-md text-[11.5px] font-semibold text-ink-mute hover:text-ink transition-colors cursor-pointer whitespace-nowrap';
    return `<button type="button" data-clinic-filter="${esc(opt.value)}" ${active ? 'data-active-pill="1"' : ''} class="${cls}">${esc(opt.label)}</button>`;
  }).join('');

  const activeBtn = root.querySelector('[data-active-pill="1"]');
  if (activeBtn) syncSlidingPill(root, activeBtn, 'bg-blue-700 rounded-md shadow-2xs');

  if (hint) {
    hint.textContent = state.viewClinicFilter === 'all'
      ? `Showing ${allCodes} schedules`
      : `Showing ${clinicName(state.viewClinicFilter)} schedule`;
  }

  root.querySelectorAll('[data-clinic-filter]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const next = btn.getAttribute('data-clinic-filter');
      if (!next || next === state.viewClinicFilter) return;
      state.viewClinicFilter = next;

      const url = new URL(location.href);
      url.searchParams.set('clinic', next);
      history.replaceState(null, '', url);

      renderClinicFilter();
      renderGrid();
      subscribe();
      startCallsSubscription();
    });
  });
}

function renderHeader() {
  const summaryEl = $('#header-day-summary');
  const dateEl = $('#day-date');
  const subEl = $('#day-sub');

  if (summaryEl) {
    summaryEl.classList.remove('hidden');
    summaryEl.classList.add('flex');
  }
  if (dateEl) dateEl.textContent = fmtDate(state.dateISO);
  if (subEl) {
    const total = state.appointments.filter((a) => a.status !== 'cancelled').length;
    const seen = state.appointments.filter((a) => a.status === 'seen').length;
    subEl.textContent = total === 0 ? 'No appointments' : `${total} booked · ${seen} seen`;
  }

  const todayBtn = $('#day-today');
  if (todayBtn) todayBtn.classList.toggle('hidden', isToday(state.dateISO));

  const start = addDays(state.dateISO, -3);
  const days = [];
  for (let i = 0; i < 7; i++) days.push(addDays(start, i));

  const strip = $('#day-strip');
  if (strip) {
    strip.innerHTML = days.map(iso => {
      const isSelected = iso === state.dateISO;
      const isTodayDate = iso === todayISO();
      const d = isoToDate(iso);
      const dayName = ['SUN','MON','TUE','WED','THU','FRI','SAT'][d.getDay()];
      const dayNum = d.getDate();
      const monthShort = ['Jan','Feb','Mar','Apr','May','Jun','Jul','Aug','Sep','Oct','Nov','Dec'][d.getMonth()];

      const cls = isSelected
        ? 'bg-blue-700 text-white border border-blue-700 shadow-sm'
        : isTodayDate
          ? 'bg-surface text-accent border border-blue-400/90 ring-1 ring-blue-100 font-semibold'
          : 'bg-surface text-ink border border-hairline hover:bg-accent-soft hover:border-blue-300';

      return `
        <button type="button" data-day="${iso}"
          class="flex-1 flex flex-col items-center justify-center min-w-[60px] md:min-w-[66px] h-[50px] md:h-[54px] rounded-xl px-2 transition-all cursor-pointer ${cls}">
          <span class="text-[9px] font-bold tracking-wider uppercase opacity-80">${dayName}</span>
          <span class="text-[14px] md:text-[15px] font-bold tnum leading-tight mt-0.5">${dayNum} <span class="text-[10px] font-semibold opacity-75">${monthShort}</span></span>
        </button>`;
    }).join('');

    strip.querySelectorAll('[data-day]').forEach(el => {
      el.addEventListener('click', () => goDate(el.getAttribute('data-day')));
    });

    const selectedEl = strip.querySelector('.bg-blue-700');
    if (selectedEl) {
      selectedEl.scrollIntoView({ behavior: 'smooth', block: 'nearest', inline: 'center' });
    }
  }
}

function getCoveredSlotSet(slots, appointments) {
  const covered = new Set();
  if (!Array.isArray(slots) || slots.length === 0) return covered;

  for (const a of appointments || []) {
    if (!a?.slot || a.status === 'cancelled') continue;
    const duration = Math.max(1, Number(a.durationSlots) || 1);
    if (duration <= 1) continue;

    const startIdx = slots.indexOf(a.slot);
    if (startIdx === -1) continue;

    const endIdx = Math.min(slots.length, startIdx + duration);
    for (let i = startIdx + 1; i < endIdx; i++) {
      covered.add(slots[i]);
    }
  }
  return covered;
}

function buildTimelineEntries(visibleIds) {
  const entries = [];
  let anySchedule = false;
  let anyOpen = false;

  if (visibleIds.length <= 1) {
    const cid = visibleIds[0];
    const schedule = getScheduleForClinic(cid);
    const grouped = groupBySlot(state.appointments);
    const usedSlots = new Set();

    if (schedule) {
      anySchedule = true;
      if (isDayOpen(schedule, state.dateISO)) {
        anyOpen = true;
        const slots = generateSlots(schedule);
        const coveredSlots = getCoveredSlotSet(slots, state.appointments);

        slots.forEach((slot) => {
          const appts = grouped[slot] || [];
          usedSlots.add(slot);
          if (appts.length === 0 && coveredSlots.has(slot)) return;
          entries.push({
            clinicId: cid,
            slot,
            schedule,
            appts
          });
        });
      }
    }

    for (const [slot, appts] of Object.entries(grouped)) {
      if (usedSlots.has(slot) || appts.length === 0) continue;
      entries.push({
        clinicId: cid,
        slot,
        schedule: schedule || { slotMinutes: 15 },
        appts
      });
    }

    entries.sort((a, b) => (a.slot || '').localeCompare(b.slot || ''));
    return { entries, anySchedule, anyOpen };
  }

  // Unified multi-clinic view (one doctor across twin clinics):
  // Merge open clinic slot grids into a single chronological timeline (no duplicate empty rows).
  const slotSet = new Set();
  visibleIds.forEach((cid) => {
    const schedule = getScheduleForClinic(cid);
    if (!schedule) return;
    anySchedule = true;
    if (!isDayOpen(schedule, state.dateISO)) return;
    anyOpen = true;
    for (const s of generateSlots(schedule)) {
      slotSet.add(s);
    }
  });

  const unifiedSlots = [...slotSet].sort((a, b) => a.localeCompare(b));
  const grouped = groupBySlot(state.appointments);
  const coveredSlots = getCoveredSlotSet(unifiedSlots, state.appointments);
  const usedSlots = new Set();

  unifiedSlots.forEach((slot) => {
    const appts = grouped[slot] || [];
    usedSlots.add(slot);
    if (appts.length === 0 && coveredSlots.has(slot)) return;
    entries.push({
      clinicId: state.clinicId,
      slot,
      schedule: getScheduleForClinic(state.clinicId) || { slotMinutes: 15 },
      appts
    });
  });

  for (const [slot, appts] of Object.entries(grouped)) {
    if (usedSlots.has(slot) || appts.length === 0) continue;
    const firstCid = appts[0]?.clinicId || state.clinicId;
    entries.push({
      clinicId: firstCid,
      slot,
      schedule: getScheduleForClinic(firstCid) || { slotMinutes: 15 },
      appts
    });
  }

  entries.sort((a, b) => (a.slot || '').localeCompare(b.slot || ''));
  return { entries, anySchedule, anyOpen };
}

function renderGrid() {
  const tableRoot = $('#day-grid');
  const mobileRoot = $('#day-mobile-list');
  if (!tableRoot || !mobileRoot) return;

  if (state.loadingAppointments) {
    const sk = renderDayTableSkeleton(8);
    tableRoot.innerHTML = sk.desktop;
    mobileRoot.innerHTML = sk.mobile;
    return;
  }

  const visibleIds = getVisibleClinicIds();
  const showClinicBadge = state.sharedClinicIds.length > 1;
  const { entries, anySchedule, anyOpen } = buildTimelineEntries(visibleIds);

  if (!anySchedule && entries.length === 0) {
    tableRoot.innerHTML = `<tr><td colspan="4" class="p-10 text-center text-ink-mute">No schedule set up.</td></tr>`;
    mobileRoot.innerHTML = `<div class="p-10 text-center text-ink-mute">No schedule set up.</div>`;
    return;
  }

  if (!anyOpen && entries.length === 0) {
    const closedLabel = visibleIds.length > 1 ? 'All selected clinics are closed on this day.' : 'Clinic is closed on this day.';
    tableRoot.innerHTML = `<tr><td colspan="4" class="p-10 text-center text-ink-mute">${closedLabel}</td></tr>`;
    mobileRoot.innerHTML = `<div class="p-10 text-center text-ink-mute">${closedLabel}</div>`;
    return;
  }

  let tableHtml = '';
  let mobileHtml = '';

  entries.forEach((entry) => {
    const { clinicId: entryClinicId, slot, schedule, appts } = entry;
    const clinicPill = showClinicBadge ? clinicBadgeHtml(entryClinicId, { compact: true }) : '';
    const slotMins = schedule?.slotMinutes || 15;

    if (appts.length === 0) {
      tableHtml += `
        <tr class="bg-surface/60 hover:bg-blue-50/65 transition-colors group cursor-pointer" data-empty-slot="${esc(slot)}" data-slot-clinic="${esc(entryClinicId)}">
          <td class="px-4 py-3 text-[13px] font-bold text-slate-700 group-hover:text-blue-800 whitespace-nowrap border-l-[3px] border-l-transparent group-hover:border-l-blue-500">
            ${fmtSlot(slot)}
          </td>
          <td colspan="3" class="px-4 py-3 text-[12.5px] text-ink-faint group-hover:text-blue-700">
            <div class="flex items-center justify-between gap-2">
              <span class="italic">Available slot</span>
              <span class="opacity-0 group-hover:opacity-100 transition-opacity text-[10.5px] font-bold uppercase tracking-wider px-2.5 py-0.5 rounded-full bg-blue-100 text-blue-800">+ Book</span>
            </div>
          </td>
        </tr>`;

      mobileHtml += `
        <div class="flex items-center justify-between gap-3 px-3.5 py-3 bg-surface/60 hover:bg-blue-50/65 transition-colors cursor-pointer border-b border-hairline border-l-[3px] border-l-transparent hover:border-l-blue-500 last:border-0 group" data-empty-slot="${esc(slot)}" data-slot-clinic="${esc(entryClinicId)}">
          <div class="flex items-center gap-3 min-w-0">
            <div class="w-[58px] shrink-0 text-[12.5px] font-bold text-slate-700 group-hover:text-blue-800 whitespace-nowrap">${fmtSlot(slot)}</div>
            <div class="text-[12.5px] text-ink-faint italic group-hover:text-blue-700 truncate">Available slot</div>
          </div>
          <span class="text-[10px] font-bold uppercase tracking-wider px-2 py-0.5 rounded-full bg-blue-50 text-blue-700 border border-blue-200/80 shrink-0">+ Book</span>
        </div>`;
    } else {
      appts.forEach((a) => {
        const apptClinicId = a.clinicId || entryClinicId;
        const apptSchedule = getScheduleForClinic(apptClinicId) || schedule;
        const apptSlotMins = apptSchedule?.slotMinutes || slotMins;
        const apptClinicPill = showClinicBadge ? clinicBadgeHtml(apptClinicId, { compact: true }) : '';
        const status = a.status || 'booked';
        const isSeen = status === 'seen';
        const isCancelled = status === 'cancelled';
        const isNoMed = isCancelled && a.cancelledReason === 'no_medicine';
        const hasInvoice = a.notes && (a.notes.includes('Invoice:') || a.notes.includes('[No Bill]'));

        const rowTint = isNoMed
          ? 'bg-slate-100/75 hover:bg-slate-100 border-l-[3px] border-l-slate-400'
          : isCancelled
            ? 'bg-rose-50/45 hover:bg-rose-50/80 border-l-[3px] border-l-rose-400'
            : isSeen
              ? (hasInvoice
                  ? 'bg-emerald-50/35 hover:bg-emerald-50/70 border-l-[3px] border-l-emerald-500'
                  : 'bg-amber-50/45 hover:bg-amber-50/80 border-l-[3px] border-l-amber-500')
              : (a.mode === 'call'
                  ? 'bg-pink-50/30 hover:bg-pink-50/65 border-l-[3px] border-l-pink-400'
                  : 'bg-surface hover:bg-blue-50/55 border-l-[3px] border-l-blue-500');

        let statusBadge = '';
        if (isNoMed) {
          statusBadge = `<span class="px-2.5 py-1 rounded-full bg-slate-200/85 text-slate-700 border border-slate-300 text-[10px] md:text-[11px] font-bold uppercase tracking-wide inline-flex items-center gap-1"><i class="bi bi-dash-circle"></i> No Med · Not Counted</span>`;
        } else if (isCancelled) {
          statusBadge = `<span class="px-2.5 py-1 rounded-full bg-rose-100 text-rose-700 border border-rose-200/80 text-[10px] md:text-[11px] font-bold uppercase tracking-wide">Cancelled</span>`;
        } else if (isSeen) {
          statusBadge = hasInvoice
            ? `<span class="px-2.5 py-1 rounded-full bg-emerald-100 text-emerald-800 border border-emerald-200/80 text-[10px] md:text-[11px] font-bold uppercase tracking-wide inline-flex items-center gap-1"><i class="bi bi-check-circle-fill"></i> Completed</span>`
            : `<span class="px-2.5 py-1 rounded-full bg-amber-100 text-amber-800 border border-amber-300/80 text-[10px] md:text-[11px] font-bold uppercase tracking-wide inline-flex items-center gap-1"><i class="bi bi-exclamation-circle-fill"></i> Unpaid</span>`;
        } else {
          statusBadge = `
            <div class="hidden md:flex flex-nowrap gap-1.5 justify-end">
               <button data-action="seen" data-id="${a.id}" class="btn-press h-7 px-2.5 rounded-lg bg-emerald-100/80 hover:bg-emerald-200/80 text-emerald-800 border border-emerald-200 text-[10px] font-bold flex items-center gap-1 transition-colors whitespace-nowrap cursor-pointer">
                 <i class="bi bi-check-circle-fill"></i> Complete
               </button>
               <button data-action="reschedule" data-id="${a.id}" class="h-7 px-2.5 rounded-lg bg-amber-100/80 hover:bg-amber-200/80 text-amber-800 border border-amber-200 text-[10px] font-bold flex items-center gap-1 transition-colors whitespace-nowrap cursor-pointer">
                 <i class="bi bi-clock-fill"></i> Reschedule
               </button>
               <button data-action="cancel" data-id="${a.id}" class="h-7 px-2.5 rounded-lg bg-rose-50 hover:bg-rose-100 text-rose-700 border border-rose-200/70 text-[10px] font-bold flex items-center gap-1 transition-colors whitespace-nowrap cursor-pointer">
                 <i class="bi bi-x-circle-fill"></i> Cancel
               </button>
            </div>`;
        }

        const typePillCls = a.type === 'new'
          ? 'bg-blue-600 text-white shadow-2xs'
          : 'bg-blue-100 text-blue-800 border border-blue-200/80';

        const modePillCls = a.mode === 'call'
          ? 'bg-pink-100 text-pink-800 border border-pink-200/70'
          : 'bg-sky-100 text-sky-800 border border-sky-200/70';

        tableHtml += `
          <tr class="${rowTint} transition-colors border-b border-hairline cursor-pointer group" data-appt-id="${a.id}">
            <td class="px-4 py-2.5 whitespace-nowrap text-[13px] font-bold text-ink ${isCancelled ? 'opacity-60' : ''}">
              ${fmtSlot(slot)} – ${fmtSlot(addSlot(slot, apptSlotMins, a.durationSlots || 1))}
            </td>
            <td class="px-3 py-2.5 whitespace-nowrap">
              <div class="flex gap-1 items-center ${isCancelled ? 'opacity-60' : ''}">
                ${apptClinicPill}
                <span class="px-2 py-0.5 rounded-md ${typePillCls} text-[9px] font-bold uppercase tracking-wider">${a.type === 'new' ? 'New' : 'F/U'}</span>
                <span class="px-2 py-0.5 rounded-md ${modePillCls} text-[9px] font-bold uppercase tracking-wider">${a.mode || 'Visit'}</span>
              </div>
            </td>
            <td class="px-4 py-2.5 text-[13.5px] md:text-[14px] font-bold text-ink group-hover:text-blue-700 transition-colors ${isNoMed ? 'opacity-70 line-through text-slate-600' : isCancelled ? 'opacity-60 line-through text-rose-900' : ''}">
              ${esc(a.patientName)}
            </td>
            <td class="px-4 py-2.5 text-right whitespace-nowrap">
               ${statusBadge}
            </td>
          </tr>`;

        mobileHtml += `
          <div class="flex items-center gap-2.5 px-3.5 py-3 ${rowTint} transition-colors cursor-pointer group border-b border-hairline last:border-0 ${isSeen && hasInvoice ? 'opacity-75' : ''}" data-appt-id="${a.id}">
            <div class="w-[58px] shrink-0 text-[12.5px] font-bold text-ink whitespace-nowrap ${isCancelled ? 'opacity-60' : ''}">
              ${fmtSlot(slot)}
            </div>
            <div class="flex-1 min-w-0 flex items-center gap-1.5">
              ${apptClinicPill}
              <span class="text-[13.5px] font-bold text-ink group-hover:text-blue-700 transition-colors truncate ${isNoMed ? 'opacity-70 line-through text-slate-600' : isCancelled ? 'opacity-60 line-through text-rose-900' : ''}">
                ${esc(a.patientName)}
              </span>
            </div>
            <div class="shrink-0 flex items-center gap-1">
               ${isNoMed
                 ? `<span class="px-2 py-0.5 rounded-md bg-slate-200/85 text-slate-700 border border-slate-300 text-[9px] font-bold uppercase tracking-wider">No Med</span>`
                 : isCancelled
                   ? `<button data-action="rebook" data-id="${a.id}" class="px-2 py-1 rounded-md bg-rose-600 text-white text-[9px] font-bold uppercase tracking-wider shadow-sm hover:bg-rose-700 transition-colors">Re-book</button>`
                   : isSeen
                   ? (hasInvoice
                       ? `<span class="px-2 py-1 rounded-md bg-emerald-100 text-emerald-800 border border-emerald-200 text-[9px] font-bold uppercase tracking-wider flex items-center gap-1"><i class="bi bi-check-circle-fill"></i> Done</span>`
                       : `<span class="px-2 py-1 rounded-md bg-amber-100 text-amber-800 border border-amber-300 text-[9px] font-bold uppercase tracking-wider flex items-center gap-1"><i class="bi bi-exclamation-circle-fill"></i> Unpaid</span>`)
                   : `<span class="px-1.5 py-0.5 rounded-md ${typePillCls} text-[9px] font-bold uppercase tracking-wider">${a.type === 'new' ? 'N' : 'F'}</span>
                      <span class="px-1.5 py-0.5 rounded-md ${modePillCls} text-[9px] font-bold uppercase tracking-wider">${a.mode === 'call' ? 'C' : 'V'}</span>`}
            </div>
          </div>`;
      });
    }
  });

  tableRoot.innerHTML = tableHtml;
  mobileRoot.innerHTML = mobileHtml;

  [tableRoot, mobileRoot].forEach(root => {
    root.querySelectorAll('[data-empty-slot]').forEach(el => {
      el.addEventListener('click', (e) => {
        e.stopPropagation();
        onEmptySlotClick(
          el.getAttribute('data-empty-slot'),
          el.getAttribute('data-slot-clinic') || state.clinicId
        );
      });
    });

    root.querySelectorAll('[data-appt-id]').forEach(el => {
      el.addEventListener('click', (e) => {
        if (e.target.closest('[data-action]')) return;
        const id = el.getAttribute('data-appt-id');
        const appt = state.appointments.find(a => a.id === id);
        if (!appt) return;

        if (window.innerWidth < 768) {
          openRowModal(appt);
        } else {
          location.href = `/appointment?id=${encodeURIComponent(id)}`;
        }
      });
    });

    root.querySelectorAll('[data-action]').forEach(el => {
      el.addEventListener('click', async (e) => {
        e.stopPropagation();
        const action = el.getAttribute('data-action');
        const id = el.getAttribute('data-id');
        await handleRowAction(action, id);
      });
    });
  });
}

// ============================================================
// BILLING SYNC LOGIC
// ============================================================
function wireBillingSync() {
  window.addEventListener('invoice-saved', async (e) => {
    const { invoiceId, appointmentId } = e.detail;
    if (!appointmentId) return;
    if (!invoiceId) return;

    const appt = state.appointments.find(a => a.id === appointmentId);
    if (!appt) return;

    const existingNotes = appt.notes || '';
    const cleanNotes = existingNotes.replace(/Invoice:\s*\S+/g, '').replace(/\[No Bill\]/g, '').trim();
    const newNotes = (cleanNotes + ` Invoice: ${invoiceId}`).trim();
    const patch = { notes: newNotes };
    const wasBooked = !appt.status || appt.status === 'booked';
    if (wasBooked) patch.status = 'seen';

    try {
      await updateDoc(doc(db, 'appointments', appointmentId), patch);
      if (wasBooked) {
        invalidateOccupancy(appt.clinicId || state.clinicId, appt.date);
      }
      state.cameFromFollowup = false;
    } catch (err) {
      console.error('Failed to sync invoice with appointment:', err);
    }
  });

  window.addEventListener('billing-drawer-closed', () => {
    state.cameFromFollowup = false;
  });
}

// ============================================================
// BILLING PROMPT MODAL
// ============================================================

function openBillingPrompt(appt) {
  state.billingAppt = appt;
  $('#bp-backdrop').classList.remove('hidden');
  $('#bp-modal').classList.remove('hidden');
  $('#bp-modal').classList.add('flex');
}

function closeBillingPrompt() {
  $('#bp-backdrop').classList.add('hidden');
  $('#bp-modal').classList.add('hidden');
  $('#bp-modal').classList.remove('flex');
}

function wireBillingPromptModal() {
  $('#bp-backdrop')?.addEventListener('click', () => {
    closeBillingPrompt();
    state.billingAppt = null;
  });

  $('#bp-btn-bill')?.addEventListener('click', () => {
    const appt = state.billingAppt;
    if (!appt) return;

    closeBillingPrompt();
    state.cameFromFollowup = true;
    openBillingDrawer(appt.patientId, appt.id, 'invoice', appt.clinicId || state.clinicId);
  });

  $('#bp-btn-nobill')?.addEventListener('click', async () => {
    const appt = state.billingAppt;
    if (!appt) return;

    closeBillingPrompt();

    try {
      const existingNotes = appt.notes || '';
      const cleanNotes = existingNotes.replace(/Invoice:\s*\S+/g, '').replace(/\[No Bill\]/g, '').trim();
      const newNotes = (cleanNotes + ' [No Bill]').trim();
      await updateDoc(doc(db, 'appointments', appt.id), { notes: newNotes });
      showToast('Marked as No Bill', 'success');
    } catch (err) {
      console.error(err);
      showToast('Could not update', 'error');
    } finally {
      state.billingAppt = null;
    }
  });

  $('#bp-btn-close')?.addEventListener('click', () => {
    closeBillingPrompt();
    state.billingAppt = null;
    showToast('Left as Unpaid', 'info');
  });
}

// ============================================================
// CALLS PANEL
// ============================================================

function startCallsSubscription() {
  if (state.callsUnsubscribe) {
    try { state.callsUnsubscribe(); } catch {}
    state.callsUnsubscribe = null;
  }
  state.pendingCalls = { problem: [], scheduled: [] };
  renderCallsPanel();

  state.callsUnsubscribe = subscribeMergedPending(
    getVisibleClinicIds(),
    (merged) => {
      state.pendingCalls = merged;
      renderCallsPanel();
    },
    (err) => {
      console.error('[day-view] calls subscription failed', err);
    }
  );
}

function renderCallsPanel() {
  const desktopRoot = $('#day-calls-list');
  const mobileRoot = $('#day-mobile-calls');
  const countEl = $('#calls-panel-count');
  const targets = [desktopRoot, mobileRoot].filter(Boolean);
  if (targets.length === 0) return;

  const problem = state.pendingCalls.problem || [];
  const scheduled = state.pendingCalls.scheduled || [];
  const total = problem.length + scheduled.length;

  if (countEl) {
    countEl.textContent = total;
    if (total > 0) countEl.classList.remove('hidden');
    else countEl.classList.add('hidden');
  }

  if (total === 0) {
    if (desktopRoot) {
      desktopRoot.innerHTML = `<div class="p-8 text-center text-ink-faint text-[13px]">No pending calls.</div>`;
    }
    if (mobileRoot) {
      mobileRoot.innerHTML = `<div class="px-3.5 py-2.5 text-center text-ink-faint text-[12px]">No pending calls.</div>`;
    }
    return;
  }

  const html = [];

  if (scheduled.length > 0) {
    html.push(`
      <div class="px-4 py-2 bg-sky-50/90 border-b border-sky-200/70 sticky top-0 z-10">
        <div class="text-[10px] font-bold tracking-widest uppercase text-sky-800 flex items-center gap-1.5">
          <i class="bi bi-telephone-fill text-sky-600"></i> Scheduled Calls · ${scheduled.length}
        </div>
      </div>
    `);
    scheduled.forEach(c => {
      html.push(renderCallRow(c, 'scheduled'));
    });
  }

  if (problem.length > 0) {
    html.push(`
      <div class="px-4 py-2 bg-rose-50/90 border-b border-rose-200/70 sticky top-0 z-10">
        <div class="text-[10px] font-bold tracking-widest uppercase text-rose-800 flex items-center gap-1.5">
          <i class="bi bi-exclamation-triangle-fill text-rose-600"></i> Problem Calls · ${problem.length}
        </div>
      </div>
    `);
    problem.forEach(c => {
      html.push(renderCallRow(c, 'problem'));
    });
  }

  const markup = html.join('');
  for (const root of targets) {
    root.innerHTML = markup;
    root.querySelectorAll('[data-call-id]').forEach(el => {
      el.addEventListener('click', () => {
        const type = el.getAttribute('data-type');
        const id = el.getAttribute('data-call-id');
        const arr = type === 'problem' ? state.pendingCalls.problem : state.pendingCalls.scheduled;
        const call = (arr || []).find(c => c.id === id);
        if (call) openCallActionModal(call);
      });
    });
  }
}

function renderCallRow(c, type) {
  const isProblem = type === 'problem';
  let timeStr = '';
  let dateStr = '';

  if (isProblem) {
    if (c.createdAt && typeof c.createdAt.seconds === 'number') {
      const d = new Date(c.createdAt.seconds * 1000);
      timeStr = `${String(d.getHours()).padStart(2,'0')}:${String(d.getMinutes()).padStart(2,'0')}`;
      dateStr = `${String(d.getDate()).padStart(2,'0')} ${['Jan','Feb','Mar','Apr','May','Jun','Jul','Aug','Sep','Oct','Nov','Dec'][d.getMonth()]}`;
    } else {
      timeStr = '—';
      dateStr = '';
    }
  } else {
    timeStr = fmtSlot(c.slot);
    dateStr = fmtDate(c.date);
  }

  const subtitle = isProblem
    ? (c.reason || 'No reason')
    : 'Scheduled Call';

  const leftBorder = isProblem
    ? 'border-l-[3px] border-l-rose-400 bg-rose-50/20 hover:bg-rose-50/60'
    : 'border-l-[3px] border-l-sky-400 bg-sky-50/20 hover:bg-sky-50/60';
  const badgeCls = isProblem
    ? 'bg-rose-100 text-rose-800 border border-rose-200/70'
    : 'bg-sky-100 text-sky-800 border border-sky-200/70';
  const badgeLabel = isProblem ? 'P' : 'S';
  const clinicPill = state.sharedClinicIds.length > 1 && c.clinicId
    ? clinicBadgeHtml(c.clinicId, { compact: true })
    : '';

  return `
    <div class="flex items-start gap-3 px-3.5 py-2.5 ${leftBorder} cursor-pointer transition-colors border-b border-hairline last:border-b-0" data-call-id="${c.id}" data-type="${type}">
      <div class="w-[50px] shrink-0 pt-0.5">
        <div class="text-[12px] font-bold text-ink tnum">${timeStr}</div>
        <div class="text-[10px] text-ink-faint tnum">${dateStr}</div>
      </div>
      <div class="flex-1 min-w-0">
        <div class="text-[13.5px] font-bold text-ink truncate">${esc(c.patientName)}</div>
        <div class="text-[11px] text-ink-mute truncate">${esc(subtitle)}</div>
      </div>
      <div class="shrink-0 flex items-center gap-1">
        ${clinicPill}
        <span class="px-1.5 py-0.5 rounded text-[9px] font-bold uppercase tracking-wider ${badgeCls}">${badgeLabel}</span>
      </div>
    </div>`;
}

// ============================================================
// CALL ACTION MODAL
// ============================================================

function openCallActionModal(call) {
  state.activeCall = call;
  const isProblem = call._type === 'problem';

  $('#ca-name').textContent = call.patientName || 'Patient';
  $('#ca-reason').textContent = isProblem
    ? (call.reason || 'No reason')
    : `Scheduled for ${fmtDate(call.date)} at ${fmtSlot(call.slot)}`;

  $('#ca-type').textContent = isProblem ? 'Problem Call' : 'Scheduled Call';
  $('#ca-type').className = `px-2 py-0.5 rounded text-white text-[9px] font-bold uppercase ${isProblem ? 'bg-rose-500' : 'bg-blue-600'}`;

  const btnComplete = $('#ca-btn-complete');
  const btnConvert = $('#ca-btn-convert');
  const btnCancel = $('#ca-btn-cancel');

  if (btnComplete) {
    btnComplete.innerHTML = isProblem
      ? `<i class="bi bi-check-circle-fill"></i> Mark Resolved`
      : `<i class="bi bi-check-circle-fill"></i> Mark Complete`;
  }
  if (btnConvert) {
    btnConvert.innerHTML = isProblem
      ? `<i class="bi bi-calendar-plus"></i> Convert to Appointment`
      : `<i class="bi bi-arrow-repeat"></i> Convert to Visit`;
  }
  if (btnCancel) {
    btnCancel.innerHTML = isProblem
      ? `<i class="bi bi-x-circle"></i> Dismiss`
      : `<i class="bi bi-x-circle"></i> Cancel`;
  }

  $('#ca-backdrop').classList.remove('hidden');
  $('#ca-modal').classList.remove('hidden');
  $('#ca-modal').classList.add('flex');
}

function closeCallActionModal() {
  $('#ca-backdrop').classList.add('hidden');
  $('#ca-modal').classList.add('hidden');
  $('#ca-modal').classList.remove('flex');
  state.activeCall = null;
}

function promptForCancelReason() {
  const raw = window.prompt(
    'Reason for cancelling?\n\nType: patient, no_show, clinic, or rescheduled',
    'patient'
  );
  if (!raw) return null;
  const r = raw.trim().toLowerCase();
  const allowed = ['patient', 'no_show', 'clinic', 'rescheduled'];
  return allowed.includes(r) ? r : 'patient';
}

function wireCallActionModal() {
  $('#ca-backdrop')?.addEventListener('click', closeCallActionModal);
  $('#ca-close')?.addEventListener('click', closeCallActionModal);

  $('#ca-btn-complete')?.addEventListener('click', async () => {
    if (!state.activeCall) return;
    const call = state.activeCall;
    const callClinicId = call.clinicId || state.clinicId;
    try {
      if (call._type === 'problem') {
        await resolveCall(call.id, 'completed', 'Marked from Day View', callClinicId);
        showToast('Call resolved', 'success');
      } else {
        await updateStatus(call.id, 'seen', '', callClinicId);
        try { invalidateOccupancy(callClinicId, call.date); } catch {}
        showToast('Call completed', 'success');
      }
      closeCallActionModal();
    } catch (err) {
      console.error('[day-view] call complete failed', err);
      showToast('Could not complete', 'error');
    }
  });

  $('#ca-btn-convert')?.addEventListener('click', async () => {
    if (!state.activeCall) return;
    const call = state.activeCall;
    const callClinicId = call.clinicId || state.clinicId;

    if (call._type === 'scheduled') {
      try {
        await convertScheduledToVisit(call.id, callClinicId);
        showToast('Converted to visit', 'success');
        closeCallActionModal();
      } catch (err) {
        console.error('[day-view] convert scheduled failed', err);
        showToast('Could not convert', 'error');
      }
      return;
    }

    closeCallActionModal();

    const params = new URLSearchParams();
    if (call.patientId) params.set('patientId', call.patientId);
    else {
      if (call.patientName) params.set('patientName', call.patientName);
      if (call.patientPhone) params.set('patientPhone', call.patientPhone);
    }
    params.set('date', todayISO());
    params.set('fromCall', call.id);
    if (callClinicId) params.set('clinicId', callClinicId);

    location.href = `/book?${params.toString()}`;
  });

  $('#ca-btn-cancel')?.addEventListener('click', async () => {
    if (!state.activeCall) return;
    const call = state.activeCall;
    const callClinicId = call.clinicId || state.clinicId;

    if (call._type === 'problem') {
      if (!confirm('Dismiss this problem call?')) return;
      try {
        await resolveCall(call.id, 'completed', 'Dismissed from Day View', callClinicId);
        showToast('Call dismissed', 'success');
        closeCallActionModal();
      } catch (err) {
        console.error('[day-view] dismiss problem call failed', err);
        showToast('Could not dismiss', 'error');
      }
      return;
    }

    const reason = promptForCancelReason();
    if (!reason) return;

    try {
      await updateStatus(call.id, 'cancelled', reason, callClinicId);
      try { invalidateOccupancy(callClinicId, call.date); } catch {}
      showToast('Appointment cancelled', 'success');
      closeCallActionModal();
    } catch (err) {
      console.error('[day-view] cancel scheduled failed', err);
      showToast('Could not cancel', 'error');
    }
  });
}

// ============================================================
// QUICK ADD CALL MODAL
// ============================================================
function wireQuickCallModal() {
  const btn = $('#quick-add-call-btn');
  const backdrop = $('#qc-backdrop');
  const modal = $('#qc-modal');
  const closeBtn = $('#qc-close');
  const saveBtn = $('#qc-save');
  const searchIn = $('#qc-name');
  const resultsEl = $('#qc-results');
  const phoneIn = $('#qc-phone');

  if (!btn || !backdrop || !modal) return;

  const close = () => {
    backdrop.classList.add('hidden');
    modal.classList.add('hidden');
    modal.classList.remove('flex');
    searchIn.value = '';
    phoneIn.value = '';
    $('#qc-reason').value = '';
    resultsEl.innerHTML = '';
    state.qcPatient = null;
  };

  btn.addEventListener('click', () => {
    backdrop.classList.remove('hidden');
    modal.classList.remove('hidden');
    modal.classList.add('flex');
    setTimeout(() => searchIn.focus(), 150);
  });

  closeBtn?.addEventListener('click', close);
  backdrop?.addEventListener('click', close);

  let timer = null;
  searchIn?.addEventListener('input', (e) => {
    clearTimeout(timer);
    const q = e.target.value.trim();
    if (state.qcPatient && q !== state.qcPatient.name) {
      state.qcPatient = null;
    }
    if (q.length < 2) { resultsEl.innerHTML = ''; return; }
    timer = setTimeout(async () => {
      const byName = await searchByName(state.sharedClinicIds, q, 5);
      const showBadge = state.sharedClinicIds.length > 1;
      if (byName.length > 0) {
        resultsEl.innerHTML = byName.map(p => `
          <div data-pid="${p.id}" data-pname="${esc(p.name)}" data-pphone="${esc(p.phone || '')}" class="px-3 py-2 hover:bg-surface-hover cursor-pointer border-b border-hairline last:border-0 text-[13px]">
            <div class="flex items-center justify-between gap-2">
              <div class="font-bold text-ink truncate">${esc(p.name)}</div>
              ${showBadge ? clinicBadgeHtml(p.clinicId, { compact: true }) : ''}
            </div>
            ${p.phone ? `<div class="text-[11px] text-ink-mute">${esc(p.phone)}</div>` : ''}
          </div>`).join('');
      } else {
        resultsEl.innerHTML = '';
      }
    }, 250);
  });

  resultsEl?.addEventListener('click', (e) => {
    const row = e.target.closest('[data-pid]');
    if (!row) return;
    state.qcPatient = {
      id: row.getAttribute('data-pid'),
      name: row.getAttribute('data-pname'),
      phone: row.getAttribute('data-pphone')
    };
    searchIn.value = state.qcPatient.name;
    phoneIn.value = state.qcPatient.phone;
    resultsEl.innerHTML = '';
  });

  saveBtn?.addEventListener('click', async () => {
    const name = searchIn.value.trim();
    const phone = phoneIn.value.trim();
    const reason = $('#qc-reason').value.trim();

    if (!name || !reason) {
      showToast('Name and reason are required', 'error');
      return;
    }

    const targetClinicId = (state.viewClinicFilter && state.viewClinicFilter !== 'all')
      ? state.viewClinicFilter
      : state.clinicId;

    saveBtn.disabled = true;
    saveBtn.textContent = 'Saving...';

    try {
      await createCall({
        clinicId: targetClinicId,
        patientId: state.qcPatient ? state.qcPatient.id : null,
        patientName: name,
        patientPhone: phone,
        reason: reason
      });
      showToast('Call added', 'success');
      close();
    } catch (err) {
      console.error(err);
      showToast('Could not save call', 'error');
    } finally {
      saveBtn.disabled = false;
      saveBtn.textContent = 'Save Call';
    }
  });
}

// ============================================================
// ROW ACTION HANDLERS (desktop grid buttons)
// ============================================================

async function handleRowAction(action, id) {
  const appt = state.appointments.find(a => a.id === id);
  if (!appt) return;

  if (action === 'rebook') {
    const clinicParam = `&clinicId=${encodeURIComponent(appt.clinicId || state.clinicId)}`;
    location.href = `/book?date=${encodeURIComponent(state.dateISO)}&slot=${encodeURIComponent(appt.slot)}${clinicParam}`;
    return;
  }

  if (action === 'cancel') {
    location.href = `/appointment?id=${encodeURIComponent(id)}`;
    return;
  }

  if (action === 'seen' || action === 'reschedule') {
    openRowModal(appt);
    if (action === 'reschedule') {
      $('#ra-panel-actions')?.classList.add('hidden');
      $('#ra-panel-reschedule')?.classList.remove('hidden');
      populateRescheduleSlots();
    } else {
      $('#ra-panel-actions')?.classList.add('hidden');
      $('#ra-panel-followup')?.classList.remove('hidden');
      resetFollowupPanel();
      await loadPendingFollowup(appt);
    }
  }
}

function addSlot(slot, mins, n) {
  const [h, m] = slot.split(':').map(Number);
  const total = h * 60 + m + (mins * n);
  const hh = String(Math.floor(total / 60)).padStart(2, '0');
  const mm = String(total % 60).padStart(2, '0');
  return `${hh}:${mm}`;
}

function groupBySlot(appointments) {
  const g = {};
  for (const a of appointments) {
    if (!a.slot) continue;
    if (!g[a.slot]) g[a.slot] = [];
    g[a.slot].push(a);
  }
  return g;
}

function subscribe() {
  if (state.unsubscribe) state.unsubscribe();
  state.loadingAppointments = true;
  renderGrid();
  state.unsubscribe = subscribeForDay(
    getVisibleClinicIds(),
    state.dateISO,
    (rows) => {
      state.loadingAppointments = false;
      state.appointments = rows;
      renderHeader();
      renderGrid();
      state.invoiceSyncUnsubscribe?.reconcile?.();
    },
    (err) => {
      state.loadingAppointments = false;
      console.error(err);
      renderGrid();
    }
  );
}

function wireNavButtons() {
  const prev = $('#day-prev');
  const next = $('#day-next');
  const today = $('#day-today');

  if (prev) prev.addEventListener('click', () => goDate(addDays(state.dateISO, -1)));
  if (next) next.addEventListener('click', () => goDate(addDays(state.dateISO, 1)));
  if (today) today.addEventListener('click', () => goDate(todayISO()));
}

function wireDatePickers() {
  const dBtn = $('#desktop-date-picker-btn');
  const dInput = $('#desktop-date-picker-input');
  if (dBtn && dInput) {
    dBtn.addEventListener('click', () => {
      dInput.value = state.dateISO;
      try { dInput.showPicker && dInput.showPicker(); } catch {}
    });
    dInput.addEventListener('change', (e) => {
      if (e.target.value) goDate(e.target.value);
    });
  }
}

function goDate(iso) {
  state.dateISO = iso;
  const url = new URL(location.href);
  url.searchParams.set('date', iso);
  history.replaceState(null, '', url);
  renderHeader();
  renderGrid();
  subscribe();
  state.invoiceSyncUnsubscribe?.setDate?.(iso);
}

function onEmptySlotClick(slot, slotClinicId = state.clinicId) {
  const params = new URLSearchParams({
    date: state.dateISO,
    slot
  });
  if (slotClinicId) params.set('clinicId', slotClinicId);
  location.href = `/book?${params.toString()}`;
}

// ============================================================
// ROW ACTION MODAL
// ============================================================

function resetFollowupPanel() {
  const catIn = $('#ra-fu-category');
  const dateIn = $('#ra-fu-date');
  const intIn = $('#ra-fu-interval');
  const noteIn = $('#ra-fu-note');
  const note = $('#ra-followup-note');
  if (catIn) catIn.value = FOLLOWUP_CATEGORIES.STANDARD;
  if (dateIn) dateIn.value = '';
  if (intIn) intIn.value = '';
  if (noteIn) noteIn.value = '';
  if (note) {
    note.classList.add('hidden');
    note.innerHTML = '';
  }
  state.pendingFollowup = null;
}

function resetNoShowBox(appt) {
  const box = $('#ra-noshow-reminder-box');
  const toggle = $('#ra-noshow-reminder-toggle');
  const fields = $('#ra-noshow-reminder-fields');
  const dateInput = $('#ra-noshow-reminder-date');
  const noteInput = $('#ra-noshow-reminder-note');

  if (box) box.classList.add('hidden');
  if (toggle) toggle.checked = true;
  if (fields) fields.classList.remove('hidden');
  if (dateInput) dateInput.value = addDays(appt?.date || state.dateISO, 3);
  if (noteInput) noteInput.value = '';
}

async function loadPendingFollowup(appt) {
  try {
    state.pendingFollowup = await findPendingForPatient(state.sharedClinicIds, appt.patientId);
    const note = $('#ra-followup-note');
    if (state.pendingFollowup && note) {
      note.innerHTML = `Patient has an existing follow-up scheduled for <strong>${fmtDate(state.pendingFollowup.dueDate)}</strong>.`;
      note.classList.remove('hidden');
    } else if (note) {
      note.classList.add('hidden');
    }
  } catch (err) {
    console.error('[day-view] pending followup check failed', err);
  }
}

function openRowModal(appt) {
  state.activeAppt = appt;
  resetNoShowBox(appt);

  const apptClinicId = appt.clinicId || state.clinicId;
  const schedule = getScheduleForClinic(apptClinicId);
  const slotMins = schedule?.slotMinutes || 15;

  const status = appt.status || 'booked';
  const isSeen = status === 'seen';
  const isCancelled = status === 'cancelled';
  const hasInvoice = appt.notes && (appt.notes.includes('Invoice:') || appt.notes.includes('[No Bill]'));

  $('#ra-name').textContent = appt.patientName || 'Patient';
  $('#ra-time').textContent = `${fmtSlot(appt.slot)} - ${fmtSlot(addSlot(appt.slot, slotMins, appt.durationSlots || 1))}`;
  $('#ra-type').textContent = appt.type === 'new' ? 'New' : 'Followup';
  $('#ra-mode').textContent = appt.mode || 'Visit';

  const raClinic = $('#ra-clinic');
  if (raClinic) {
    if (state.sharedClinicIds.length > 1) {
      raClinic.outerHTML = `<span id="ra-clinic">${clinicBadgeHtml(apptClinicId)}</span>`;
    } else {
      raClinic.className = 'hidden';
    }
  }

  const btnComplete = $('#ra-btn-complete');
  const btnReschedule = $('#ra-btn-reschedule');
  const btnCancel = $('#ra-btn-cancel');
  const btnBill = $('#ra-btn-bill');
  const btnNoBill = $('#ra-btn-no-bill');

  const notYet = !isSeen && !isCancelled;
  const unpaid = isSeen && !hasInvoice;

  [btnComplete, btnReschedule, btnCancel].forEach(btn => {
    if (!btn) return;
    if (notYet) {
      btn.disabled = false;
      btn.classList.remove('opacity-40');
    } else {
      btn.disabled = true;
      btn.classList.add('opacity-40');
    }
  });

  const showBilling = notYet || unpaid;
  [btnBill, btnNoBill].forEach(btn => {
    if (!btn) return;
    btn.classList.toggle('hidden', !showBilling);
  });

  $('#ra-panel-actions').classList.remove('hidden');
  $('#ra-panel-followup').classList.add('hidden');
  $('#ra-panel-reschedule').classList.add('hidden');
  $('#ra-panel-cancel').classList.add('hidden');

  const backdrop = $('#ra-backdrop');
  const modal = $('#ra-modal');
  backdrop.classList.remove('hidden');
  modal.classList.remove('hidden');
  modal.classList.add('flex');

  setTimeout(() => {
    if (!btnComplete.disabled) btnComplete.focus();
    else if (btnBill && !btnBill.classList.contains('hidden')) btnBill.focus();
    else btnCancel.focus();
  }, 150);
}

function closeRowModal() {
  const backdrop = $('#ra-backdrop');
  const modal = $('#ra-modal');
  backdrop.classList.add('hidden');
  modal.classList.add('hidden');
  modal.classList.remove('flex');
  state.activeAppt = null;
  state.pendingFollowup = null;
}

async function cancelAppointmentWithReason(appt, reason, { addReminder = false, reminderDate = '', reminderNote = '' } = {}) {
  const apptClinicId = appt.clinicId || state.clinicId;
  await updateStatus(appt.id, 'cancelled', reason, apptClinicId);
  invalidateOccupancy(apptClinicId, appt.date);

  if (reason === 'no_show' && addReminder && reminderDate) {
    const cleanNote = (reminderNote || '').trim() || `Missed visit on ${fmtDate(appt.date)} — call to follow up`;
    await replacePendingWithVisit(appt, null, reminderDate, {
      category: FOLLOWUP_CATEGORIES.NO_SHOW_CALL,
      note: cleanNote,
      sharedClinicIds: state.sharedClinicIds
    });
  }

  showToast(reason === 'no_medicine' ? 'Marked as Enquiry / No Medicine' : 'Appointment cancelled', 'success');
  closeRowModal();
}

function wireRowModal() {
  $('#ra-backdrop')?.addEventListener('click', closeRowModal);
  $('#ra-close')?.addEventListener('click', closeRowModal);

  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && state.activeAppt) closeRowModal();
  });

  $('#ra-name')?.addEventListener('click', () => {
    if (state.activeAppt) {
      const pid = state.activeAppt.patientId;
      closeRowModal();
      location.href = `/patient?id=${encodeURIComponent(pid)}`;
    }
  });

  ['#ra-res-date', '#ra-fu-date', '#ra-noshow-reminder-date'].forEach(sel => {
    const el = $(sel);
    if (!el) return;
    el.addEventListener('click', () => {
      try { el.showPicker && el.showPicker(); } catch {}
    });
  });

  $('#ra-btn-complete')?.addEventListener('click', async () => {
    const appt = state.activeAppt;
    if (!appt) return;

    $('#ra-panel-actions').classList.add('hidden');
    $('#ra-panel-followup').classList.remove('hidden');
    resetFollowupPanel();
    await loadPendingFollowup(appt);
  });

  $('#ra-btn-bill')?.addEventListener('click', () => {
    const appt = state.activeAppt;
    if (!appt) return;
    closeRowModal();
    openBillingDrawer(appt.patientId, appt.id, 'invoice', appt.clinicId || state.clinicId);
  });

  $('#ra-btn-no-bill')?.addEventListener('click', async () => {
    const appt = state.activeAppt;
    if (!appt) return;

    if (!confirm("Mark this appointment as 'No Bill Needed'?")) return;

    try {
      const existingNotes = appt.notes || '';
      const cleanNotes = existingNotes.replace(/Invoice:\s*\S+/g, '').replace(/\[No Bill\]/g, '').trim();
      const newNotes = (cleanNotes + ' [No Bill]').trim();

      await updateDoc(doc(db, 'appointments', appt.id), {
        status: 'seen',
        notes: newNotes
      });
      invalidateOccupancy(appt.clinicId || state.clinicId, appt.date);
      try { await writeAudit('appointment_no_bill', appt.id, appt.clinicId || state.clinicId); } catch {}

      showToast('Marked as No Bill', 'success');
      closeRowModal();
    } catch (err) {
      console.error(err);
      showToast('Could not update', 'error');
    }
  });

  $('#ra-btn-reschedule')?.addEventListener('click', () => {
    $('#ra-panel-actions').classList.add('hidden');
    $('#ra-panel-reschedule').classList.remove('hidden');
    populateRescheduleSlots();
  });

  $('#ra-btn-cancel')?.addEventListener('click', () => {
    resetNoShowBox(state.activeAppt);
    $('#ra-panel-actions').classList.add('hidden');
    $('#ra-panel-cancel').classList.remove('hidden');
  });

  $('#ra-noshow-reminder-toggle')?.addEventListener('change', (e) => {
    const fields = $('#ra-noshow-reminder-fields');
    if (fields) fields.classList.toggle('hidden', !e.target.checked);
  });

  $('#ra-noshow-cancel-confirm')?.addEventListener('click', async () => {
    const appt = state.activeAppt;
    if (!appt) return;

    const addReminder = Boolean($('#ra-noshow-reminder-toggle')?.checked);
    const reminderDate = $('#ra-noshow-reminder-date')?.value || '';
    const reminderNote = $('#ra-noshow-reminder-note')?.value || '';

    if (addReminder && !reminderDate) {
      showToast('Pick a call reminder date', 'error');
      return;
    }

    try {
      await cancelAppointmentWithReason(appt, 'no_show', {
        addReminder,
        reminderDate,
        reminderNote
      });
    } catch (err) {
      console.error('[day-view] no-show cancel failed', err);
      showToast('Could not cancel', 'error');
    }
  });

  // Contact buttons
  $('#ra-btn-call')?.addEventListener('click', () => {
    const appt = state.activeAppt;
    if (!appt || !appt.patientPhone) {
      showToast('No phone on file', 'error');
      return;
    }
    if (/Mobi|Android|iPhone/i.test(navigator.userAgent)) {
      location.href = 'tel:' + appt.patientPhone;
    } else {
      navigator.clipboard.writeText(appt.patientPhone).then(() => showToast('Copied: ' + appt.patientPhone)).catch(() => showToast(appt.patientPhone));
    }
  });

  $('#ra-btn-whatsapp')?.addEventListener('click', () => {
    const appt = state.activeAppt;
    if (!appt) return;
    openWhatsApp({
      name: appt.patientName,
      phone: appt.patientPhone,
      dateISO: appt.date,
      slot: appt.slot
    });
  });

  $('#ra-res-date')?.addEventListener('change', () => {
    populateRescheduleSlots();
  });

  $('#ra-followup-save')?.addEventListener('click', async () => {
    const appt = state.activeAppt;
    if (!appt) return;
    const apptClinicId = appt.clinicId || state.clinicId;

    const pickedDate = $('#ra-fu-date').value;
    const pickedInterval = $('#ra-fu-interval').value;
    const category = $('#ra-fu-category')?.value || FOLLOWUP_CATEGORIES.STANDARD;
    const detailNote = ($('#ra-fu-note')?.value || '').trim();

    let dueDate = null;
    let days = null;

    if (pickedDate) {
      dueDate = pickedDate;
    } else if (pickedInterval) {
      days = Number(pickedInterval);
      dueDate = intervalToDate(appt.date, days);
    }

    if (!dueDate) {
      const msg = state.pendingFollowup
        ? `No new date picked. The existing follow-up (${fmtDate(state.pendingFollowup.dueDate)}) will remain as is. Continue?`
        : `No follow-up date selected. Are you sure you want to mark this patient as complete without a follow-up?`;

      const proceed = confirm(msg);
      if (!proceed) return;
    }

    const fuSaveBtn = $('#ra-followup-save');
    morphButton(fuSaveBtn, 'saving', 'Saving...');
    try {
      await updateStatus(appt.id, 'seen', '', apptClinicId);
      invalidateOccupancy(apptClinicId, appt.date);

      if (dueDate) {
        if (state.pendingFollowup) {
          await supersede(
            state.pendingFollowup.id,
            `Visited early on ${appt.date}`,
            dueDate,
            state.pendingFollowup.clinicId || apptClinicId
          );
        }
        await createFromVisit(appt, days || null, dueDate, {
          category,
          note: detailNote
        });
      }

      const hasInvoice = appt.notes && (appt.notes.includes('Invoice:') || appt.notes.includes('[No Bill]'));

      morphButton(fuSaveBtn, 'saved', 'Saved');
      await waitMs(750);
      morphButton(fuSaveBtn, 'idle');
      if (fuSaveBtn) fuSaveBtn.disabled = false;

      closeRowModal();

      if (!hasInvoice) {
        openBillingPrompt(appt);
      } else {
        showToast('Marked as complete', 'success');
      }
    } catch (err) {
      console.error('[day-view] complete failed', err);
      showToast('Could not complete', 'error');
      morphButton(fuSaveBtn, 'idle');
      if (fuSaveBtn) fuSaveBtn.disabled = false;
    }
  });

  $('#ra-followup-back')?.addEventListener('click', () => {
    $('#ra-panel-followup').classList.add('hidden');
    $('#ra-panel-actions').classList.remove('hidden');
  });

  $('#ra-res-back')?.addEventListener('click', () => {
    $('#ra-panel-reschedule').classList.add('hidden');
    $('#ra-panel-actions').classList.remove('hidden');
  });

  $('#ra-res-save')?.addEventListener('click', async () => {
    const appt = state.activeAppt;
    if (!appt) return;
    const apptClinicId = appt.clinicId || state.clinicId;

    const newDate = $('#ra-res-date').value;
    const newSlot = $('#ra-res-slot').value;
    if (!newDate || !newSlot) { showToast('Pick date and slot', 'error'); return; }

    const resSaveBtn = $('#ra-res-save');
    morphButton(resSaveBtn, 'saving', 'Saving...');
    try {
      const occ = await checkSlotOccupancy({
        clinicId: apptClinicId,
        clinicIds: state.sharedClinicIds,
        dateISO: newDate,
        slot: newSlot,
        excludeApptId: appt.id,
        durationSlots: appt.durationSlots || 1,
        bypassCache: true
      });

      if (occ.count > 0) {
        const conflictClinic = state.sharedClinicIds.length > 1 && occ.conflict?.clinicId
          ? ` (${clinicCode(occ.conflict.clinicId)})`
          : '';
        const who = (occ.conflict?.patientName || 'another patient') + conflictClinic;
        const proceed = confirm(
          `This slot already has ${occ.count} booking${occ.count > 1 ? 's' : ''} (${who}). Move anyway?`
        );
        if (!proceed) {
          morphButton(resSaveBtn, 'idle');
          if (resSaveBtn) resSaveBtn.disabled = false;
          return;
        }
      }

      await rescheduleAppt(appt.id, newDate, newSlot, apptClinicId);

      try { invalidateOccupancy(apptClinicId, appt.date); } catch {}
      try { invalidateOccupancy(apptClinicId, newDate); } catch {}

      morphButton(resSaveBtn, 'saved', 'Moved');
      showToast('Appointment moved', 'success');
      await waitMs(750);
      morphButton(resSaveBtn, 'idle');
      if (resSaveBtn) resSaveBtn.disabled = false;
      closeRowModal();
    } catch (err) {
      console.error('[day-view] reschedule failed', err?.code || '', err?.message || err);
      showToast('Could not move', 'error');
      morphButton(resSaveBtn, 'idle');
      if (resSaveBtn) resSaveBtn.disabled = false;
    }
  });

  document.querySelectorAll('#ra-panel-cancel [data-reason]').forEach(el => {
    el.addEventListener('click', async () => {
      const reason = el.getAttribute('data-reason');
      const appt = state.activeAppt;
      if (!appt) return;

      if (reason === 'no_show') {
        const box = $('#ra-noshow-reminder-box');
        const dateInput = $('#ra-noshow-reminder-date');
        if (dateInput && !dateInput.value) {
          dateInput.value = addDays(appt.date || state.dateISO, 3);
        }
        box?.classList.remove('hidden');
        return;
      }

      try {
        await cancelAppointmentWithReason(appt, reason);
      } catch (err) {
        showToast('Could not cancel', 'error');
      }
    });
  });

  $('#ra-cancel-back')?.addEventListener('click', () => {
    resetNoShowBox(state.activeAppt);
    $('#ra-panel-cancel').classList.add('hidden');
    $('#ra-panel-actions').classList.remove('hidden');
  });
}

async function populateRescheduleSlots() {
  const appt = state.activeAppt;
  if (!appt) return;

  const apptClinicId = appt.clinicId || state.clinicId;
  const schedule = getScheduleForClinic(apptClinicId);

  if (!schedule) {
    showToast('Could not load schedule', 'error');
    return;
  }

  const dateInput = $('#ra-res-date');
  const slotSelect = $('#ra-res-slot');
  if (!dateInput || !slotSelect) return;

  if (!dateInput.value) dateInput.value = appt.date;

  const pickedDate = dateInput.value || appt.date;
  const slots = generateSlots(schedule);

  slotSelect.innerHTML = `<option value="">Loading slots…</option>`;

  const occupancies = await Promise.all(
    slots.map(slot =>
      checkSlotOccupancy({
        clinicId: apptClinicId,
        clinicIds: state.sharedClinicIds,
        dateISO: pickedDate,
        slot,
        excludeApptId: appt.id,
        durationSlots: appt.durationSlots || 1
      }).catch(() => ({ count: 0, conflict: null }))
    )
  );

  slotSelect.innerHTML = slots.map((s, i) => {
    const occ = occupancies[i];
    const isOriginal = s === appt.slot && pickedDate === appt.date;
    const conflictClinic = state.sharedClinicIds.length > 1 && occ.conflict?.clinicId
      ? ` · ${clinicCode(occ.conflict.clinicId)}`
      : '';
    const label = occ.count > 0
      ? `${fmtSlot(s)} — Booked (${occ.conflict?.patientName || 'another'}${conflictClinic})`
      : `${fmtSlot(s)} — Free`;
    return `<option value="${esc(s)}" ${isOriginal ? 'selected' : ''}>${esc(label)}</option>`;
  }).join('');
}
