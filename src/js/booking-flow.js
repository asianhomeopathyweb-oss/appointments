// ============================================================
// Booking flow
// ============================================================

import { me } from './lib/auth-guards.js';
import { getActiveClinicId, getActiveClinic } from './lib/clinic-context.js';
import { searchByName, searchByPhone, create as createPatient, get as getPatient } from './patients.js';
import { create as createAppointment, listForDay, listForPatient } from './appointments.js';
import { slotsForType, fitsInGrid, checkSlotOccupancy, invalidateOccupancy } from './booking-policy.js';
import { generateSlots, isDayOpen } from './slot-grid.js';
import { todayISO, fmtDate, fmtSlot, addDays, isoToDate } from './date-utils.js';
import { doc, getDoc } from 'https://www.gstatic.com/firebasejs/10.12.2/firebase-firestore.js';
import { db } from './lib/firebase-init.js';
import { showToast } from './lib/toast.js';
import { esc } from './lib/format.js';

const $ = (sel) => document.querySelector(sel);

// Helper to force Title Case
function toTitleCase(str) {
  if (!str) return '';
  return String(str).trim().replace(/\s+/g, ' ').replace(/\S+/g, w =>
    w.charAt(0).toUpperCase() + w.slice(1).toLowerCase()
  );
}

const state = {
  clinicId: null,
  clinic: null,
  schedule: null,
  dateISO: todayISO(),
  slot: null,
  slots: [],
  existingBySlot: {},
  patient: null,
  selectedReferrer: null,
  type: 'followup',
  mode: 'visit',
  saving: false,
  creatingPatient: false,
  weekStart: todayISO()
};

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
  
  $('#book-slots').innerHTML = `<div class="p-6 text-center text-[13px] text-ink-mute">Loading slots...</div>`;
  
  await refreshExisting();
  
  renderSlotGrid();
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
  if (d) state.dateISO = d;
  if (s) state.slot = s;
  if (pid) {
    try {
      const patient = await getPatient(pid);
      if (patient) await selectPatient(patient);
    } catch (err) {}
  }
}

async function selectPatient(patient) {
  // FORCE TITLE CASE HERE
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

  updateToggles();
  renderSummary();
}

function renderDateStrip() {
  const strip = $('#booking-date-strip');
  if (!strip) return;

  const start = addDays(state.weekStart, -3);
  const days = [];
  for (let i = 0; i < 7; i++) days.push(addDays(start, i));

  strip.innerHTML = days.map(iso => {
    const isSelected = iso === state.dateISO;
    const d = isoToDate(iso);
    const dayName = ['SUN','MON','TUE','WED','THU','FRI','SAT'][d.getDay()];
    const dayNum = d.getDate();

    const cls = isSelected
      ? 'bg-ink text-white shadow-md'
      : 'bg-white text-ink border border-hairline hover:border-accent/50 shadow-sm';

    return `
      <button type="button" data-day="${iso}"
        class="flex-1 flex flex-col items-center justify-center min-w-[55px] h-[52px] rounded-xl transition-all ${cls}">
        <span class="text-[9px] font-bold tracking-widest uppercase opacity-70">${dayName}</span>
        <span class="text-[16px] font-bold tnum leading-none mt-0.5">${dayNum}</span>
      </button>`;
  }).join('');

  strip.querySelectorAll('[data-day]').forEach(el => {
    el.addEventListener('click', async () => {
      state.dateISO = el.getAttribute('data-day');
      state.slot = null;
      renderDateStrip();
      
      $('#book-slots').innerHTML = `<div class="p-6 text-center text-[13px] text-ink-mute">Loading slots...</div>`;
      await refreshExisting();
      renderSlotGrid();
      renderSummary();
    });
  });

  const selectedEl = strip.querySelector('.bg-ink');
  if (selectedEl) {
    selectedEl.scrollIntoView({ behavior: 'smooth', block: 'nearest', inline: 'center' });
  }
}

function renderSlotGrid() {
  const root = $('#book-slots');
  if (!root) return;

  if (!state.schedule) {
    root.innerHTML = `<div class="p-6 text-center text-[13px] text-ink-mute">No schedule set up.</div>`;
    return;
  }
  if (!isDayOpen(state.schedule, state.dateISO)) {
    root.innerHTML = `<div class="p-6 text-center text-[13px] text-ink-mute">Clinic is closed.</div>`;
    return;
  }

  state.slots = generateSlots(state.schedule);
  if (state.slots.length === 0) {
    root.innerHTML = `<div class="p-6 text-center text-[13px] text-ink-mute">No slots available.</div>`;
    return;
  }

  const html = state.slots.map((s) => {
    const selected = s === state.slot;
    const count = state.existingBySlot[s] || 0;

    const base = 'h-9 rounded-lg text-[12.5px] tnum border transition-all font-medium flex items-center justify-center';
    const cls = selected
      ? 'bg-ink text-white border-ink shadow-md scale-[1.02]'
      : count > 0
        ? 'bg-surface-press text-ink-mute border-transparent hover:border-accent'
        : 'bg-white text-ink border-hairline hover:border-accent shadow-sm';

    const badge = count > 0 ? `<span class="ml-1.5 px-1.5 py-0.5 rounded text-[9px] bg-red-100 text-red-600 font-bold">${count}</span>` : '';

    return `<button type="button" data-slot="${s}" class="${base} ${cls}">${fmtSlot(s)} ${badge}</button>`;
  }).join('');

  root.innerHTML = `<div class="grid grid-cols-3 sm:grid-cols-4 lg:grid-cols-5 gap-1.5 md:gap-2">${html}</div>`;

  root.querySelectorAll('[data-slot]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const slot = btn.getAttribute('data-slot');
      
      const duration = slotsForType(state.type, state.schedule && state.schedule.newPatientSlots);

      let occ = { count: 0, conflict: null };
      try {
        occ = await checkSlotOccupancy({
          clinicId: state.clinicId,
          dateISO: state.dateISO,
          slot: slot,
          durationSlots: duration
        });
      } catch {}

      if (occ.count > 0) {
        const who = occ.conflict?.patientName || 'another patient';
        const proceed = confirm(
          `This time conflicts with ${who}. Are you booking a family member or overbooking? Click OK to force.`
        );
        if (!proceed) return; 
      }
      
      state.slot = slot;
      renderSlotGrid();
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

  const ready = state.patient && state.slot && !state.saving;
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
        renderDateStrip();
        $('#book-slots').innerHTML = `<div class="p-6 text-center text-[13px] text-ink-mute">Loading slots...</div>`;
        await refreshExisting();
        renderSlotGrid();
        renderSummary();
      }
    });
  }

  if (clearBtn) {
    clearBtn.addEventListener('click', () => {
      state.patient = null;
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
    el.addEventListener('click', () => {
      state.type = el.getAttribute('data-type');
      updateToggles();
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
      renderSlotGrid();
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
  $('#np-referral')?.addEventListener('change', syncReferrerField);
  $('#np-referrer-clear')?.addEventListener('click', clearSelectedReferrer);

  let refTimer = null;
  $('#np-referrer-search')?.addEventListener('input', (e) => {
    clearTimeout(refTimer);
    const q = e.target.value.trim();
    if (q.length < 2) {
      const resEl = $('#np-referrer-results');
      if (resEl) resEl.innerHTML = '';
      return;
    }
    refTimer = setTimeout(() => runReferrerSearch(q), 250);
  });

  $('#np-referrer-results')?.addEventListener('click', (e) => {
    const row = e.target.closest('[data-ref-id]');
    if (!row) return;
    selectReferrer({
      id: row.getAttribute('data-ref-id'),
      name: row.getAttribute('data-ref-name'),
      phone: row.getAttribute('data-ref-phone') || ''
    });
  });

  $('#np-save')?.addEventListener('click', saveNewPatientModal);
}

function clearSelectedReferrer() {
  state.selectedReferrer = null;
  const searchEl = $('#np-referrer-search');
  const resultsEl = $('#np-referrer-results');
  const selectedEl = $('#np-referrer-selected');
  if (searchEl) {
    searchEl.value = '';
    searchEl.classList.remove('hidden');
  }
  if (resultsEl) resultsEl.innerHTML = '';
  if (selectedEl) selectedEl.classList.add('hidden');
}

function selectReferrer(refPatient) {
  state.selectedReferrer = {
    id: refPatient.id,
    name: toTitleCase(refPatient.name),
    phone: refPatient.phone || ''
  };
  const searchEl = $('#np-referrer-search');
  const resultsEl = $('#np-referrer-results');
  const selectedEl = $('#np-referrer-selected');
  const labelEl = $('#np-referrer-label');

  if (searchEl) searchEl.classList.add('hidden');
  if (resultsEl) resultsEl.innerHTML = '';
  if (labelEl) {
    labelEl.textContent = state.selectedReferrer.phone
      ? `${state.selectedReferrer.name} (${state.selectedReferrer.phone})`
      : state.selectedReferrer.name;
  }
  if (selectedEl) selectedEl.classList.remove('hidden');
}

function syncReferrerField() {
  const refVal = $('#np-referral')?.value || '';
  const wrap = $('#np-referrer-wrap');
  if (!wrap) return;
  if (refVal === 'Referral') {
    wrap.classList.remove('hidden');
  } else {
    wrap.classList.add('hidden');
    clearSelectedReferrer();
  }
}

async function runReferrerSearch(q) {
  const resultsEl = $('#np-referrer-results');
  if (!resultsEl) return;
  try {
    const byName = await searchByName(state.clinicId, q, 8);
    const byPhone = /^[0-9+ -]{4,}$/.test(q) ? await searchByPhone(state.clinicId, q) : [];
    const merged = mergeUnique(byName, byPhone);
    if (merged.length === 0) {
      resultsEl.innerHTML = `<div class="px-3 py-2.5 text-[12.5px] text-ink-faint">No matching patient</div>`;
      return;
    }
    resultsEl.innerHTML = merged
      .map((p) => `
        <div data-ref-id="${esc(p.id)}" data-ref-name="${esc(p.name)}" data-ref-phone="${esc(p.phone || '')}"
          class="px-3 py-2.5 hover:bg-surface-hover cursor-pointer transition-colors">
          <div class="text-[13px] font-bold text-ink">${esc(p.name)}</div>
          ${p.phone ? `<div class="text-[11.5px] text-ink-mute">${esc(p.phone)}</div>` : ''}
        </div>`
      )
      .join('');
  } catch {
    resultsEl.innerHTML = `<div class="px-3 py-2.5 text-[12.5px] text-red-500">Search failed</div>`;
  }
}

function updateToggles() {
  document.querySelectorAll('[data-type]').forEach((el) => {
    const active = el.getAttribute('data-type') === state.type;
    el.className = active
      ? 'flex-1 h-8 md:h-9 rounded-lg text-[11px] md:text-[12.5px] font-medium border border-hairline bg-ink text-white shadow-md transition-all'
      : 'flex-1 h-8 md:h-9 rounded-lg text-[11px] md:text-[12.5px] font-medium border border-hairline hover:border-accent bg-white text-ink transition-all';
  });
  document.querySelectorAll('[data-mode]').forEach((el) => {
    const active = el.getAttribute('data-mode') === state.mode;
    el.className = active
      ? 'flex-1 h-8 md:h-9 rounded-lg text-[11px] md:text-[12.5px] font-medium border border-hairline bg-ink text-white shadow-md transition-all'
      : 'flex-1 h-8 md:h-9 rounded-lg text-[11px] md:text-[12.5px] font-medium border border-hairline hover:border-accent bg-white text-ink transition-all';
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

  if (occ.count > 0) {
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

  const payload = {
    clinicId: state.clinicId,
    patientId: state.patient.id,
    patientName: toTitleCase(state.patient.name), // FORCE TITLE CASE HERE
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
    notes: ''
  };

  try {
    await createAppointment(payload);
    invalidateOccupancy(state.clinicId, state.dateISO);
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
  const npReferral = $('#np-referral');
  const npSave = $('#np-save');

  state.creatingPatient = false;
  if (npName) npName.value = $('#patient-search') ? $('#patient-search').value : '';
  if (npPhone) npPhone.value = '';
  if (npAge) npAge.value = '';
  if (npAgeUnit) npAgeUnit.value = 'years';
  if (npSex) npSex.value = 'Male';
  if (npAddress) npAddress.value = '';
  if (npReferral) npReferral.value = '';
  clearSelectedReferrer();
  syncReferrerField();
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
  clearSelectedReferrer();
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
  const referralEl = $('#np-referral');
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
      // Check by name (exact match)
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

  let finalAge = ageEl ? ageEl.value : '';
  const unit = ageUnitEl ? ageUnitEl.value : 'years';
  if (finalAge !== '') {
    finalAge = Number(finalAge);
    if (unit === 'months') finalAge = Math.round((finalAge / 12) * 10) / 10;
    if (unit === 'days') finalAge = Math.round((finalAge / 365) * 100) / 100;
  }

  if (saveBtn) {
    saveBtn.textContent = 'Creating...';
    saveBtn.disabled = true;
  }

  const referral = referralEl ? referralEl.value : '';
  const isReferral = referral === 'Referral';

  try {
    // Note: 'createPatient' now handles Title Case internally
    const id = await createPatient({
      clinicId: state.clinicId,
      name: name,
      phone: phone,
      age: finalAge !== '' ? finalAge : null,
      sex: sexEl ? sexEl.value : '',
      address: addressEl ? addressEl.value.trim() : '',
      referral,
      referredByPatientId: isReferral && state.selectedReferrer ? state.selectedReferrer.id : '',
      referredByPatientName: isReferral && state.selectedReferrer ? state.selectedReferrer.name : ''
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