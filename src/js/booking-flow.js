// ============================================================
// Booking flow
// ============================================================

import { me } from './lib/auth-guards.js';
import { getActiveClinicId, getActiveClinic } from './lib/clinic-context.js';
import { searchByName, searchByPhone, create as createPatient, get as getPatient } from './patients.js';
import { create as createAppointment, listForDay, listForPatient } from './appointments.js';
import { markBooked } from './followups.js';
import { slotsForType, fitsInGrid, checkSlotOccupancy, invalidateOccupancy } from './booking-policy.js';
import { generateSlots, isDayOpen } from './slot-grid.js';
import { todayISO, fmtDate, fmtSlot, addDays, isoToDate } from './date-utils.js';
import { createReferralController, toTitleCase, normalizeAgeForSave } from './lib/patient-details.js';
import { doc, getDoc } from 'https://www.gstatic.com/firebasejs/10.12.2/firebase-firestore.js';
import { db } from './lib/firebase-init.js';
import { showToast } from './lib/toast.js';
import { esc } from './lib/format.js';

const $ = (sel) => document.querySelector(sel);

const state = {
  clinicId: null,
  clinic: null,
  schedule: null,
  dateISO: todayISO(),
  slot: null,
  slots: [],
  existingBySlot: {},
  patient: null,
  followupId: null,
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

  state.clinicId = getActiveClinicId();
  if (!state.clinicId) return;

  state.clinic = await getActiveClinic();
  state.schedule = await loadSchedule(state.clinicId);

  await readQueryParams();
  wireEvents();
  renderDateStrip();

  $('#book-slots').innerHTML = `<div class="p-4 text-center text-[13px] text-ink-mute">Loading slots...</div>`;

  await refreshExisting();

  if (state.slot) {
    await evaluateSlotConflict(state.slot);
  }

  renderSlotGrid();
  renderSameFamilyGuard();
  renderSummary();
  updateToggles();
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
  if (d) state.dateISO = d;
  if (s) state.slot = s;
  if (fuid) state.followupId = fuid;
  if (pid) {
    try {
      const patient = await getPatient(pid);
      if (patient) await selectPatient(patient);
    } catch (err) {}
  }
}

async function selectPatient(patient) {
  state.patient = {
    id: patient.id,
    name: toTitleCase(patient.name),
    phone: patient.phone || ''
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
    const history = await listForPatient(state.clinicId, patient.id);

    if (history && history.length > 0) {
      state.type = 'followup';
      state.mode = history[0].mode || 'visit';

      const last = history[0];
      const lastDate = fmtDate(last.date);
      const lastType = last.type === 'new' ? 'New' : 'Follow-up';
      const ctxEl = $('#patient-last-visit');
      if (ctxEl) {
        ctxEl.textContent = `Last visited: ${lastDate} · ${lastType}`;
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

async function evaluateSlotConflict(slot) {
  state.sameFamilyConfirmed = false;
  const cb = $('#same-family-checkbox');
  if (cb) cb.checked = false;

  if (!slot) {
    state.slotConflict = null;
    return null;
  }

  const duration = slotsForType(state.type, state.schedule && state.schedule.newPatientSlots);
  let occ = { count: 0, conflict: null };
  try {
    occ = await checkSlotOccupancy({
      clinicId: state.clinicId,
      dateISO: state.dateISO,
      slot,
      durationSlots: duration
    });
  } catch {}

  state.slotConflict = occ.count > 0 ? occ.conflict : null;
  return occ;
}

function isMultiSlotBlockConflict(conflict) {
  return Boolean(conflict && (conflict.isDurationConflict || (Number(conflict.durationSlots) || 1) > 1));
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
      warnBadge.textContent = isBlock
        ? `Inside ${conflict.slotRangeLabel || 'multi-slot'} (${conflict.patientName})`
        : `Slot has existing booking (${conflict.patientName})`;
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
    textEl.textContent = `This slot overlaps ${conflict.slotRangeLabel || 'a multi-slot booking'} for ${conflict.patientName}. Confirm only if this is a same-family booking.`;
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
      ? 'bg-blue-700 text-white border border-blue-700 shadow-2xs'
      : isTodayDate
        ? 'bg-blue-50 text-blue-900 border border-blue-300/90 font-semibold'
        : 'bg-surface text-ink border border-hairline hover:bg-blue-50/75 hover:border-blue-300';

    return `
      <button type="button" data-day="${iso}"
        class="flex-1 flex flex-col items-center justify-center min-w-[60px] md:min-w-[66px] h-[48px] md:h-[50px] rounded-lg px-2 transition-all cursor-pointer ${cls}">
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
      await refreshExisting();
      renderSlotGrid();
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
    root.innerHTML = `<div class="p-4 text-center text-[13px] text-ink-mute">No schedule set up.</div>`;
    return;
  }
  if (!isDayOpen(state.schedule, state.dateISO)) {
    root.innerHTML = `<div class="p-4 text-center text-[13px] text-ink-mute">Clinic is closed.</div>`;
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
      const occ = await evaluateSlotConflict(slot) || { count: 0, conflict: null };

      if (occ.count > 0 && !isMultiSlotBlockConflict(occ.conflict)) {
        const who = occ.conflict?.patientName || 'another patient';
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
  const pDesktop = $('#summary-patient');
  const dDesktop = $('#summary-date');
  const sDesktop = $('#summary-slot');
  const pMobile = $('#mobile-summary-patient');
  const sMobile = $('#mobile-summary-slot');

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
  const label = state.saving ? 'Saving...' : 'Book Appointment';

  if (saveDesktop) { saveDesktop.disabled = !ready; saveDesktop.textContent = label; }
  if (saveMobile) { saveMobile.disabled = !ready; saveMobile.textContent = label; }
}

async function refreshExisting() {
  try {
    const rows = await listForDay(state.clinicId, state.dateISO);
    const g = {};
    const slots = generateSlots(state.schedule);

    for (const r of rows) {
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
  } catch (err) {
    state.existingBySlot = {};
  }
}

function wireEvents() {
  const searchInput = $('#patient-search');
  const results = $('#patient-results');
  const createBtn = $('#patient-create');
  const cancelBtn = $('#book-cancel');
  const clearBtn = $('#patient-clear');
  const familyCb = $('#same-family-checkbox');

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
        await refreshExisting();
        renderSlotGrid();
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
        phone: row.getAttribute('data-patient-phone')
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
  document.querySelectorAll('[data-type]').forEach((el) => {
    const active = el.getAttribute('data-type') === state.type;
    el.className = active
      ? 'h-9 rounded-lg text-[12.5px] font-semibold border border-blue-700 bg-blue-700 text-white shadow-2xs transition-all cursor-pointer'
      : 'h-9 rounded-lg text-[12.5px] font-semibold border border-blue-200 bg-blue-50/50 hover:bg-blue-100/70 hover:border-blue-400 text-ink transition-all cursor-pointer';
  });
  document.querySelectorAll('[data-mode]').forEach((el) => {
    const active = el.getAttribute('data-mode') === state.mode;
    el.className = active
      ? 'h-9 rounded-lg text-[12.5px] font-semibold border border-blue-700 bg-blue-700 text-white shadow-2xs transition-all cursor-pointer'
      : 'h-9 rounded-lg text-[12.5px] font-semibold border border-blue-200 bg-blue-50/50 hover:bg-blue-100/70 hover:border-blue-400 text-ink transition-all cursor-pointer';
  });
}

async function runSearch(q) {
  const results = $('#patient-results');
  if (!results) return;
  try {
    const byName = await searchByName(state.clinicId, q, 10);
    const byPhone = /^[0-9+ -]{4,}$/.test(q) ? await searchByPhone(state.clinicId, q) : [];
    const merged = mergeUnique(byName, byPhone);
    if (merged.length === 0) {
      results.innerHTML = `<div class="px-3 py-3 text-[13px] text-ink-faint">No matches</div>`;
      return;
    }
    results.innerHTML = merged.map((p) => `
      <div data-patient-id="${p.id}" data-patient-name="${esc(p.name)}" data-patient-phone="${esc(p.phone || '')}"
        class="px-4 py-3 hover:bg-surface-hover cursor-pointer border-b border-hairline last:border-b-0 transition-colors">
        <div class="text-[14px] font-bold text-ink">${esc(p.name)}</div>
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
  renderSummary();

  const duration = slotsForType(state.type, state.schedule && state.schedule.newPatientSlots);

  if (!fitsInGrid(state.slots, state.slot, duration)) {
    showToast('Not enough room in the day', 'error');
    state.saving = false;
    renderSummary();
    return;
  }

  let occ;
  try {
    occ = await checkSlotOccupancy({
      clinicId: state.clinicId,
      dateISO: state.dateISO,
      slot: state.slot,
      durationSlots: duration
    });
  } catch {
    occ = { count: 0, conflict: null };
  }

  state.slotConflict = occ.count > 0 ? occ.conflict : null;
  renderSameFamilyGuard();

  if (occ.count > 0 && isMultiSlotBlockConflict(occ.conflict) && !state.sameFamilyConfirmed) {
    showToast('Confirm same-family booking to book inside a multi-slot visit', 'error');
    state.saving = false;
    renderSummary();
    return;
  }

  if (occ.count > 0 && !isMultiSlotBlockConflict(occ.conflict)) {
    const who = occ.conflict?.patientName || 'another patient';
    const proceed = confirm(
      `This slot already has ${occ.count} booking${occ.count > 1 ? 's' : ''} (${who}). Book anyway?`
    );
    if (!proceed) {
      state.saving = false;
      renderSummary();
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
    const createdId = await createAppointment(payload);
    invalidateOccupancy(state.clinicId, state.dateISO);

    if (state.followupId) {
      try {
        await markBooked(
          state.followupId,
          createdId || null,
          `Booked for ${fmtDate(state.dateISO)} at ${fmtSlot(state.slot)}`
        );
      } catch (fuErr) {
        console.warn('Could not mark follow-up as booked:', fuErr);
      }
    }

    showToast('Appointment booked', 'success');
    const back = '/day?date=' + state.dateISO;
    setTimeout(() => { location.replace(back); }, 300);
  } catch (err) {
    showToast('Could not save appointment', 'error');
    state.saving = false;
    renderSummary();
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
  if (npName) npName.value = $('#patient-search') ? $('#patient-search').value : '';
  if (npPhone) npPhone.value = '';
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
  saveBtn.disabled = !name.value.trim() || !phone.value.trim() || state.creatingPatient;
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
  if (saveBtn) {
    saveBtn.textContent = 'Checking...';
    saveBtn.disabled = true;
  }

  // DUPLICATE CHECK
  try {
    const existingByPhone = await searchByPhone(state.clinicId, phone);
    if (existingByPhone.length > 0) {
      const match = existingByPhone[0];
      const proceed = confirm(
        `A patient with this phone number already exists: ${match.name}. Are you sure you want to create a duplicate?`
      );
      if (!proceed) {
        state.creatingPatient = false;
        if (saveBtn) saveBtn.textContent = 'Create Patient';
        updateModalSaveState();
        return;
      }
    } else {
      const existingByName = await searchByName(state.clinicId, name, 1);
      if (existingByName.length > 0 && existingByName[0].name.toLowerCase() === name.toLowerCase()) {
        const match = existingByName[0];
        const proceed = confirm(
          `A patient with this exact name already exists: ${match.name} (${match.phone || 'No phone'}). Are you sure you want to create a duplicate?`
        );
        if (!proceed) {
          state.creatingPatient = false;
          if (saveBtn) saveBtn.textContent = 'Create Patient';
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

  if (saveBtn) {
    saveBtn.textContent = 'Creating...';
    saveBtn.disabled = true;
  }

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

    showToast('Patient added', 'success');

    state.creatingPatient = false;
    await selectPatient({ id, name, phone });
    closePatientModal();
  } catch (err) {
    showToast('Could not add patient', 'error');
    state.creatingPatient = false;
    if (saveBtn) {
      saveBtn.textContent = 'Create Patient';
      updateModalSaveState();
    }
  }
}