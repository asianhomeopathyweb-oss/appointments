// ============================================================
// Status flow
//
// Controller for /appointment?id=...
// ============================================================

import { me } from './lib/auth-guards.js';
import { getActiveClinicId } from './lib/clinic-context.js';
import { get as getAppointment, updateStatus, reschedule as rescheduleAppt } from './appointments.js';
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
import { openWhatsApp } from './lib/whatsapp.js';

const $ = (sel) => document.querySelector(sel);

const state = {
  appointment: null,
  clinicId: null,
  schedule: null,
  pendingFollowup: null,
  cancelReason: null,
  saving: false
};

let slotRequestId = 0;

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

  const [schedule, pendingFollowup] = await Promise.all([
    loadSchedule(state.clinicId),
    findPendingForPatient(state.clinicId, state.appointment.patientId)
  ]);
  state.schedule = schedule;
  state.pendingFollowup = pendingFollowup;

  wireEvents();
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
  setText('#appt-status', a.status || 'booked');

  const nameLink = $('#appt-patient');
  if (nameLink && a.patientId) {
    nameLink.href = `/patient?id=${encodeURIComponent(a.patientId)}`;
  }

  const statusEl = $('#appt-status');
  if (statusEl) {
    statusEl.className = 'text-[11px] font-bold uppercase tracking-wider mt-0.5 ' +
      (a.status === 'seen' ? 'text-accent'
        : a.status === 'cancelled' ? 'text-red-500'
        : 'text-ink-mute');
  }
}

function renderBody() {
  const a = state.appointment;
  const actionsRoot = $('#appt-actions');
  if (!actionsRoot) return;

  const buttons = [];

  if (a.status === 'booked') {
    buttons.push(button('Mark Seen', 'seen', 'primary', 'bi-check-circle-fill'));
    buttons.push(button('Move Time', 'move', 'secondary', 'bi-arrow-right-circle'));
    buttons.push(button('Cancel', 'cancel', 'danger', 'bi-x-circle'));
  }
  if (a.status === 'seen') {
    buttons.push(button('Reopen as Booked', 'reopen', 'secondary', 'bi-arrow-counterclockwise'));
  }
  if (a.status === 'cancelled') {
    buttons.push(button('Restore to Booked', 'reopen', 'secondary', 'bi-arrow-counterclockwise'));
  }

  // Add Contact Buttons
  buttons.push(`
    <div class="grid grid-cols-2 gap-2 mt-4">
      <button type="button" id="appt-btn-call" class="w-full h-11 rounded-xl bg-white border border-hairline text-ink-mute hover:text-ink text-[13px] font-bold flex items-center justify-center gap-2 transition-colors">
        <i class="bi bi-telephone"></i> Call
      </button>
      <button type="button" id="appt-btn-whatsapp" class="w-full h-11 rounded-xl bg-emerald-500 text-white hover:bg-emerald-600 text-[13px] font-bold flex items-center justify-center gap-2 transition-colors shadow-sm">
        <i class="bi bi-whatsapp"></i> WhatsApp
      </button>
    </div>
  `);

  actionsRoot.innerHTML = buttons.join('');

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
  const base = 'w-full h-11 rounded-xl text-[13px] font-bold transition-all flex items-center justify-center gap-2 shadow-sm';
  const styles = {
    primary: 'bg-accent hover:bg-accent-hover text-white',
    danger: 'bg-white hover:bg-red-50 text-red-500 border border-hairline hover:border-red-200',
    secondary: 'bg-white hover:bg-surface-hover text-ink border border-hairline'
  };
  return `<button type="button" data-action="${esc(action)}" class="${base} ${styles[kind]}"><i class="bi ${esc(icon)}"></i> ${esc(label)}</button>`;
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
    if (e.key === 'Escape' && !$('#appt-modal')?.classList.contains('hidden')) closeModal();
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
  if (action === 'move') { showMovePicker(); return; }
  if (action === 'cancel') { showCancelPicker(); return; }
  if (action === 'reopen') { await doReopen(); return; }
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
  let markedSeen = false;
  try {
    await updateStatus(state.appointment.id, 'seen', '');
    markedSeen = true;

    if (dueDate) {
      if (state.pendingFollowup) {
        await supersede(
          state.pendingFollowup.id,
          `Visited early on ${state.appointment.date}`,
          dueDate
        );
      }
      await createFromVisit(state.appointment, days, dueDate, {
        category,
        note: detailNote
      });
    }

    showToast('Marked seen', 'success');
    setTimeout(() => history.back(), 400);
  } catch (err) {
    console.error(err);
    showToast(
      markedSeen ? 'Marked seen, but follow-up could not be updated' : 'Could not complete',
      'error'
    );
    state.saving = false;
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
        dateISO: pickedDate,
        slot,
        excludeApptId: appt.id
      }).catch(() => ({ count: 0, conflict: null }))
    )
  );

  if (reqId !== slotRequestId) return;

  slotSelect.innerHTML = slots.map((s, i) => {
    const occ = occupancies[i];
    const isOriginal = s === appt.slot && pickedDate === appt.date;
    const label = occ.count > 0
      ? `${fmtSlot(s)} — Booked (${occ.conflict?.patientName || 'another'})`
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
      dateISO: newDate,
      slot: newSlot,
      excludeApptId: state.appointment.id
    });

    if (occ.count > 0) {
      const who = occ.conflict?.patientName || 'another patient';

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

    await rescheduleAppt(state.appointment.id, newDate, newSlot);
    invalidateOccupancy(state.clinicId, state.appointment.date);
    invalidateOccupancy(state.clinicId, newDate);
    showToast('Appointment moved', 'success');
    setTimeout(() => history.back(), 400);
  } catch (err) {
    console.error(err);
    showToast('Could not move', 'error');
    state.saving = false;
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
    await updateStatus(state.appointment.id, 'cancelled', reason);
    cancelled = true;
    invalidateOccupancy(state.clinicId, state.appointment.date);

    if (shouldScheduleNoShowCall && reminderDate) {
      await createFromVisit(state.appointment, null, reminderDate, {
        category: FOLLOWUP_CATEGORIES.NO_SHOW_CALL,
        note: reminderNote
      });
    }

    showToast(
      shouldScheduleNoShowCall ? 'Cancelled & no-show call added to Follow-ups' : 'Appointment cancelled',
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
    await updateStatus(state.appointment.id, 'booked', '');
    invalidateOccupancy(state.clinicId, state.appointment.date);
    showToast('Restored', 'success');
    setTimeout(() => history.back(), 400);
  } catch (err) {
    showToast('Could not update', 'error');
    state.saving = false;
  }
}

function renderError(msg) {
  const root = $('#appt-body');
  if (root) {
    root.innerHTML = `<div class="p-8 text-center text-[14px] text-ink-mute">${esc(msg)}</div>`;
  }
}