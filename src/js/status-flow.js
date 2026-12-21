// ============================================================
// Status flow
//
// Controller for /appointment?id=...
// ============================================================

import { me, isAdmin } from './lib/auth-guards.js';
import { getActiveClinicId, getSharedPatientClinicIds, clinicBadgeHtml, clinicCode, clinicName } from './lib/clinic-context.js';
import { get as getAppointment, updateStatus, reschedule as rescheduleAppt, updateAppointment, softDelete } from './appointments.js';
import {
  FOLLOWUP_CATEGORIES,
  createFromVisit,
  findPendingForPatient,
  supersede
} from './followups.js';
import { generateSlots } from './slot-grid.js';
import { fmtDate, fmtSlot, intervalToDate, todayISO } from './date-utils.js';
import { doc, getDoc } from 'https://www.gstatic.com/firebasejs/10.12.2/firebase-firestore.js';
import { db } from './lib/firebase-init.js';
import { showToast } from './lib/toast.js';
import { checkSlotOccupancy, invalidateOccupancy } from './booking-policy.js';
import { esc } from './lib/format.js';
import { setFieldValidTick, morphButton, waitMs } from './lib/ui-fx.js';
import { openWhatsApp } from './lib/whatsapp.js';
import { searchByName } from './patients.js';

const $ = (sel) => document.querySelector(sel);

const state = {
  appointment: null,
  clinicId: null,
  sharedClinicIds: [],
  schedule: null,
  editSchedule: null,
  pendingFollowup: null,
  cancelReason: null,
  saving: false,
  editPatient: null,
  editSaving: false
};

let slotRequestId = 0;
let editSlotRequestId = 0;

// ---------- entry ----------
export async function startStatusFlow() {
  const m = me();
  if (!m) return;

  state.clinicId = getActiveClinicId();
  const id = new URLSearchParams(location.search).get('id');
  if (!id) { renderError('No appointment specified.'); return; }

  try {
    state.appointment = await getAppointment(id);
  } catch (err) {
    renderError('Could not load appointment.');
    return;
  }
  if (!state.appointment) { renderError('Appointment not found.'); return; }

  const apptClinicId = state.appointment.clinicId || state.clinicId;
  state.clinicId = apptClinicId;
  state.sharedClinicIds = getSharedPatientClinicIds(apptClinicId);

  const [schedule, pendingFollowup] = await Promise.all([
    loadSchedule(apptClinicId),
    findPendingForPatient(state.sharedClinicIds, state.appointment.patientId)
  ]);
  state.schedule = schedule;
  state.pendingFollowup = pendingFollowup;

  wireEvents();
  wireEditModal();
  renderHeader();
  renderBody();
}

async function loadSchedule(clinicId) {
  try {
    const snap = await getDoc(doc(db, 'clinicSchedule', clinicId));
    if (!snap.exists()) return null;
    return snap.data();
  } catch {
    return null;
  }
}

// ---------- rendering ----------
function renderHeader() {
  const a = state.appointment;
  setText('#appt-patient', a.patientName || 'Patient');
  setText('#appt-phone', a.patientPhone || '');
  setText('#appt-date', fmtDate(a.date));
  setText('#appt-slot', fmtSlot(a.slot));
  setText('#appt-type', a.type === 'new' ? 'New' : 'Follow-up');
  setText('#appt-mode', a.mode === 'call' ? 'Call' : 'Visit');
  const isNoMed = a.status === 'cancelled' && a.cancelledReason === 'no_medicine';
  setText('#appt-status', isNoMed ? 'Enquiry · No Medicine (Not Counted)' : (a.status || 'booked'));

  const nameLink = $('#appt-patient');
  if (nameLink && a.patientId) {
    nameLink.href = `/patient?id=${encodeURIComponent(a.patientId)}`;
  }

  const clinicEl = $('#appt-clinic');
  if (clinicEl && state.sharedClinicIds.length > 1) {
    clinicEl.outerHTML = `<span id="appt-clinic">${clinicBadgeHtml(a.clinicId || state.clinicId, { compact: true })}</span>`;
  }

  const statusEl = $('#appt-status');
  if (statusEl) {
    statusEl.className = 'text-[11px] font-bold uppercase tracking-wider mt-0.5 ' +
      (a.status === 'seen' ? 'text-emerald-700'
        : isNoMed ? 'text-slate-600'
        : a.status === 'cancelled' ? 'text-rose-600'
        : 'text-sky-700');
  }
}

function renderBody() {
  const a = state.appointment;
  const actionsRoot = $('#appt-actions');
  if (!actionsRoot) return;

  const sections = [];

  // 1. Primary & schedule actions
  const primaryRows = [];
  if (a.status === 'booked') {
    primaryRows.push(button('Mark Seen', 'seen', 'primary', 'bi-check-circle-fill'));
    primaryRows.push(button('Edit Details', 'edit', 'edit', 'bi-pencil-square'));
  } else if (a.status === 'seen') {
    primaryRows.push(`
      <div class="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
        ${button('Edit Details', 'edit', 'edit', 'bi-pencil-square')}
        ${button('Reopen Booked', 'reopen', 'reopen', 'bi-arrow-counterclockwise')}
      </div>
    `);
  } else if (a.status === 'cancelled') {
    primaryRows.push(`
      <div class="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
        ${button('Edit Details', 'edit', 'edit', 'bi-pencil-square')}
        ${button('Restore Booked', 'reopen', 'reopen', 'bi-arrow-counterclockwise')}
      </div>
    `);
  }
  if (primaryRows.length > 0) {
    sections.push(`<div class="flex flex-col gap-2.5">${primaryRows.join('')}</div>`);
  }

  // 2. Contact actions
  sections.push(`
    <div class="grid grid-cols-2 gap-2.5 pt-3 border-t border-slate-100">
      <button type="button" id="appt-btn-call" class="w-full h-11 rounded-xl bg-sky-50 hover:bg-sky-100 text-sky-800 border border-sky-200 text-[13px] font-bold flex items-center justify-center gap-2 transition-colors whitespace-nowrap">
        <i class="bi bi-telephone-fill"></i> Call
      </button>
      <button type="button" id="appt-btn-whatsapp" class="w-full h-11 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-[13px] font-bold flex items-center justify-center gap-2 transition-colors shadow-xs whitespace-nowrap">
        <i class="bi bi-whatsapp"></i> WhatsApp
      </button>
    </div>
  `);

  // 3. Cancel / Admin Delete zone
  const dangerRows = [];
  if (a.status === 'booked') {
    dangerRows.push(button('Cancel', 'cancel', 'cancel', 'bi-x-circle'));
  }
  if (isAdmin()) {
    dangerRows.push(button('Delete', 'delete', 'delete', 'bi-trash-fill'));
  }
  if (dangerRows.length > 0) {
    const gridCls = dangerRows.length === 2
      ? 'grid grid-cols-1 sm:grid-cols-2 gap-2.5'
      : 'flex flex-col gap-2.5';
    sections.push(`
      <div class="pt-3 border-t border-slate-200/80 ${gridCls}">
        ${dangerRows.join('')}
      </div>
    `);
  }

  actionsRoot.innerHTML = sections.join('');

  actionsRoot.querySelectorAll('[data-action]').forEach((el) => {
    el.addEventListener('click', () => onAction(el.getAttribute('data-action')));
  });

  // Wire Contact Buttons
  $('#appt-btn-call')?.addEventListener('click', () => {
    const phone = a.patientPhone;
    if (!phone) { showToast('No phone on file', 'error'); return; }
    if (/Mobi|Android|iPhone/i.test(navigator.userAgent)) {
      location.href = 'tel:' + phone;
    } else {
      navigator.clipboard.writeText(phone).then(() => showToast('Copied: ' + phone)).catch(() => showToast(phone));
    }
  });

  $('#appt-btn-whatsapp')?.addEventListener('click', () => {
    openWhatsApp({
      name: a.patientName,
      phone: a.patientPhone,
      dateISO: a.date,
      slot: a.slot
    });
  });
}

function button(label, action, kind, icon) {
  const base = 'w-full h-11 px-3 rounded-xl text-[13px] font-bold transition-all flex items-center justify-center gap-2 whitespace-nowrap';
  const styles = {
    primary: 'bg-teal-600 hover:bg-teal-700 text-white shadow-xs',
    edit: 'bg-indigo-50 hover:bg-indigo-100 text-indigo-900 border border-indigo-200',
    move: 'bg-amber-50 hover:bg-amber-100 text-amber-900 border border-amber-200',
    reopen: 'bg-sky-50 hover:bg-sky-100 text-sky-900 border border-sky-200',
    cancel: 'bg-rose-50 hover:bg-rose-100 text-rose-700 border border-rose-200',
    delete: 'bg-red-100/80 hover:bg-red-200/80 text-red-800 border border-red-300'
  };
  return `<button type="button" data-action="${esc(action)}" class="${base} ${styles[kind] || styles.edit}"><i class="bi ${esc(icon)}"></i> ${esc(label)}</button>`;
}

function setText(sel, value) {
  const el = $(sel);
  if (el) el.textContent = value;
}

function syncNoShowReminderVisibility() {
  const reminderBox = $('#noshow-reminder-box');
  const toggle = $('#noshow-reminder-toggle');
  if (!reminderBox) return;
  const isNoShow = state.cancelReason === 'no_show';
  reminderBox.classList.toggle('hidden', !isNoShow);
  if (toggle) {
    const fields = $('#noshow-reminder-fields');
    if (fields) fields.classList.toggle('hidden', !isNoShow || !toggle.checked);
  }
}

// ---------- events ----------
function wireEvents() {
  $('#appt-close')?.addEventListener('click', () => history.back());
  $('#appt-backdrop')?.addEventListener('click', closeModal);
  $('#appt-modal-close')?.addEventListener('click', closeModal);

  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') {
      if (!$('#ea-modal')?.classList.contains('hidden')) closeEditModal();
      else if (!$('#appt-modal')?.classList.contains('hidden')) closeModal();
    }
  });

  ['#fu-date', '#res-date', '#noshow-reminder-date'].forEach((sel) => {
    const el = $(sel);
    if (!el) return;
    el.addEventListener('click', () => {
      try { el.showPicker && el.showPicker(); } catch {}
    });
  });

  $('#fu-back')?.addEventListener('click', () => {
    $('#panel-followup')?.classList.add('hidden');
    $('#appt-actions')?.classList.remove('hidden');
  });

  $('#fu-save')?.addEventListener('click', doFollowupSave);

  $('#res-back')?.addEventListener('click', () => {
    $('#panel-reschedule')?.classList.add('hidden');
    $('#appt-actions')?.classList.remove('hidden');
  });

  $('#res-date')?.addEventListener('change', populateRescheduleSlots);
  $('#res-save')?.addEventListener('click', doRescheduleSave);

  document.querySelectorAll('#panel-cancel [data-reason]').forEach((el) => {
    el.addEventListener('click', () => {
      const reason = el.getAttribute('data-reason');
      if (reason === 'no_show') {
        state.cancelReason = 'no_show';
        document.querySelectorAll('#panel-cancel [data-reason]').forEach((btn) => {
          btn.classList.toggle('ring-2', btn === el);
          btn.classList.toggle('ring-accent', btn === el);
        });
        const reminderBox = $('#noshow-reminder-box');
        const toggle = $('#noshow-reminder-toggle');
        const dateInput = $('#noshow-reminder-date');
        if (reminderBox) reminderBox.classList.remove('hidden');
        if (toggle && !toggle.dataset.touched) {
          toggle.checked = true;
        }
        if (dateInput && !dateInput.value) {
          dateInput.value = intervalToDate(state.appointment.date, 3);
        }
        syncNoShowReminderVisibility();
        return;
      }
      doCancel(reason);
    });
  });

  $('#noshow-reminder-toggle')?.addEventListener('change', (e) => {
    e.currentTarget.dataset.touched = '1';
    syncNoShowReminderVisibility();
  });

  $('#noshow-cancel-confirm')?.addEventListener('click', () => {
    doCancel('no_show');
  });

  $('#cancel-back')?.addEventListener('click', () => {
    state.cancelReason = null;
    $('#noshow-reminder-box')?.classList.add('hidden');
    $('#panel-cancel')?.classList.add('hidden');
    $('#appt-actions')?.classList.remove('hidden');
  });
}

async function onAction(action) {
  if (state.saving) return;
  if (action === 'seen') { showFollowupPicker(); return; }
  if (action === 'edit') { openEditModal(); return; }
  if (action === 'move') { showMovePicker(); return; }
  if (action === 'cancel') { showCancelPicker(); return; }
  if (action === 'reopen') { await doReopen(); return; }
  if (action === 'delete') { await doDelete(); }
}

// ---------- Modal Control ----------
function openModal(title) {
  setText('#appt-modal-title', title);
  $('#panel-followup')?.classList.add('hidden');
  $('#panel-reschedule')?.classList.add('hidden');
  $('#panel-cancel')?.classList.add('hidden');
  $('#appt-actions')?.classList.add('hidden');

  $('#appt-backdrop')?.classList.remove('hidden');
  $('#appt-modal')?.classList.remove('hidden');
  $('#appt-modal')?.classList.add('flex');
}

function closeModal() {
  state.cancelReason = null;
  $('#noshow-reminder-box')?.classList.add('hidden');
  $('#appt-backdrop')?.classList.add('hidden');
  $('#appt-modal')?.classList.add('hidden');
  $('#appt-modal')?.classList.remove('flex');
  $('#appt-actions')?.classList.remove('hidden');
}

// ---------- Pickers ----------
function showFollowupPicker() {
  openModal('Mark Seen');
  $('#panel-followup')?.classList.remove('hidden');

  const dateInput = $('#fu-date');
  const intervalInput = $('#fu-interval');
  const categoryInput = $('#fu-category');
  const noteInput = $('#fu-note');
  if (dateInput) dateInput.value = '';
  if (intervalInput) intervalInput.value = '';
  if (categoryInput) categoryInput.value = FOLLOWUP_CATEGORIES.STANDARD;
  if (noteInput) noteInput.value = '';

  const note = $('#fu-pending-note');
  if (state.pendingFollowup && note) {
    note.classList.remove('hidden');
    note.className = 'bg-blue-50 text-[12px] text-blue-700 border border-blue-200 p-3 rounded-lg mb-4';
    note.innerHTML = `Existing follow-up due <strong>${esc(fmtDate(state.pendingFollowup.dueDate))}</strong>. Choosing a new date or interval will replace it; leaving both blank keeps it as is.`;
  } else if (note) {
    note.classList.add('hidden');
  }

  setTimeout(() => {
    try { dateInput?.showPicker && dateInput.showPicker(); } catch {}
  }, 150);
}

function showMovePicker() {
  openModal('Reschedule Appointment');
  $('#panel-reschedule')?.classList.remove('hidden');
  const resDate = $('#res-date');
  if (resDate) resDate.value = state.appointment.date;
  populateRescheduleSlots();
}

function showCancelPicker() {
  state.cancelReason = null;
  const toggle = $('#noshow-reminder-toggle');
  if (toggle) {
    delete toggle.dataset.touched;
    toggle.checked = true;
  }
  const dateInput = $('#noshow-reminder-date');
  if (dateInput) dateInput.value = '';
  const noteInput = $('#noshow-reminder-note');
  if (noteInput) noteInput.value = '';
  $('#noshow-reminder-box')?.classList.add('hidden');

  openModal('Cancel Appointment');
  $('#panel-cancel')?.classList.remove('hidden');
}

// ---------- Edit Modal ----------
function openEditModal() {
  const appt = state.appointment;
  if (!appt) return;

  state.editPatient = {
    id: appt.patientId,
    name: appt.patientName || '',
    phone: appt.patientPhone || ''
  };
  state.editSchedule = state.schedule;
  state.editSaving = false;

  const origClinicId = appt.clinicId || state.clinicId;
  const clinicWrap = $('#ea-clinic-wrap');
  const clinicSel = $('#ea-clinic');
  const clinicLockNote = $('#ea-clinic-lock-note');
  const hasInvoice = Boolean(appt.notes && appt.notes.includes('Invoice:'));

  if (clinicWrap && clinicSel) {
    if (state.sharedClinicIds.length > 1) {
      clinicWrap.classList.remove('hidden');
      clinicSel.innerHTML = state.sharedClinicIds
        .map((cid) => `<option value="${esc(cid)}">${esc(clinicCode(cid))} — ${esc(clinicName(cid))}</option>`)
        .join('');
      clinicSel.value = state.sharedClinicIds.includes(origClinicId) ? origClinicId : state.sharedClinicIds[0];
      clinicSel.disabled = hasInvoice;
      if (clinicLockNote) clinicLockNote.classList.toggle('hidden', !hasInvoice);
    } else {
      clinicWrap.classList.add('hidden');
      clinicSel.innerHTML = `<option value="${esc(origClinicId)}" selected>${esc(clinicName(origClinicId))}</option>`;
      clinicSel.disabled = true;
      if (clinicLockNote) clinicLockNote.classList.add('hidden');
    }
  }

  const patientIn = $('#ea-patient');
  const resultsEl = $('#ea-patient-results');
  if (patientIn) patientIn.value = appt.patientName || '';
  if (resultsEl) {
    resultsEl.innerHTML = '';
    resultsEl.classList.add('hidden');
  }

  const dateIn = $('#ea-date');
  if (dateIn) dateIn.value = appt.date || todayISO();

  const typeSel = $('#ea-type');
  if (typeSel) typeSel.value = appt.type === 'new' ? 'new' : 'followup';

  const modeSel = $('#ea-mode');
  if (modeSel) modeSel.value = appt.mode === 'call' ? 'call' : 'visit';

  const durSel = $('#ea-duration');
  if (durSel) durSel.value = String(appt.durationSlots || 1);

  updateEditSaveState();
  populateEditSlots();

  $('#ea-backdrop')?.classList.remove('hidden');
  $('#ea-modal')?.classList.remove('hidden');
  $('#ea-modal')?.classList.add('flex');

  setTimeout(() => patientIn?.focus(), 150);
}

function closeEditModal() {
  $('#ea-backdrop')?.classList.add('hidden');
  $('#ea-modal')?.classList.add('hidden');
  $('#ea-modal')?.classList.remove('flex');
  state.editPatient = null;
  state.editSaving = false;
}

async function populateEditSlots() {
  const appt = state.appointment;
  const dateInput = $('#ea-date');
  const slotSelect = $('#ea-slot');
  if (!appt || !dateInput || !slotSelect) return;

  const pickedClinicId = ($('#ea-clinic') && !$('#ea-clinic-wrap')?.classList.contains('hidden'))
    ? ($('#ea-clinic').value || state.clinicId)
    : state.clinicId;
  const targetSchedule = pickedClinicId === state.clinicId
    ? state.schedule
    : (state.editSchedule || await loadSchedule(pickedClinicId));
  state.editSchedule = targetSchedule;

  if (!targetSchedule) {
    slotSelect.innerHTML = appt.slot
      ? `<option value="${esc(appt.slot)}" selected>${esc(fmtSlot(appt.slot))}</option>`
      : `<option value="">No schedule</option>`;
    updateEditSaveState();
    return;
  }

  const reqId = ++editSlotRequestId;
  const pickedDate = dateInput.value || appt.date;
  const editDuration = Number($('#ea-duration')?.value || appt.durationSlots || 1);
  const slots = generateSlots(targetSchedule);

  slotSelect.innerHTML = `<option value="">Loading slots…</option>`;

  const occupancies = await Promise.all(
    slots.map((slot) =>
      checkSlotOccupancy({
        clinicId: pickedClinicId,
        clinicIds: state.sharedClinicIds,
        dateISO: pickedDate,
        slot,
        excludeApptId: appt.id,
        durationSlots: editDuration
      }).catch(() => ({ count: 0, conflict: null }))
    )
  );

  if (reqId !== editSlotRequestId) return;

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

  updateEditSaveState();
}

function updateEditSaveState() {
  const saveBtn = $('#ea-save');
  const orig = state.appointment;
  if (!saveBtn || !orig) return;

  const origClinicId = orig.clinicId || state.clinicId;
  const pickedClinicId = ($('#ea-clinic') && !$('#ea-clinic-wrap')?.classList.contains('hidden'))
    ? ($('#ea-clinic').value || origClinicId)
    : origClinicId;
  const pickedPatient = state.editPatient || { id: orig.patientId };
  const pickedDate = $('#ea-date')?.value || '';
  const pickedSlot = $('#ea-slot')?.value || '';
  const pickedType = $('#ea-type')?.value || 'new';
  const pickedMode = $('#ea-mode')?.value || 'visit';
  const pickedDuration = Number($('#ea-duration')?.value || 1);
  const origDuration = orig.durationSlots || 1;

  const changed =
    pickedClinicId !== origClinicId ||
    pickedPatient.id !== orig.patientId ||
    pickedDate !== orig.date ||
    pickedSlot !== orig.slot ||
    pickedType !== (orig.type === 'new' ? 'new' : 'followup') ||
    pickedMode !== (orig.mode === 'call' ? 'call' : 'visit') ||
    pickedDuration !== origDuration;

  const valid = Boolean(pickedPatient.id && pickedSlot && pickedDate);
  setFieldValidTick($('#ea-patient'), Boolean(pickedPatient.id));
  setFieldValidTick($('#ea-date'), Boolean(pickedDate), { rightOffsetClass: 'right-8' });
  setFieldValidTick($('#ea-slot'), Boolean(pickedSlot), { rightOffsetClass: 'right-8' });
  if (!saveBtn.dataset.morphedSaved) {
    saveBtn.disabled = !(changed && valid && !state.editSaving);
  }
}

async function handleEditSave() {
  if (state.editSaving || !state.appointment || !state.editPatient) return;

  const appt = state.appointment;
  const origClinicId = appt.clinicId || state.clinicId;
  const pickedClinicId = ($('#ea-clinic') && !$('#ea-clinic-wrap')?.classList.contains('hidden'))
    ? ($('#ea-clinic').value || origClinicId)
    : origClinicId;
  const clinicChanged = pickedClinicId !== origClinicId;

  if (clinicChanged && appt.notes && appt.notes.includes('Invoice:')) {
    showToast('Cannot change clinic after an invoice has been linked', 'error');
    return;
  }

  const pickedDate = $('#ea-date')?.value || '';
  const pickedSlot = $('#ea-slot')?.value || '';
  if (!pickedDate || !pickedSlot) {
    showToast('Pick date and slot', 'error');
    return;
  }

  const dateChanged = pickedDate !== appt.date;
  const slotChanged = pickedSlot !== appt.slot;
  const pickedDuration = Number($('#ea-duration')?.value || appt.durationSlots || 1);
  const durationChanged = pickedDuration !== (appt.durationSlots || 1);
  const pickedType = $('#ea-type')?.value || 'new';
  const typeChanged = pickedType !== (appt.type === 'new' ? 'new' : 'followup');

  if (clinicChanged || dateChanged || slotChanged || durationChanged || typeChanged) {
    try {
      const occ = await checkSlotOccupancy({
        clinicId: pickedClinicId,
        clinicIds: state.sharedClinicIds,
        dateISO: pickedDate,
        slot: pickedSlot,
        excludeApptId: appt.id,
        durationSlots: pickedDuration,
        bypassCache: true
      });

      if (occ.count > 0) {
        const conflictClinic = state.sharedClinicIds.length > 1 && occ.conflict?.clinicId
          ? ` (${clinicCode(occ.conflict.clinicId)})`
          : '';
        const who = (occ.conflict?.patientName || 'another patient') + conflictClinic;
        const proceed = confirm(
          `This slot already has ${occ.count} booking${occ.count > 1 ? 's' : ''} (${who}). Save anyway?`
        );
        if (!proceed) return;
      }
    } catch (err) {
      console.error('[edit] occupancy check failed', err);
    }
  }

  state.editSaving = true;
  const saveBtn = $('#ea-save');
  morphButton(saveBtn, 'saving', 'Saving...');

  try {
    const changes = {
      clinicId: pickedClinicId,
      patientId: state.editPatient.id,
      patientName: state.editPatient.name,
      patientPhone: state.editPatient.phone || '',
      date: pickedDate,
      slot: pickedSlot,
      type: pickedType,
      mode: $('#ea-mode')?.value || 'visit',
      durationSlots: pickedDuration
    };

    await updateAppointment(appt.id, changes, pickedClinicId);

    if (clinicChanged) {
      state.clinicId = pickedClinicId;
      state.schedule = state.editSchedule || await loadSchedule(pickedClinicId);
    }

    try { invalidateOccupancy(origClinicId, appt.date); } catch {}
    if (dateChanged || clinicChanged) {
      try { invalidateOccupancy(pickedClinicId, pickedDate); } catch {}
    }

    state.appointment = { ...appt, ...changes };
    renderHeader();
    renderBody();
    morphButton(saveBtn, 'saved', 'Saved');
    showToast('Appointment updated', 'success');
    await waitMs(850);
    morphButton(saveBtn, 'idle');
    closeEditModal();
  } catch (err) {
    console.error('[edit] save failed', err);
    showToast(err.message || 'Could not save changes', 'error');
    state.editSaving = false;
    morphButton(saveBtn, 'idle');
    updateEditSaveState();
  }
}

function wireEditModal() {
  $('#ea-close')?.addEventListener('click', closeEditModal);
  $('#ea-cancel')?.addEventListener('click', closeEditModal);
  $('#ea-backdrop')?.addEventListener('click', closeEditModal);

  const patientIn = $('#ea-patient');
  const resultsEl = $('#ea-patient-results');
  let timer = null;

  patientIn?.addEventListener('input', (e) => {
    clearTimeout(timer);
    const q = e.target.value.trim();
    state.editPatient = null;
    updateEditSaveState();

    if (q.length < 2) {
      if (resultsEl) {
        resultsEl.innerHTML = '';
        resultsEl.classList.add('hidden');
      }
      return;
    }

    timer = setTimeout(async () => {
      try {
        const matches = await searchByName(state.sharedClinicIds, q, 8);
        const showBadge = state.sharedClinicIds.length > 1;
        if (!resultsEl) return;
        if (matches.length === 0) {
          resultsEl.innerHTML = `<div class="px-3 py-2 text-[12px] text-ink-faint">No matches.</div>`;
          resultsEl.classList.remove('hidden');
          return;
        }
        resultsEl.innerHTML = matches.map((p) => `
          <div data-pid="${esc(p.id)}" data-pname="${esc(p.name)}" data-pphone="${esc(p.phone || '')}" class="px-3 py-2 hover:bg-surface-hover cursor-pointer border-b border-hairline last:border-0">
            <div class="flex items-center justify-between gap-2">
              <div class="text-[13px] font-bold text-ink truncate">${esc(p.name)}</div>
              ${showBadge ? clinicBadgeHtml(p.clinicId, { compact: true }) : ''}
            </div>
            ${p.phone ? `<div class="text-[11px] text-ink-mute">${esc(p.phone)}</div>` : ''}
          </div>`).join('');
        resultsEl.classList.remove('hidden');
      } catch (err) {
        console.error('[edit] patient search failed', err);
      }
    }, 250);
  });

  resultsEl?.addEventListener('click', (e) => {
    const row = e.target.closest('[data-pid]');
    if (!row) return;
    state.editPatient = {
      id: row.getAttribute('data-pid'),
      name: row.getAttribute('data-pname'),
      phone: row.getAttribute('data-pphone')
    };
    if (patientIn) patientIn.value = state.editPatient.name;
    resultsEl.innerHTML = '';
    resultsEl.classList.add('hidden');
    updateEditSaveState();
  });

  $('#ea-clinic')?.addEventListener('change', async () => {
    const nextCid = $('#ea-clinic')?.value || state.clinicId;
    state.editSchedule = nextCid === state.clinicId ? state.schedule : await loadSchedule(nextCid);
    await populateEditSlots();
    updateEditSaveState();
  });

  const dateIn = $('#ea-date');
  dateIn?.addEventListener('click', () => {
    try { dateIn.showPicker && dateIn.showPicker(); } catch {}
  });
  dateIn?.addEventListener('change', () => {
    populateEditSlots();
    updateEditSaveState();
  });

  $('#ea-duration')?.addEventListener('change', () => {
    populateEditSlots();
    updateEditSaveState();
  });

  ['#ea-slot', '#ea-type', '#ea-mode'].forEach((sel) => {
    $(sel)?.addEventListener('change', updateEditSaveState);
  });

  $('#ea-save')?.addEventListener('click', handleEditSave);
}

// ---------- Actions ----------
async function doFollowupSave() {
  if (state.saving) return;
  const pickedDate = $('#fu-date')?.value || '';
  const pickedInterval = $('#fu-interval')?.value || '';
  const category = $('#fu-category')?.value || FOLLOWUP_CATEGORIES.STANDARD;
  const detailNote = ($('#fu-note')?.value || '').trim();

  let dueDate = null;
  let days = null;

  if (pickedDate) {
    dueDate = pickedDate;
  } else if (pickedInterval) {
    days = Number(pickedInterval);
    dueDate = intervalToDate(state.appointment.date, days);
  }

  if (dueDate && dueDate < todayISO()) {
    const pastOk = confirm(`The selected follow-up date (${fmtDate(dueDate)}) is in the past. Continue anyway?`);
    if (!pastOk) return;
  }

  if (!dueDate) {
    const msg = state.pendingFollowup
      ? `No new date picked. The existing follow-up (${fmtDate(state.pendingFollowup.dueDate)}) will remain as is. Continue?`
      : `No follow-up date selected. Are you sure you want to mark this patient as seen without a follow-up?`;

    const proceed = confirm(msg);
    if (!proceed) return;
  }

  state.saving = true;
  const fuSaveBtn = $('#fu-save');
  morphButton(fuSaveBtn, 'saving', 'Saving...');
  let markedSeen = false;
  try {
    await updateStatus(state.appointment.id, 'seen', '', state.clinicId);
    markedSeen = true;

    if (dueDate) {
      if (state.pendingFollowup) {
        await supersede(
          state.pendingFollowup.id,
          `Visited early on ${state.appointment.date}`,
          dueDate,
          state.pendingFollowup.clinicId || state.clinicId
        );
      }
      await createFromVisit(state.appointment, days, dueDate, {
        category,
        note: detailNote
      });
    }

    morphButton(fuSaveBtn, 'saved', 'Saved');
    showToast('Marked seen', 'success');
    await waitMs(750);
    history.back();
  } catch (err) {
    console.error(err);
    showToast(
      markedSeen ? 'Marked seen, but follow-up could not be updated' : 'Could not complete',
      'error'
    );
    state.saving = false;
    morphButton(fuSaveBtn, 'idle');
    if (fuSaveBtn) fuSaveBtn.disabled = false;
  }
}

async function populateRescheduleSlots() {
  const appt = state.appointment;
  if (!appt || !state.schedule) return;

  const dateInput = $('#res-date');
  const slotSelect = $('#res-slot');
  if (!dateInput || !slotSelect) return;

  const reqId = ++slotRequestId;
  const pickedDate = dateInput.value || appt.date;
  const slots = generateSlots(state.schedule);

  slotSelect.innerHTML = `<option value="">Loading slots…</option>`;

  const occupancies = await Promise.all(
    slots.map((slot) =>
      checkSlotOccupancy({
        clinicId: state.clinicId,
        clinicIds: state.sharedClinicIds,
        dateISO: pickedDate,
        slot,
        excludeApptId: appt.id,
        durationSlots: appt.durationSlots || 1
      }).catch(() => ({ count: 0, conflict: null }))
    )
  );

  if (reqId !== slotRequestId) return;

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

async function doRescheduleSave() {
  if (state.saving) return;
  const newDate = $('#res-date')?.value || '';
  const newSlot = $('#res-slot')?.value || '';
  if (!newDate || !newSlot) { showToast('Pick date and slot', 'error'); return; }

  state.saving = true;
  try {
    const occ = await checkSlotOccupancy({
      clinicId: state.clinicId,
      clinicIds: state.sharedClinicIds,
      dateISO: newDate,
      slot: newSlot,
      excludeApptId: state.appointment.id,
      durationSlots: state.appointment.durationSlots || 1,
      bypassCache: true
    });

    if (occ.count > 0) {
      const conflictClinic = state.sharedClinicIds.length > 1 && occ.conflict?.clinicId
        ? ` (${clinicCode(occ.conflict.clinicId)})`
        : '';
      const who = (occ.conflict?.patientName || 'another patient') + conflictClinic;

      if (occ.conflict?.isDurationConflict) {
        const proceed = confirm(
          `This time is blocked by ${who}'s New Patient appointment. Move this patient here anyway?`
        );
        if (!proceed) { state.saving = false; return; }
      } else {
        const proceed = confirm(
          `This slot already has ${occ.count} booking${occ.count > 1 ? 's' : ''} (${who}). Move anyway?`
        );
        if (!proceed) { state.saving = false; return; }
      }
    }

    const resSaveBtn = $('#res-save');
    morphButton(resSaveBtn, 'saving', 'Saving...');
    await rescheduleAppt(state.appointment.id, newDate, newSlot, state.clinicId);
    invalidateOccupancy(state.clinicId, state.appointment.date);
    invalidateOccupancy(state.clinicId, newDate);
    morphButton(resSaveBtn, 'saved', 'Moved');
    showToast('Appointment moved', 'success');
    await waitMs(750);
    history.back();
  } catch (err) {
    console.error(err);
    showToast('Could not move', 'error');
    state.saving = false;
    const resSaveBtn = $('#res-save');
    morphButton(resSaveBtn, 'idle');
    if (resSaveBtn) resSaveBtn.disabled = false;
  }
}

async function doCancel(reason) {
  if (state.saving) return;

  const shouldScheduleNoShowCall =
    reason === 'no_show' && Boolean($('#noshow-reminder-toggle')?.checked);
  const reminderDate = shouldScheduleNoShowCall
    ? ($('#noshow-reminder-date')?.value || intervalToDate(state.appointment.date, 3))
    : null;
  const reminderNote = shouldScheduleNoShowCall
    ? (($('#noshow-reminder-note')?.value || '').trim() ||
      `No-show on ${fmtDate(state.appointment.date)} (${state.appointment.type === 'new' ? 'New' : 'Follow-up'}) — call to check in`)
    : '';

  if (shouldScheduleNoShowCall && reminderDate && reminderDate < todayISO()) {
    const pastOk = confirm(`The selected reminder date (${fmtDate(reminderDate)}) is in the past. Continue anyway?`);
    if (!pastOk) return;
  }

  state.saving = true;
  let cancelled = false;
  try {
    await updateStatus(state.appointment.id, 'cancelled', reason, state.clinicId);
    cancelled = true;
    invalidateOccupancy(state.clinicId, state.appointment.date);

    if (shouldScheduleNoShowCall && reminderDate) {
      await createFromVisit(state.appointment, null, reminderDate, {
        category: FOLLOWUP_CATEGORIES.NO_SHOW_CALL,
        note: reminderNote
      });
    }

    showToast(
      reason === 'no_medicine'
        ? 'Marked as Enquiry / No Medicine'
        : shouldScheduleNoShowCall
          ? 'Cancelled & no-show call added to Follow-ups'
          : 'Appointment cancelled',
      'success'
    );
    setTimeout(() => history.back(), 400);
  } catch (err) {
    console.error(err);
    showToast(
      cancelled ? 'Cancelled, but reminder could not be saved' : 'Could not cancel',
      'error'
    );
    state.saving = false;
  }
}

async function doReopen() {
  if (state.saving) return;
  state.saving = true;
  try {
    await updateStatus(state.appointment.id, 'booked', '', state.clinicId);
    invalidateOccupancy(state.clinicId, state.appointment.date);
    showToast('Restored', 'success');
    setTimeout(() => history.back(), 400);
  } catch (err) {
    showToast('Could not update', 'error');
    state.saving = false;
  }
}

async function doDelete() {
  if (!isAdmin()) {
    showToast('Only admin can delete appointments', 'error');
    return;
  }
  if (state.saving || !state.appointment) return;
  if (!confirm('Are you sure you want to delete this appointment?')) return;

  state.saving = true;
  try {
    const apptDate = state.appointment.date;
    await softDelete(state.appointment.id, state.clinicId);
    invalidateOccupancy(state.clinicId, apptDate);
    showToast('Appointment deleted', 'success');
    const backParams = new URLSearchParams({ date: apptDate || todayISO() });
    if (state.sharedClinicIds.length > 1) backParams.set('clinic', state.clinicId);
    location.href = `/day?${backParams.toString()}`;
  } catch (err) {
    console.error(err);
    showToast('Could not delete appointment', 'error');
    state.saving = false;
  }
}

function renderError(msg) {
  const root = $('#appt-body');
  if (root) {
    root.innerHTML = `<div class="p-8 text-center text-[14px] text-ink-mute">${esc(msg)}</div>`;
  }
}