// ============================================================
// Booking flow
// ============================================================

import { me } from './lib/auth-guards.js';
import {
  getActiveClinicId,
  getClinic,
  getSharedPatientClinicIds,
  clinicName,
  clinicCode,
  clinicBadgeHtml
} from './lib/clinic-context.js';
import { searchByName, searchByPhone, create as createPatient, get as getPatient } from './patients.js';
import { create as createAppointment, subscribeForDay, listForPatient } from './appointments.js';
import { markBooked } from './followups.js';
import { resolve as resolveCall } from './calls.js';
import { slotsForType, fitsInGrid, checkSlotOccupancy, invalidateOccupancy } from './booking-policy.js';
import { generateSlots, isDayOpen } from './slot-grid.js';
import { todayISO, fmtDate, fmtSlot, addDays, isoToDate } from './date-utils.js';
import { createReferralController, toTitleCase, normalizeAgeForSave } from './lib/patient-details.js';
import { doc, getDoc } from 'https://www.gstatic.com/firebasejs/10.12.2/firebase-firestore.js';
import { db } from './lib/firebase-init.js';
import { showToast } from './lib/toast.js';
import { esc } from './lib/format.js';
import {
  syncSlidingPill,
  isValidTenDigitPhone,
  setFieldValidTick,
  morphButton,
  waitMs,
  renderSearchDropdownSkeleton
} from './lib/ui-fx.js';

const $ = (sel) => document.querySelector(sel);

const state = {
  clinicId: null,
  sharedClinicIds: [],
  clinic: null,
  schedule: null,
  dateISO: todayISO(),
  slot: null,
  slots: [],
  dayAppointments: [],
  existingBySlot: {},
  slotsUnsubscribe: null,
  patient: null,
  followupId: null,
  fromCallId: null,
  prefillName: '',
  prefillPhone: '',
  type: 'followup',
  mode: 'visit',
  saving: false,
  creatingPatient: false,
  weekStart: todayISO(),
  slotConflict: null,
  sameFamilyConfirmed: false
};

const npReferralCtrl = createReferralController('np', {
  getClinicId: () => state.clinicId
});

export async function startBookingFlow() {
  const m = me();
  if (!m) return;

  const activeId = getActiveClinicId();
  if (!activeId) return;

  state.sharedClinicIds = getSharedPatientClinicIds(activeId);
  state.clinicId = activeId;

  await readQueryParams();

  state.clinic = await getClinic(state.clinicId);
  state.schedule = await loadSchedule(state.clinicId);

  renderClinicSelector();
  wireEvents();
  renderDateStrip();

  $('#book-slots').innerHTML = `<div class="p-4 text-center text-[13px] text-ink-mute">Loading slots...</div>`;

  subscribeExisting();

  window.addEventListener('beforeunload', () => {
    if (state.slotsUnsubscribe) {
      try { state.slotsUnsubscribe(); } catch {}
    }
  });
}

async function loadSchedule(clinicId) {
  try {
    const snap = await getDoc(doc(db, 'clinicSchedule', clinicId));
    if (!snap.exists()) return null;
    return snap.data();
  } catch { return null; }
}

async function readQueryParams() {
  const p = new URLSearchParams(location.search);
  const d = p.get('date');
  const s = p.get('slot');
  const pid = p.get('patientId');
  const fuid = p.get('followupId');
  const callId = p.get('fromCall');
  const pName = p.get('patientName') || '';
  const pPhone = p.get('patientPhone') || '';
  const cid = p.get('clinicId') || p.get('clinic');
  if (cid && state.sharedClinicIds.includes(cid)) {
    state.clinicId = cid;
  }
  if (d) {
    state.dateISO = d;
    state.weekStart = d;
  }
  if (s) state.slot = s;
  if (fuid) state.followupId = fuid;
  if (callId) state.fromCallId = callId;
  state.prefillName = pName;
  state.prefillPhone = pPhone;
  if (pid) {
    try {
      const patient = await getPatient(pid);
      if (patient) await selectPatient(patient);
    } catch (err) {}
  } else if (pName || pPhone) {
    const q = (pName || pPhone).trim();
    const searchInput = $('#patient-search');
    if (searchInput) searchInput.value = q;
    if (q.length >= 2) await runSearch(q);
  }
}

function renderClinicSelector() {
  const wrap = $('#book-clinic-wrap');
  const optionsEl = $('#book-clinic-options');
  const summaryRow = $('#summary-clinic-row');
  const slotsClinic = $('#book-slots-clinic');
  const mobileClinic = $('#mobile-summary-clinic');

  const isMulti = state.sharedClinicIds.length > 1;

  if (wrap && optionsEl) {
    if (!isMulti) {
      wrap.classList.add('hidden');
    } else {
      wrap.classList.remove('hidden');
      const colsCls = state.sharedClinicIds.length === 2
        ? 'grid-cols-2'
        : state.sharedClinicIds.length === 3
          ? 'grid-cols-3'
          : 'grid-cols-2';
      optionsEl.className = `relative grid ${colsCls} gap-1 bg-canvas border border-hairline p-1 rounded-xl`;
      optionsEl.innerHTML = state.sharedClinicIds.map((cid) => {
        const active = cid === state.clinicId;
        const cls = active
          ? 'relative z-10 h-8.5 px-2.5 rounded-lg text-[12px] font-bold text-white transition-colors cursor-pointer flex items-center justify-center gap-1.5'
          : 'relative z-10 h-8.5 px-2.5 rounded-lg text-[12px] font-semibold text-ink-mute hover:text-ink transition-colors cursor-pointer flex items-center justify-center gap-1.5';
        return `<button type="button" data-book-clinic="${esc(cid)}" ${active ? 'data-active-pill="1"' : ''} class="${cls}"><span>${esc(clinicCode(cid))}</span><span class="opacity-80 font-medium hidden sm:inline">· ${esc(clinicName(cid))}</span></button>`;
      }).join('');
      const activeClinicBtn = optionsEl.querySelector('[data-active-pill="1"]');
      if (activeClinicBtn) syncSlidingPill(optionsEl, activeClinicBtn, 'bg-blue-700 rounded-lg shadow-2xs');
    }
  }

  if (summaryRow) {
    summaryRow.classList.toggle('hidden', !isMulti);
  }
  if (slotsClinic) {
    if (isMulti) {
      const code = clinicCode(state.clinicId);
      const cls = code === 'DWR'
        ? 'bg-teal-50 text-teal-800 border-teal-200'
        : 'bg-indigo-50 text-indigo-800 border-indigo-200';
      slotsClinic.className = `text-[10.5px] font-bold uppercase tracking-wider px-2 py-0.5 rounded-full border ${cls}`;
      slotsClinic.textContent = `${code} · ${clinicName(state.clinicId)}`;
      slotsClinic.classList.remove('hidden');
    } else {
      slotsClinic.classList.add('hidden');
    }
  }
  if (mobileClinic) {
    if (isMulti) {
      mobileClinic.innerHTML = clinicBadgeHtml(state.clinicId, { compact: true });
      mobileClinic.classList.remove('hidden');
    } else {
      mobileClinic.classList.add('hidden');
    }
  }
}

async function switchBookingClinic(nextClinicId) {
  if (!nextClinicId || nextClinicId === state.clinicId) return;
  if (!state.sharedClinicIds.includes(nextClinicId)) return;

  const prevSlot = state.slot;
  state.clinicId = nextClinicId;
  state.slotConflict = null;
  state.sameFamilyConfirmed = false;

  renderClinicSelector();
  renderSummary();

  $('#book-slots').innerHTML = `<div class="p-4 text-center text-[13px] text-ink-mute">Loading slots...</div>`;

  const [clinicMeta, schedule] = await Promise.all([
    getClinic(state.clinicId),
    loadSchedule(state.clinicId)
  ]);
  state.clinic = clinicMeta;
  state.schedule = schedule;

  const nextSlots = state.schedule && isDayOpen(state.schedule, state.dateISO)
    ? generateSlots(state.schedule)
    : [];
  state.slot = prevSlot && nextSlots.includes(prevSlot) ? prevSlot : null;

  rebuildExistingBySlot();
  if (state.slot) {
    await evaluateSlotConflict(state.slot, { bypassCache: true });
  }
  renderSlotGrid();
  renderSameFamilyGuard();
  renderSummary();
}

async function selectPatient(patient) {
  state.patient = {
    id: patient.id,
    name: toTitleCase(patient.name),
    phone: patient.phone || '',
    clinicId: patient.clinicId || ''
  };

  const searchWrap = $('#patient-search-wrap');
  const selectedWrap = $('#patient-selected-wrap');
  if (searchWrap) searchWrap.classList.add('hidden');
  if (selectedWrap) selectedWrap.classList.remove('hidden');

  const pName = $('#summary-patient');
  const pPhone = $('#summary-phone');
  if (pName) pName.textContent = state.patient.name;
  if (pPhone) pPhone.textContent = state.patient.phone || 'No phone';

  const results = $('#patient-results');
  if (results) results.innerHTML = '';

  try {
    const history = await listForPatient(state.sharedClinicIds, patient.id);
    const activeHistory = (history || []).filter((a) => a.status !== 'cancelled');

    if (activeHistory.length > 0) {
      state.type = 'followup';
      state.mode = activeHistory[0].mode || 'visit';

      const last = activeHistory[0];
      const lastDate = fmtDate(last.date);
      const lastType = last.type === 'new' ? 'New' : 'Follow-up';
      const originSuffix = state.sharedClinicIds.length > 1 && last.clinicId
        ? ` · ${clinicCode(last.clinicId)}`
        : '';
      const ctxEl = $('#patient-last-visit');
      if (ctxEl) {
        ctxEl.textContent = `Last visited: ${lastDate} · ${lastType}${originSuffix}`;
        ctxEl.classList.remove('hidden');
      }
    } else {
      state.type = 'new';
      state.mode = 'visit';
      const ctxEl = $('#patient-last-visit');
      if (ctxEl) ctxEl.classList.add('hidden');
    }
  } catch {
    state.type = 'new';
    state.mode = 'visit';
  }

  if (state.slot) {
    await evaluateSlotConflict(state.slot);
  }

  updateToggles();
  renderSameFamilyGuard();
  renderSummary();
}

async function evaluateSlotConflict(slot, { bypassCache = false } = {}) {
  state.sameFamilyConfirmed = false;
  const cb = $('#same-family-checkbox');
  if (cb) cb.checked = false;

  if (!slot) {
    state.slotConflict = null;
    return null;
  }

  const duration = slotsForType(state.type, state.schedule && state.schedule.newPatientSlots);
  let occ = { count: 0, conflict: null, samePatientConflict: null, sameDayPatientConflict: null };
  try {
    occ = await checkSlotOccupancy({
      clinicId: state.clinicId,
      clinicIds: state.sharedClinicIds,
      dateISO: state.dateISO,
      slot,
      patientId: state.patient ? state.patient.id : null,
      durationSlots: duration,
      bypassCache
    });
  } catch {}

  state.slotConflict = occ.sameDayPatientConflict || occ.samePatientConflict || (occ.count > 0 ? occ.conflict : null);
  return occ;
}

function isMultiSlotBlockConflict(conflict) {
  return Boolean(conflict && (conflict.isDurationConflict || (Number(conflict.durationSlots) || 1) > 1));
}

function formatConflictName(conflict) {
  const name = conflict?.patientName || 'another patient';
  if (state.sharedClinicIds.length > 1 && conflict?.clinicId) {
    return `${name} (${clinicCode(conflict.clinicId)})`;
  }
  return name;
}

function renderSameFamilyGuard() {
  const wrap = $('#same-family-wrap');
  const textEl = $('#same-family-text');
  const cb = $('#same-family-checkbox');
  const warnBadge = $('#book-warn');

  const conflict = state.slotConflict;
  const isBlock = isMultiSlotBlockConflict(conflict);

  if (warnBadge) {
    warnBadge.hidden = !conflict;
    if (conflict) {
      const who = formatConflictName(conflict);
      warnBadge.textContent = isBlock
        ? `Inside ${conflict.slotRangeLabel || 'multi-slot'} (${who})`
        : `Slot has existing booking (${who})`;
    }
  }

  if (!wrap) return;

  if (!isBlock) {
    wrap.classList.add('hidden');
    state.sameFamilyConfirmed = false;
    if (cb) cb.checked = false;
    return;
  }

  wrap.classList.remove('hidden');
  if (textEl) {
    textEl.textContent = `This slot overlaps ${conflict.slotRangeLabel || 'a multi-slot booking'} for ${formatConflictName(conflict)}. Confirm only if this is a same-family booking.`;
  }
  if (cb) cb.checked = state.sameFamilyConfirmed;
}

function renderDateStrip() {
  const strip = $('#booking-date-strip');
  if (!strip) return;

  const start = addDays(state.weekStart, -3);
  const days = [];
  for (let i = 0; i < 7; i++) days.push(addDays(start, i));

  strip.innerHTML = days.map((iso) => {
    const isSelected = iso === state.dateISO;
    const isTodayDate = iso === todayISO();
    const d = isoToDate(iso);
    const dayName = ['SUN', 'MON', 'TUE', 'WED', 'THU', 'FRI', 'SAT'][d.getDay()];
    const dayNum = d.getDate();
    const monthShort = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'][d.getMonth()];

    const cls = isSelected
      ? 'bg-blue-700 text-white border border-blue-700 shadow-sm'
      : isTodayDate
        ? 'bg-surface text-accent border border-blue-400/90 ring-1 ring-blue-100 font-semibold'
        : 'bg-surface text-ink border border-hairline hover:bg-accent-soft hover:border-blue-300';

    return `
      <button type="button" data-day="${iso}"
        class="flex-1 flex flex-col items-center justify-center min-w-[60px] md:min-w-[66px] h-[48px] md:h-[52px] rounded-xl px-2 transition-all cursor-pointer ${cls}">
        <span class="text-[8.5px] font-bold tracking-wider uppercase opacity-80">${dayName}</span>
        <span class="text-[13.5px] md:text-[14px] font-bold tnum leading-tight mt-0.5">${dayNum} <span class="text-[10px] font-semibold opacity-75">${monthShort}</span></span>
      </button>`;
  }).join('');

  strip.querySelectorAll('[data-day]').forEach((el) => {
    el.addEventListener('click', async () => {
      state.dateISO = el.getAttribute('data-day');
      state.slot = null;
      state.slotConflict = null;
      state.sameFamilyConfirmed = false;
      renderDateStrip();

      $('#book-slots').innerHTML = `<div class="p-4 text-center text-[13px] text-ink-mute">Loading slots...</div>`;
      subscribeExisting();
      renderSameFamilyGuard();
      renderSummary();
    });
  });

  const selectedEl = strip.querySelector('.bg-blue-700');
  if (selectedEl) {
    selectedEl.scrollIntoView({ behavior: 'smooth', block: 'nearest', inline: 'center' });
  }
}

function renderSlotGrid() {
  const root = $('#book-slots');
  if (!root) return;

  if (!state.schedule) {
    root.innerHTML = `<div class="p-4 text-center text-[13px] text-ink-mute">No schedule set up for ${esc(clinicName(state.clinicId))}.</div>`;
    return;
  }
  if (!isDayOpen(state.schedule, state.dateISO)) {
    root.innerHTML = `<div class="p-4 text-center text-[13px] text-ink-mute">${esc(clinicName(state.clinicId))} is closed on this day.</div>`;
    return;
  }

  state.slots = generateSlots(state.schedule);
  if (state.slots.length === 0) {
    root.innerHTML = `<div class="p-4 text-center text-[13px] text-ink-mute">No slots available.</div>`;
    return;
  }

  const html = state.slots.map((s) => {
    const selected = s === state.slot;
    const count = state.existingBySlot[s] || 0;

    const base = 'h-10 rounded-xl text-[12.5px] tnum border transition-all font-bold flex items-center justify-center px-3 cursor-pointer';
    const cls = selected
      ? 'bg-blue-700 text-white border-blue-700 shadow-2xs'
      : count > 0
        ? 'bg-rose-50 text-rose-900 border-rose-200 hover:border-rose-400'
        : 'bg-blue-50/75 text-blue-950 border-blue-200 hover:bg-blue-100 hover:border-blue-500';

    const badge = count > 0
      ? `<span class="ml-1.5 px-1.5 py-0.5 rounded-full text-[9.5px] bg-rose-100 text-rose-700 border border-rose-200 font-bold">${count}</span>`
      : '';

    return `<button type="button" data-slot="${s}" class="${base} ${cls}">${fmtSlot(s)}${badge}</button>`;
  }).join('');

  root.innerHTML = `<div class="grid grid-cols-3 sm:grid-cols-4 lg:grid-cols-6 gap-2">${html}</div>`;

  root.querySelectorAll('[data-slot]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const slot = btn.getAttribute('data-slot');
      const occ = await evaluateSlotConflict(slot, { bypassCache: true }) || {
        count: 0,
        conflict: null,
        samePatientConflict: null,
        sameDayPatientConflict: null
      };

      const dup = occ.sameDayPatientConflict || occ.samePatientConflict;
      if (dup) {
        const whereLabel = state.sharedClinicIds.length > 1 && dup.clinicId
          ? ` (${clinicCode(dup.clinicId)})`
          : '';
        showToast(
          `${state.patient?.name || 'This patient'} already has an active booking today at ${dup.slotRangeLabel || fmtSlot(dup.startSlot)}${whereLabel}.`,
          'error'
        );
        renderSameFamilyGuard();
        return;
      }

      if (occ.count > 0 && !isMultiSlotBlockConflict(occ.conflict)) {
        const who = formatConflictName(occ.conflict);
        const proceed = confirm(
          `This time conflicts with ${who}. Are you booking a family member or overbooking? Click OK to force.`
        );
        if (!proceed) {
          state.slotConflict = null;
          renderSameFamilyGuard();
          return;
        }
      }

      state.slot = slot;
      renderSlotGrid();
      renderSameFamilyGuard();
      renderSummary();
    });
  });
}

function renderSummary() {
  const cDesktop = $('#summary-clinic');
  const pDesktop = $('#summary-patient');
  const dDesktop = $('#summary-date');
  const sDesktop = $('#summary-slot');
  const pMobile = $('#mobile-summary-patient');
  const sMobile = $('#mobile-summary-slot');

  if (cDesktop) cDesktop.textContent = `${clinicCode(state.clinicId)} · ${clinicName(state.clinicId)}`;
  if (pDesktop) pDesktop.textContent = state.patient ? state.patient.name : '—';
  if (dDesktop) dDesktop.textContent = fmtDate(state.dateISO);
  if (sDesktop) sDesktop.textContent = state.slot ? fmtSlot(state.slot) : '—';

  if (pMobile) pMobile.textContent = state.patient ? state.patient.name : '—';
  if (sMobile) sMobile.textContent = state.slot ? fmtSlot(state.slot) : '—';

  const saveDesktop = $('#book-save-desktop');
  const saveMobile = $('#book-save');

  const needsSameFamily = isMultiSlotBlockConflict(state.slotConflict);
  const familyGateOk = !needsSameFamily || state.sameFamilyConfirmed;
  const ready = Boolean(state.patient && state.slot && familyGateOk && !state.saving);

  [saveDesktop, saveMobile].forEach((btn) => {
    if (!btn) return;
    if (btn.dataset.morphedSaved) return;
    btn.disabled = !ready;
  });
}

function rebuildExistingBySlot() {
  const g = {};
  const slots = generateSlots(state.schedule);

  for (const r of state.dayAppointments || []) {
    if (r.status === 'cancelled') continue;

    const duration = r.durationSlots || 1;
    const startIndex = slots.indexOf(r.slot);

    if (startIndex !== -1) {
      for (let i = 0; i < duration; i++) {
        if (slots[startIndex + i]) {
          g[slots[startIndex + i]] = (g[slots[startIndex + i]] || 0) + 1;
        }
      }
    }
  }
  state.existingBySlot = g;
}

function subscribeExisting() {
  if (state.slotsUnsubscribe) {
    try { state.slotsUnsubscribe(); } catch {}
    state.slotsUnsubscribe = null;
  }

  state.slotsUnsubscribe = subscribeForDay(
    state.sharedClinicIds,
    state.dateISO,
    async (rows) => {
      state.dayAppointments = rows || [];
      invalidateOccupancy(state.sharedClinicIds, state.dateISO);
      rebuildExistingBySlot();
      if (state.slot) {
        await evaluateSlotConflict(state.slot);
      }
      renderSlotGrid();
      renderSameFamilyGuard();
      renderSummary();
      updateToggles();
    },
    (err) => {
      console.error('[booking-flow] slots subscription failed:', err);
      state.dayAppointments = [];
      state.existingBySlot = {};
      renderSlotGrid();
    }
  );
}

function wireEvents() {
  const searchInput = $('#patient-search');
  const results = $('#patient-results');
  const createBtn = $('#patient-create');
  const cancelBtn = $('#book-cancel');
  const clearBtn = $('#patient-clear');
  const familyCb = $('#same-family-checkbox');

  $('#book-clinic-options')?.addEventListener('click', (e) => {
    const btn = e.target.closest('[data-book-clinic]');
    if (!btn) return;
    switchBookingClinic(btn.getAttribute('data-book-clinic'));
  });

  if (familyCb) {
    familyCb.addEventListener('change', (e) => {
      state.sameFamilyConfirmed = Boolean(e.target.checked);
      renderSummary();
    });
  }

  const prev = $('#day-prev');
  const next = $('#day-next');
  if (prev) prev.addEventListener('click', () => { state.weekStart = addDays(state.weekStart, -7); renderDateStrip(); });
  if (next) next.addEventListener('click', () => { state.weekStart = addDays(state.weekStart, 7); renderDateStrip(); });

  const pickerInput = $('#booking-date-picker-input');
  if (pickerInput) {
    pickerInput.addEventListener('change', async (e) => {
      if (e.target.value) {
        state.dateISO = e.target.value;
        state.weekStart = state.dateISO;
        state.slot = null;
        state.slotConflict = null;
        state.sameFamilyConfirmed = false;
        renderDateStrip();
        $('#book-slots').innerHTML = `<div class="p-4 text-center text-[13px] text-ink-mute">Loading slots...</div>`;
        subscribeExisting();
        renderSameFamilyGuard();
        renderSummary();
      }
    });
  }

  if (clearBtn) {
    clearBtn.addEventListener('click', () => {
      state.patient = null;
      state.followupId = null;
      const searchWrap = $('#patient-search-wrap');
      const selectedWrap = $('#patient-selected-wrap');
      if (searchWrap) searchWrap.classList.remove('hidden');
      if (selectedWrap) selectedWrap.classList.add('hidden');
      if (searchInput) { searchInput.value = ''; searchInput.focus(); }
      renderSummary();
    });
  }

  let searchTimer = null;
  if (searchInput) {
    searchInput.addEventListener('input', () => {
      clearTimeout(searchTimer);
      const q = searchInput.value.trim();
      if (q.length < 2) { results.innerHTML = ''; return; }
      searchTimer = setTimeout(() => runSearch(q), 250);
    });

    searchInput.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        const firstResult = results.querySelector('[data-patient-id]');
        if (firstResult) firstResult.click();
      }
    });
  }

  if (results) {
    results.addEventListener('click', (e) => {
      const row = e.target.closest('[data-patient-id]');
      if (!row) return;
      const patient = {
        id: row.getAttribute('data-patient-id'),
        name: row.getAttribute('data-patient-name'),
        phone: row.getAttribute('data-patient-phone'),
        clinicId: row.getAttribute('data-patient-clinic') || ''
      };
      selectPatient(patient);
    });
  }

  if (createBtn) {
    createBtn.addEventListener('click', () => {
      openPatientModal();
    });
  }

  document.querySelectorAll('[data-type]').forEach((el) => {
    el.addEventListener('click', async () => {
      state.type = el.getAttribute('data-type');
      if (state.slot) await evaluateSlotConflict(state.slot);
      updateToggles();
      renderSameFamilyGuard();
      renderSummary();
    });
  });
  document.querySelectorAll('[data-mode]').forEach((el) => {
    el.addEventListener('click', () => {
      state.mode = el.getAttribute('data-mode');
      updateToggles();
      renderSummary();
    });
  });

  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') {
      if ($('#np-modal') && !$('#np-modal').classList.contains('hidden')) {
        closePatientModal();
        return;
      }
      state.slot = null;
      state.slotConflict = null;
      state.sameFamilyConfirmed = false;
      renderSlotGrid();
      renderSameFamilyGuard();
      renderSummary();
    }
    if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') {
      e.preventDefault();
      save();
    }
  });

  const saveBtn = $('#book-save');
  if (saveBtn) saveBtn.addEventListener('click', save);
  const saveBtnDesktop = $('#book-save-desktop');
  if (saveBtnDesktop) saveBtnDesktop.addEventListener('click', save);
  if (cancelBtn) cancelBtn.addEventListener('click', () => history.back());

  // Patient modal listeners
  $('#np-close')?.addEventListener('click', closePatientModal);
  $('#np-cancel')?.addEventListener('click', closePatientModal);
  $('#np-backdrop')?.addEventListener('click', closePatientModal);
  $('#np-name')?.addEventListener('input', (e) => {
    const v = e.target.value;
    const next = v.replace(/(^|\s)([a-z])/g, (m, pre, ch) => pre + ch.toUpperCase());
    if (next !== v) {
      const pos = e.target.selectionStart;
      e.target.value = next;
      try { e.target.setSelectionRange(pos, pos); } catch {}
    }
    updateModalSaveState();
  });
  $('#np-phone')?.addEventListener('input', updateModalSaveState);
  npReferralCtrl.wire(updateModalSaveState);
  $('#np-save')?.addEventListener('click', saveNewPatientModal);
}

function updateToggles() {
  const typeWrap = $('#book-type-options');
  const modeWrap = $('#book-mode-options');
  let activeTypeBtn = null;
  let activeModeBtn = null;

  document.querySelectorAll('[data-type]').forEach((el) => {
    const active = el.getAttribute('data-type') === state.type;
    if (active) activeTypeBtn = el;
    el.className = active
      ? 'relative z-10 h-8.5 rounded-lg text-[12.5px] font-semibold text-white transition-colors cursor-pointer'
      : 'relative z-10 h-8.5 rounded-lg text-[12.5px] font-semibold text-ink-mute hover:text-ink transition-colors cursor-pointer';
  });
  if (typeWrap && activeTypeBtn) syncSlidingPill(typeWrap, activeTypeBtn, 'bg-blue-700 rounded-lg shadow-2xs');

  document.querySelectorAll('[data-mode]').forEach((el) => {
    const active = el.getAttribute('data-mode') === state.mode;
    if (active) activeModeBtn = el;
    el.className = active
      ? 'relative z-10 h-8.5 rounded-lg text-[12.5px] font-semibold text-white transition-colors cursor-pointer'
      : 'relative z-10 h-8.5 rounded-lg text-[12.5px] font-semibold text-ink-mute hover:text-ink transition-colors cursor-pointer';
  });
  if (modeWrap && activeModeBtn) syncSlidingPill(modeWrap, activeModeBtn, 'bg-blue-700 rounded-lg shadow-2xs');
}

let latestSearchReqId = 0;

async function runSearch(q) {
  const results = $('#patient-results');
  if (!results) return;
  const reqId = ++latestSearchReqId;
  results.innerHTML = renderSearchDropdownSkeleton(3);
  const showClinicBadge = state.sharedClinicIds.length > 1;
  try {
    const [byName, byPhone] = await Promise.all([
      searchByName(state.sharedClinicIds, q, 10),
      /^[0-9+ -]{4,}$/.test(q) ? searchByPhone(state.sharedClinicIds, q) : Promise.resolve([])
    ]);
    if (reqId !== latestSearchReqId) return;
    const merged = mergeUnique(byName, byPhone);
    if (merged.length === 0) {
      results.innerHTML = `<div class="px-3 py-3 text-[13px] text-ink-faint">No matches</div>`;
      return;
    }
    results.innerHTML = merged.map((p) => `
      <div data-patient-id="${esc(p.id)}" data-patient-name="${esc(p.name)}" data-patient-phone="${esc(p.phone || '')}" data-patient-clinic="${esc(p.clinicId || '')}"
        class="px-4 py-3 hover:bg-surface-hover cursor-pointer border-b border-hairline last:border-b-0 transition-colors">
        <div class="flex items-center justify-between gap-2">
          <div class="text-[14px] font-bold text-ink truncate">${esc(p.name)}</div>
          ${showClinicBadge ? clinicBadgeHtml(p.clinicId, { compact: true }) : ''}
        </div>
        ${p.phone ? `<div class="text-[12px] text-ink-mute mt-0.5">${esc(p.phone)}</div>` : ''}
      </div>`).join('');
  } catch (err) {
    results.innerHTML = `<div class="px-3 py-3 text-[13px] text-red-500">Search failed</div>`;
  }
}

function mergeUnique(a, b) {
  const seen = new Set(a.map((x) => x.id));
  const out = a.slice();
  for (const x of b) { if (!seen.has(x.id)) out.push(x); }
  return out;
}

async function save() {
  if (!state.patient || !state.slot || state.saving) return;
  state.saving = true;
  const saveBtns = [$('#book-save-desktop'), $('#book-save')].filter(Boolean);
  saveBtns.forEach((b) => morphButton(b, 'saving', 'Saving...'));

  const resetSaveBtns = () => {
    state.saving = false;
    saveBtns.forEach((b) => morphButton(b, 'idle'));
    renderSummary();
  };

  const duration = slotsForType(state.type, state.schedule && state.schedule.newPatientSlots);

  if (!fitsInGrid(state.slots, state.slot, duration)) {
    showToast('Not enough room in the day', 'error');
    resetSaveBtns();
    return;
  }

  let occ;
  try {
    occ = await checkSlotOccupancy({
      clinicId: state.clinicId,
      clinicIds: state.sharedClinicIds,
      dateISO: state.dateISO,
      slot: state.slot,
      patientId: state.patient.id,
      durationSlots: duration,
      bypassCache: true
    });
  } catch {
    occ = { count: 0, conflict: null, samePatientConflict: null, sameDayPatientConflict: null };
  }

  const dup = occ.sameDayPatientConflict || occ.samePatientConflict;
  if (dup) {
    const whereLabel = state.sharedClinicIds.length > 1 && dup.clinicId
      ? ` (${clinicCode(dup.clinicId)})`
      : '';
    showToast(
      `${state.patient.name} already has an active booking today at ${dup.slotRangeLabel || fmtSlot(dup.startSlot)}${whereLabel}.`,
      'error'
    );
    resetSaveBtns();
    return;
  }

  state.slotConflict = occ.count > 0 ? occ.conflict : null;
  renderSameFamilyGuard();

  if (occ.count > 0 && isMultiSlotBlockConflict(occ.conflict) && !state.sameFamilyConfirmed) {
    showToast('Confirm same-family booking to book inside a multi-slot visit', 'error');
    resetSaveBtns();
    return;
  }

  if (occ.count > 0 && !isMultiSlotBlockConflict(occ.conflict)) {
    const who = formatConflictName(occ.conflict);
    const proceed = confirm(
      `This slot already has ${occ.count} booking${occ.count > 1 ? 's' : ''} (${who}). Book anyway?`
    );
    if (!proceed) {
      resetSaveBtns();
      return;
    }
  }

  const order = (state.existingBySlot[state.slot] || 0) + 1;
  const notes = state.sameFamilyConfirmed ? '[Same family]' : '';

  const payload = {
    clinicId: state.clinicId,
    patientId: state.patient.id,
    patientName: toTitleCase(state.patient.name),
    patientPhone: state.patient.phone || '',
    date: state.dateISO,
    slot: state.slot,
    durationSlots: duration,
    type: state.type,
    mode: state.mode,
    order,
    doctorId: '',
    status: 'booked',
    source: 'frontdesk',
    cancelledReason: '',
    notes
  };

  try {
    const createdId = await createAppointment(payload, {
      clinicIds: state.sharedClinicIds
    });
    invalidateOccupancy(state.sharedClinicIds, state.dateISO);

    if (state.followupId) {
      try {
        await markBooked(
          state.followupId,
          createdId || null,
          `Booked for ${fmtDate(state.dateISO)} at ${fmtSlot(state.slot)}`,
          state.clinicId
        );
      } catch (fuErr) {
        console.warn('Could not mark follow-up as booked:', fuErr);
      }
    }

    if (state.fromCallId) {
      try {
        await resolveCall(state.fromCallId, 'add_to_appointment', 'Converted to appointment', state.clinicId);
      } catch (callErr) {
        console.warn('Could not resolve source call:', callErr);
      }
    }

    saveBtns.forEach((b) => morphButton(b, 'saved', 'Booked'));
    showToast('Appointment booked', 'success');
    const backParams = new URLSearchParams({ date: state.dateISO });
    await waitMs(750);
    location.replace(`/day?${backParams.toString()}`);
  } catch (err) {
    showToast(err?.message || 'Could not save appointment', 'error');
    resetSaveBtns();
  }
}

// ---------- Patient Modal Logic ----------
function openPatientModal() {
  const npName = $('#np-name');
  const npPhone = $('#np-phone');
  const npAge = $('#np-age');
  const npAgeUnit = $('#np-age-unit');
  const npSex = $('#np-sex');
  const npAddress = $('#np-address');
  const npSave = $('#np-save');

  state.creatingPatient = false;
  if (npName) npName.value = ($('#patient-search') && $('#patient-search').value) ? $('#patient-search').value : state.prefillName;
  if (npPhone) npPhone.value = state.prefillPhone || '';
  if (npAge) npAge.value = '';
  if (npAgeUnit) npAgeUnit.value = 'years';
  if (npSex) npSex.value = 'Male';
  if (npAddress) npAddress.value = '';
  npReferralCtrl.reset('');
  if (npSave) {
    npSave.textContent = 'Create Patient';
    updateModalSaveState();
  }

  const backdrop = $('#np-backdrop');
  const modal = $('#np-modal');
  if (backdrop) backdrop.classList.remove('hidden');
  if (modal) {
    modal.classList.remove('hidden');
    modal.classList.add('flex');
  }

  setTimeout(() => { if (npName) npName.focus(); }, 100);
}

function closePatientModal() {
  const backdrop = $('#np-backdrop');
  const modal = $('#np-modal');
  if (backdrop) backdrop.classList.add('hidden');
  if (modal) {
    modal.classList.add('hidden');
    modal.classList.remove('flex');
  }
  npReferralCtrl.reset('');
  state.creatingPatient = false;
}

function updateModalSaveState() {
  const name = $('#np-name');
  const phone = $('#np-phone');
  const saveBtn = $('#np-save');
  if (!name || !phone || !saveBtn) return;
  setFieldValidTick(name, name.value.trim().length >= 2);
  setFieldValidTick(phone, isValidTenDigitPhone(phone.value));
  if (!saveBtn.dataset.morphedSaved) {
    saveBtn.disabled = !name.value.trim() || !phone.value.trim() || state.creatingPatient;
  }
}

async function saveNewPatientModal() {
  if (state.creatingPatient) return;

  const nameEl = $('#np-name');
  const phoneEl = $('#np-phone');
  const ageEl = $('#np-age');
  const ageUnitEl = $('#np-age-unit');
  const sexEl = $('#np-sex');
  const addressEl = $('#np-address');
  const saveBtn = $('#np-save');

  if (!nameEl || !phoneEl) return;

  const name = nameEl.value.trim();
  const phone = phoneEl.value.trim();
  if (!name || !phone) return;

  state.creatingPatient = true;
  morphButton(saveBtn, 'saving', 'Checking...');

  // DUPLICATE CHECK across all shared twin clinics
  try {
    const existingByPhone = await searchByPhone(state.sharedClinicIds, phone);
    if (existingByPhone.length > 0) {
      const match = existingByPhone[0];
      const originLabel = state.sharedClinicIds.length > 1 && match.clinicId
        ? ` (${clinicCode(match.clinicId)})`
        : '';
      const proceed = confirm(
        `A patient with this phone number already exists${originLabel}: ${match.name}. Are you sure you want to create a duplicate?`
      );
      if (!proceed) {
        state.creatingPatient = false;
        morphButton(saveBtn, 'idle');
        updateModalSaveState();
        return;
      }
    } else {
      const existingByName = await searchByName(state.sharedClinicIds, name, 5);
      const exactMatch = existingByName.find((x) => (x.name || '').toLowerCase() === name.toLowerCase());
      if (exactMatch) {
        const originLabel = state.sharedClinicIds.length > 1 && exactMatch.clinicId
          ? ` [${clinicCode(exactMatch.clinicId)}]`
          : '';
        const proceed = confirm(
          `A patient with this exact name already exists${originLabel}: ${exactMatch.name} (${exactMatch.phone || 'No phone'}). Are you sure you want to create a duplicate?`
        );
        if (!proceed) {
          state.creatingPatient = false;
          morphButton(saveBtn, 'idle');
          updateModalSaveState();
          return;
        }
      }
    }
  } catch (err) {
    console.warn('Duplicate check failed', err);
  }

  const finalAge = normalizeAgeForSave(
    ageEl ? ageEl.value : '',
    ageUnitEl ? ageUnitEl.value : 'years'
  );
  const referralData = npReferralCtrl.getReferralPayload();

  morphButton(saveBtn, 'saving', 'Saving...');

  try {
    const id = await createPatient({
      clinicId: state.clinicId,
      name,
      phone,
      age: finalAge,
      sex: sexEl ? sexEl.value : '',
      address: addressEl ? addressEl.value.trim() : '',
      ...referralData
    });

    morphButton(saveBtn, 'saved', 'Saved');
    showToast('Patient added', 'success');
    await waitMs(750);

    state.creatingPatient = false;
    morphButton(saveBtn, 'idle');
    await selectPatient({ id, name, phone, clinicId: state.clinicId });
    closePatientModal();
  } catch (err) {
    showToast('Could not add patient', 'error');
    state.creatingPatient = false;
    morphButton(saveBtn, 'idle');
    updateModalSaveState();
  }
}