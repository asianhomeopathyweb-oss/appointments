// ============================================================
// Day view
// ============================================================

import { esc } from './lib/format.js';
import { me, isAdmin } from './lib/auth-guards.js';
import { getActiveClinicId, getActiveClinic } from './lib/clinic-context.js';
import { subscribeForDay, updateStatus, softDelete, reschedule as rescheduleAppt, updateAppointment } from './appointments.js';
import { createFromVisit, findPendingForPatient, supersede, FOLLOWUP_CATEGORIES } from './followups.js';
import { create as createCall, subscribeMergedPending, resolve as resolveCall, convertScheduledToVisit } from './calls.js';
import { searchByName } from './patients.js';
import { openBillingDrawer } from './lib/billing-drawer.js';
import { openWhatsApp } from './lib/whatsapp.js';
import { generateSlots, isDayOpen } from './slot-grid.js';
import { todayISO, addDays, fmtDate, fmtSlot, isToday, isoToDate, intervalToDate } from './date-utils.js';
import { showToast } from './lib/toast.js';
import { checkSlotOccupancy, invalidateOccupancy } from './booking-policy.js';
import { startInvoiceSync } from './lib/invoice-sync.js';
import { doc, updateDoc } from 'https://www.gstatic.com/firebasejs/10.12.2/firebase-firestore.js';
import { db } from './lib/firebase-init.js';

const state = {
  dateISO: todayISO(),
  clinicId: null,
  clinic: null,
  schedule: null,
  appointments: [],
  pendingCalls: { problem: [], scheduled: [] },
  unsubscribe: null,
  callsUnsubscribe: null,
  activeAppt: null,
  activeCall: null,
  billingAppt: null,
  pendingFollowup: null,
  qcPatient: null,
  cameFromFollowup: false,
  // Edit modal state
  editAppt: null,
  editPatient: null,
  editChanged: false,
  editSaving: false
};

const $ = (sel) => document.querySelector(sel);

export async function startDayView() {
  const m = me();
  if (!m) return;

  state.clinicId = getActiveClinicId();
  if (!state.clinicId) return;

  state.clinic = await getActiveClinic();
  state.schedule = await loadSchedule(state.clinicId);

  readQueryParams();
  wireNavButtons();
  wireDatePickers();
  wireRowModal();
  wireQuickCallModal();
  wireCallActionModal();
  wireBillingSync();
  wireBillingPromptModal();
  wireEditModal();

  renderHeader();
  renderGrid();
  subscribe();
  startCallsSubscription();
  startInvoiceSync(state.clinicId, () => state.appointments);
}

function readQueryParams() {
  const p = new URLSearchParams(location.search);
  const d = p.get('date');
  if (d) state.dateISO = d;
}

async function loadSchedule(clinicId) {
  const { doc, getDoc } = await import('https://www.gstatic.com/firebasejs/10.12.2/firebase-firestore.js');
  const { db } = await import('./lib/firebase-init.js');
  try {
    const snap = await getDoc(doc(db, 'clinicSchedule', clinicId));
    if (!snap.exists()) return null;
    return snap.data();
  } catch { return null; }
}

function renderHeader() {
  const dateEl = $('#day-date');
  const subEl = $('#day-sub');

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

      const cls = isSelected
        ? 'bg-ink text-white shadow-md'
        : isTodayDate
          ? 'bg-accent-soft text-accent'
          : 'bg-transparent text-ink-mute hover:bg-surface-hover hover:text-ink';

      return `
        <button type="button" data-day="${iso}"
          class="flex-1 flex flex-col items-center justify-center min-w-[55px] md:min-w-[60px] h-[52px] md:h-[56px] rounded-xl transition-all ${cls}">
          <span class="text-[9px] font-bold tracking-widest uppercase opacity-70">${dayName}</span>
          <span class="text-[15px] md:text-[16px] font-bold tnum leading-none mt-1">${dayNum}</span>
        </button>`;
    }).join('');

    strip.querySelectorAll('[data-day]').forEach(el => {
      el.addEventListener('click', () => goDate(el.getAttribute('data-day')));
    });

    const selectedEl = strip.querySelector('.bg-ink');
    if (selectedEl) {
      selectedEl.scrollIntoView({ behavior: 'smooth', block: 'nearest', inline: 'center' });
    }
  }
}

function renderGrid() {
  const tableRoot = $('#day-grid');
  const mobileRoot = $('#day-mobile-list');
  if (!tableRoot || !mobileRoot) return;

  if (!state.schedule) {
    tableRoot.innerHTML = `<tr><td colspan="5" class="p-10 text-center text-ink-mute">No schedule set up.</td></tr>`;
    mobileRoot.innerHTML = `<div class="p-10 text-center text-ink-mute">No schedule set up.</div>`;
    return;
  }

  if (!isDayOpen(state.schedule, state.dateISO)) {
    tableRoot.innerHTML = `<tr><td colspan="5" class="p-10 text-center text-ink-mute">Clinic is closed on this day.</td></tr>`;
    mobileRoot.innerHTML = `<div class="p-10 text-center text-ink-mute">Clinic is closed on this day.</div>`;
    return;
  }

  const slots = generateSlots(state.schedule);
  const grouped = groupBySlot(state.appointments);
  const userIsAdmin = isAdmin();

  let tableHtml = '';
  let mobileHtml = '';

  slots.forEach(slot => {
    const appts = grouped[slot] || [];

    if (appts.length === 0) {
      tableHtml += `
        <tr class="hover:bg-surface-hover/30 transition-colors group cursor-pointer" data-empty-slot="${slot}">
          <td class="px-4 md:px-6 py-3 md:py-4 text-[13px] md:text-[14px] font-bold text-ink whitespace-nowrap">${fmtSlot(slot)}</td>
          <td colspan="4" class="px-4 md:px-6 py-3 md:py-4 text-[13px] md:text-[14px] text-ink-faint italic group-hover:text-accent">Click to book...</td>
        </tr>`;

      mobileHtml += `
        <div class="flex items-center gap-3 px-4 py-3 hover:bg-surface-hover/30 transition-colors cursor-pointer border-b border-hairline last:border-0" data-empty-slot="${slot}">
          <div class="w-[60px] shrink-0 text-[13px] font-bold text-ink whitespace-nowrap">${fmtSlot(slot)}</div>
          <div class="flex-1 text-[13px] text-ink-faint italic">Click to book...</div>
        </div>`;
    } else {
      appts.forEach(a => {
        const status = a.status || 'booked';
        const isSeen = status === 'seen';
        const isCancelled = status === 'cancelled';
        const hasInvoice = a.notes && (a.notes.includes('Invoice:') || a.notes.includes('[No Bill]'));

        let statusBadge = '';
        if (isCancelled) {
          statusBadge = `<span class="text-[11px] md:text-[13px] font-bold text-red-500 uppercase">Cancelled</span>`;
        } else if (isSeen) {
          statusBadge = hasInvoice
            ? `<span class="text-[11px] md:text-[13px] font-bold text-emerald-600 uppercase">Completed</span>`
            : `<span class="text-[11px] md:text-[13px] font-bold text-orange-500 uppercase flex items-center gap-1"><i class="bi bi-exclamation-circle-fill"></i> Unpaid</span>`;
        } else {
          const cancelBtn = `<button data-action="cancel" data-id="${a.id}" class="h-7 px-2.5 rounded-lg bg-red-50 hover:bg-red-100 text-red-700 text-[10px] font-bold flex items-center gap-1 transition-colors whitespace-nowrap">
            <i class="bi bi-x-circle-fill"></i> Cancel
          </button>`;
          const deleteBtn = userIsAdmin
            ? `<button data-action="delete" data-id="${a.id}" class="h-7 px-2.5 rounded-lg bg-red-50 hover:bg-red-100 text-red-700 text-[10px] font-bold flex items-center gap-1 transition-colors whitespace-nowrap">
                 <i class="bi bi-trash-fill"></i> Delete
               </button>`
            : '';

          statusBadge = `
            <div class="hidden md:flex flex-nowrap gap-1.5 justify-end">
               <button data-action="edit" data-id="${a.id}" class="h-7 px-2.5 rounded-lg bg-surface-hover hover:bg-hairline text-ink-mute text-[10px] font-bold flex items-center gap-1 transition-colors whitespace-nowrap">
                 <i class="bi bi-pencil-square"></i> Edit
               </button>
               <button data-action="seen" data-id="${a.id}" class="h-7 px-2.5 rounded-lg bg-emerald-50 hover:bg-emerald-100 text-emerald-700 text-[10px] font-bold flex items-center gap-1 transition-colors whitespace-nowrap">
                 <i class="bi bi-check-circle-fill"></i> Complete
               </button>
               <button data-action="reschedule" data-id="${a.id}" class="h-7 px-2.5 rounded-lg bg-orange-50 hover:bg-orange-100 text-orange-700 text-[10px] font-bold flex items-center gap-1 transition-colors whitespace-nowrap">
                 <i class="bi bi-clock-fill"></i> Reschedule
               </button>
               ${cancelBtn}
               ${deleteBtn}
            </div>`;
        }

        tableHtml += `
          <tr class="hover:bg-surface-hover/30 transition-colors border-b border-hairline cursor-pointer group" data-appt-id="${a.id}">
            <td class="px-4 md:px-6 py-2.5 md:py-3 whitespace-nowrap text-[13px] font-bold text-ink ${isCancelled ? 'opacity-50' : ''}">
              ${fmtSlot(slot)} – ${fmtSlot(addSlot(slot, state.schedule.slotMinutes, a.durationSlots || 1))}
            </td>
            <td class="hidden md:table-cell px-2 py-3 whitespace-nowrap">
              <div class="flex gap-1 ${isCancelled ? 'opacity-50' : ''}">
                <span class="px-2 py-0.5 rounded bg-blue-500 text-white text-[9px] font-bold uppercase tracking-wider">${a.type === 'new' ? 'New' : 'F/U'}</span>
                <span class="px-2 py-0.5 rounded bg-pink-500 text-white text-[9px] font-bold uppercase tracking-wider">${a.mode || 'Visit'}</span>
              </div>
            </td>
            <td class="px-4 md:px-6 py-2.5 md:py-3 text-[14px] font-bold text-ink group-hover:text-accent transition-colors ${isCancelled ? 'opacity-50 line-through' : ''}">
              ${esc(a.patientName)}
            </td>
            <td class="hidden md:table-cell px-4 py-3 text-[13px] text-ink-mute whitespace-nowrap ${isCancelled ? 'opacity-50' : ''}">
              ${esc(a.patientPhone || '—')}
            </td>
            <td class="px-4 md:px-6 py-2.5 md:py-3 text-right">
               ${statusBadge}
            </td>
          </tr>`;

        mobileHtml += `
          <div class="flex items-center gap-3 px-4 py-3 hover:bg-surface-hover/30 transition-colors cursor-pointer group border-b border-hairline last:border-0 ${isSeen && hasInvoice ? 'opacity-50 grayscale' : ''}" data-appt-id="${a.id}">
            <div class="w-[60px] shrink-0 text-[13px] font-bold text-ink whitespace-nowrap ${isCancelled ? 'opacity-50' : ''}">
              ${fmtSlot(slot)}
            </div>
            <div class="flex-1 min-w-0 text-[13.5px] font-bold text-ink group-hover:text-accent transition-colors truncate ${isCancelled ? 'opacity-50 line-through' : ''}">
              ${esc(a.patientName)}
            </div>
            <div class="shrink-0 flex items-center gap-1">
               ${isCancelled
                 ? `<button data-action="rebook" data-id="${a.id}" class="px-2 py-1 rounded bg-red-500 text-white text-[9px] font-bold uppercase tracking-wider shadow-sm hover:bg-red-600 transition-colors">Re-book</button>`
                 : isSeen
                   ? (hasInvoice
                       ? `<span class="px-2 py-1 rounded bg-emerald-100 text-emerald-700 text-[9px] font-bold uppercase tracking-wider flex items-center gap-1"><i class="bi bi-check-circle-fill"></i> Done</span>`
                       : `<span class="px-2 py-1 rounded bg-orange-100 text-orange-700 text-[9px] font-bold uppercase tracking-wider flex items-center gap-1"><i class="bi bi-exclamation-circle-fill"></i> Unpaid</span>`)
                   : `<span class="px-1.5 py-0.5 rounded bg-blue-500 text-white text-[9px] font-bold uppercase tracking-wider">${a.type === 'new' ? 'N' : 'F'}</span>
                      <span class="px-1.5 py-0.5 rounded bg-pink-500 text-white text-[9px] font-bold uppercase tracking-wider">${a.mode === 'call' ? 'C' : 'V'}</span>`}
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
        onEmptySlotClick(el.getAttribute('data-empty-slot'));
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
    const cleanNotes = existingNotes.replace(/Invoice:\s*\S+/g, '').trim();
    const newNotes = (cleanNotes + ` Invoice: ${invoiceId}`).trim();

    try {
      await updateDoc(doc(db, 'appointments', appointmentId), {
        notes: newNotes
      });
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
    openBillingDrawer(appt.patientId, appt.id);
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
    state.clinicId,
    (merged) => {
      state.pendingCalls = merged;
      renderCallsPanel();
    },
    (err) => {
      console.error('[day-view] calls subscription failed', err);
    }
  );
}

function stopCallsSubscription() {
  if (state.callsUnsubscribe) {
    try { state.callsUnsubscribe(); } catch {}
    state.callsUnsubscribe = null;
  }
}

async function loadCallsPanel() {
  // no-op
}

function renderCallsPanel() {
  const root = $('#day-calls-list');
  const countEl = $('#calls-panel-count');
  if (!root) return;

  const problem = state.pendingCalls.problem || [];
  const scheduled = state.pendingCalls.scheduled || [];
  const total = problem.length + scheduled.length;

  if (countEl) {
    countEl.textContent = total;
    if (total > 0) countEl.classList.remove('hidden');
    else countEl.classList.add('hidden');
  }

  if (total === 0) {
    root.innerHTML = `<div class="p-8 text-center text-ink-faint text-[13px]">No pending calls.</div>`;
    return;
  }

  const html = [];

  if (scheduled.length > 0) {
    html.push(`
      <div class="px-4 py-2 bg-blue-50 border-b border-blue-100 sticky top-0 z-10">
        <div class="text-[10px] font-bold tracking-widest uppercase text-blue-700 flex items-center gap-1.5">
          <i class="bi bi-telephone-fill"></i> Scheduled Calls · ${scheduled.length}
        </div>
      </div>
    `);
    scheduled.forEach(c => {
      html.push(renderCallRow(c, 'scheduled'));
    });
  }

  if (problem.length > 0) {
    html.push(`
      <div class="px-4 py-2 bg-pink-50 border-b border-pink-100 sticky top-0 z-10">
        <div class="text-[10px] font-bold tracking-widest uppercase text-pink-700 flex items-center gap-1.5">
          <i class="bi bi-exclamation-triangle-fill"></i> Problem Calls · ${problem.length}
        </div>
      </div>
    `);
    problem.forEach(c => {
      html.push(renderCallRow(c, 'problem'));
    });
  }

  root.innerHTML = html.join('');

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

  const leftBorder = isProblem ? 'border-l-[3px] border-l-pink-400' : 'border-l-[3px] border-l-blue-400';
  const badgeCls = isProblem ? 'bg-pink-100 text-pink-700' : 'bg-blue-100 text-blue-700';
  const badgeLabel = isProblem ? 'P' : 'S';

  return `
    <div class="flex items-start gap-3 px-4 py-3 ${leftBorder} hover:bg-surface-hover cursor-pointer transition-colors border-b border-hairline/50 last:border-b-0" data-call-id="${c.id}" data-type="${type}">
      <div class="w-[50px] shrink-0 pt-0.5">
        <div class="text-[12px] font-bold text-ink tnum">${timeStr}</div>
        <div class="text-[10px] text-ink-faint tnum">${dateStr}</div>
      </div>
      <div class="flex-1 min-w-0">
        <div class="text-[13.5px] font-bold text-ink truncate">${esc(c.patientName)}</div>
        <div class="text-[11px] text-ink-mute truncate">${esc(subtitle)}</div>
      </div>
      <div class="shrink-0">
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
  $('#ca-type').className = `px-2 py-0.5 rounded text-white text-[9px] font-bold uppercase ${isProblem ? 'bg-pink-500' : 'bg-blue-500'}`;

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
    try {
      if (call._type === 'problem') {
        await resolveCall(call.id, 'completed', 'Marked from Day View');
        showToast('Call resolved', 'success');
      } else {
        await updateStatus(call.id, 'seen', '');
        try { invalidateOccupancy(state.clinicId, call.date); } catch {}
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

    if (call._type === 'scheduled') {
      try {
        await convertScheduledToVisit(call.id);
        showToast('Converted to visit', 'success');
        closeCallActionModal();
      } catch (err) {
        console.error('[day-view] convert scheduled failed', err);
        showToast('Could not convert', 'error');
      }
      return;
    }

    try {
      await resolveCall(call.id, 'add_to_appointment', 'Converted to appointment');
    } catch (err) {
      console.error('[day-view] resolve before convert failed', err);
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

    location.href = `/book?${params.toString()}`;
  });

  $('#ca-btn-cancel')?.addEventListener('click', async () => {
    if (!state.activeCall) return;
    const call = state.activeCall;

    if (call._type === 'problem') {
      if (!confirm('Dismiss this problem call?')) return;
      try {
        await resolveCall(call.id, 'completed', 'Dismissed from Day View');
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
      await updateStatus(call.id, 'cancelled', reason);
      try { invalidateOccupancy(state.clinicId, call.date); } catch {}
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
    if (q.length < 2) { resultsEl.innerHTML = ''; return; }
    timer = setTimeout(async () => {
      const byName = await searchByName(state.clinicId, q, 5);
      if (byName.length > 0) {
        resultsEl.innerHTML = byName.map(p => `
          <div data-pid="${p.id}" data-pname="${esc(p.name)}" data-pphone="${esc(p.phone || '')}" class="px-3 py-2 hover:bg-surface-hover cursor-pointer border-b border-hairline last:border-0 text-[13px]">
            <div class="font-bold text-ink">${esc(p.name)}</div>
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

    saveBtn.disabled = true;
    saveBtn.textContent = 'Saving...';

    try {
      await createCall({
        clinicId: state.clinicId,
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
    location.href = `/book?date=${encodeURIComponent(state.dateISO)}&slot=${encodeURIComponent(appt.slot)}`;
    return;
  }

  if (action === 'edit') {
    openEditModal(appt);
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
    return;
  }

  if (action === 'delete') {
    if (!isAdmin()) {
      showToast('Only admin can delete appointments', 'error');
      return;
    }
    if (!confirm('Are you sure you want to delete this appointment?')) return;
    try {
      await softDelete(id);
      invalidateOccupancy(state.clinicId, appt.date);
      showToast('Appointment deleted', 'success');
    } catch (err) {
      showToast('Failed to delete', 'error');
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
  state.unsubscribe = subscribeForDay(
    state.clinicId,
    state.dateISO,
    (rows) => {
      state.appointments = rows;
      renderHeader();
      renderGrid();
    },
    (err) => console.error(err)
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
}

function onEmptySlotClick(slot) {
  location.href = `/book?date=${encodeURIComponent(state.dateISO)}&slot=${encodeURIComponent(slot)}`;
}

// ============================================================
// ROW ACTION MODAL
// ============================================================

function resetFollowupPanel() {
  const dateIn = $('#ra-fu-date');
  const intIn = $('#ra-fu-interval');
  const note = $('#ra-followup-note');
  if (dateIn) dateIn.value = '';
  if (intIn) intIn.value = '';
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
    state.pendingFollowup = await findPendingForPatient(state.clinicId, appt.patientId);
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

  const status = appt.status || 'booked';
  const isSeen = status === 'seen';
  const isCancelled = status === 'cancelled';
  const hasInvoice = appt.notes && (appt.notes.includes('Invoice:') || appt.notes.includes('[No Bill]'));

  $('#ra-name').textContent = appt.patientName || 'Patient';
  $('#ra-time').textContent = `${fmtSlot(appt.slot)} - ${fmtSlot(addSlot(appt.slot, state.schedule.slotMinutes, appt.durationSlots || 1))}`;
  $('#ra-type').textContent = appt.type === 'new' ? 'New' : 'Followup';
  $('#ra-mode').textContent = appt.mode || 'Visit';

  const btnComplete = $('#ra-btn-complete');
  const btnReschedule = $('#ra-btn-reschedule');
  const btnCancel = $('#ra-btn-cancel');
  const btnBill = $('#ra-btn-bill');
  const btnNoBill = $('#ra-btn-no-bill');
  const btnEdit = $('#ra-btn-edit');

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

  if (btnEdit) {
    if (notYet) {
      btnEdit.disabled = false;
      btnEdit.classList.remove('hidden', 'opacity-40');
    } else {
      btnEdit.disabled = true;
      btnEdit.classList.add('hidden');
    }
  }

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
  await updateStatus(appt.id, 'cancelled', reason);
  invalidateOccupancy(state.clinicId, appt.date);

  if (reason === 'no_show' && addReminder && reminderDate) {
    const cleanNote = (reminderNote || '').trim() || `No show on ${fmtDate(appt.date)} — call to follow up`;
    await createFromVisit(appt, null, reminderDate, {
      category: FOLLOWUP_CATEGORIES.NO_SHOW_CALL,
      note: cleanNote
    });
  }

  showToast('Appointment cancelled', 'success');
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

  $('#ra-btn-edit')?.addEventListener('click', () => {
    const appt = state.activeAppt;
    if (!appt) return;
    closeRowModal();
    openEditModal(appt);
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
    openBillingDrawer(appt.patientId, appt.id);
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

  // NEW: Contact buttons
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

    const pickedDate = $('#ra-fu-date').value;
    const pickedInterval = $('#ra-fu-interval').value;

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

    try {
      await updateStatus(appt.id, 'seen', '');
      invalidateOccupancy(state.clinicId, appt.date);

      if (dueDate) {
        if (state.pendingFollowup) {
          await supersede(
            state.pendingFollowup.id,
            `Visited early on ${appt.date}`,
            dueDate
          );
        }
        await createFromVisit(appt, days || null, dueDate);
      }

      const hasInvoice = appt.notes && (appt.notes.includes('Invoice:') || appt.notes.includes('[No Bill]'));

      closeRowModal();

      if (!hasInvoice) {
        openBillingPrompt(appt);
      } else {
        showToast('Marked as complete', 'success');
      }
    } catch (err) {
      console.error('[day-view] complete failed', err);
      showToast('Could not complete', 'error');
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

    const newDate = $('#ra-res-date').value;
    const newSlot = $('#ra-res-slot').value;
    if (!newDate || !newSlot) { showToast('Pick date and slot', 'error'); return; }

    try {
      const occ = await checkSlotOccupancy({
        clinicId: state.clinicId,
        dateISO: newDate,
        slot: newSlot,
        excludeApptId: appt.id
      });

      if (occ.count > 0) {
        const who = occ.conflict?.patientName || 'another patient';
        const proceed = confirm(
          `This slot already has ${occ.count} booking${occ.count > 1 ? 's' : ''} (${who}). Move anyway?`
        );
        if (!proceed) return;
      }

      await rescheduleAppt(appt.id, newDate, newSlot);

      try { invalidateOccupancy(state.clinicId, appt.date); } catch {}
      try { invalidateOccupancy(state.clinicId, newDate); } catch {}

      showToast('Appointment moved', 'success');
      closeRowModal();
    } catch (err) {
      console.error('[day-view] reschedule failed', err?.code || '', err?.message || err);
      showToast('Could not move', 'error');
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

  if (!state.schedule) {
    showToast('Could not load schedule', 'error');
    return;
  }

  const dateInput = $('#ra-res-date');
  const slotSelect = $('#ra-res-slot');
  if (!dateInput || !slotSelect) return;

  if (!dateInput.value) dateInput.value = appt.date;

  const pickedDate = dateInput.value || appt.date;
  const slots = generateSlots(state.schedule);

  slotSelect.innerHTML = `<option value="">Loading slots…</option>`;

  const occupancies = await Promise.all(
    slots.map(slot =>
      checkSlotOccupancy({
        clinicId: state.clinicId,
        dateISO: pickedDate,
        slot,
        excludeApptId: appt.id
      }).catch(() => ({ count: 0, conflict: null }))
    )
  );

  slotSelect.innerHTML = slots.map((s, i) => {
    const occ = occupancies[i];
    const isOriginal = s === appt.slot && pickedDate === appt.date;
    const label = occ.count > 0
      ? `${fmtSlot(s)} — Booked (${occ.conflict?.patientName || 'another'})`
      : `${fmtSlot(s)} — Free`;
    return `<option value="${s}" ${isOriginal ? 'selected' : ''}>${esc(label)}</option>`;
  }).join('');
}

// ============================================================
// EDIT APPOINTMENT MODAL
// ============================================================

function openEditModal(appt) {
  state.editAppt = appt;
  state.editPatient = { id: appt.patientId, name: appt.patientName, phone: appt.patientPhone || '' };
  state.editChanged = false;
  state.editSaving = false;

  $('#ea-patient').value = appt.patientName || '';
  $('#ea-patient-results').innerHTML = '';
  $('#ea-patient-results').classList.add('hidden');

  $('#ea-date').value = appt.date || state.dateISO;

  const typeSel = $('#ea-type');
  if (typeSel) typeSel.value = (appt.type === 'new' ? 'new' : 'followup');

  const modeSel = $('#ea-mode');
  if (modeSel) modeSel.value = (appt.mode === 'call' ? 'call' : 'visit');

  const durSel = $('#ea-duration');
  if (durSel) durSel.value = String(appt.durationSlots || 1);

  updateEditSaveState();
  populateEditSlots(appt);

  $('#ea-backdrop').classList.remove('hidden');
  $('#ea-modal').classList.remove('hidden');
  $('#ea-modal').classList.add('flex');

  setTimeout(() => $('#ea-patient').focus(), 150);
}

function closeEditModal() {
  $('#ea-backdrop').classList.add('hidden');
  $('#ea-modal').classList.add('hidden');
  $('#ea-modal').classList.remove('flex');
  state.editAppt = null;
  state.editPatient = null;
  state.editChanged = false;
  state.editSaving = false;
}

async function populateEditSlots(appt) {
  if (!state.schedule) return;
  const dateInput = $('#ea-date');
  const slotSelect = $('#ea-slot');
  if (!dateInput || !slotSelect) return;

  const pickedDate = dateInput.value || appt.date;
  const slots = generateSlots(state.schedule);

  slotSelect.innerHTML = `<option value="">Loading slots…</option>`;

  const occupancies = await Promise.all(
    slots.map(slot =>
      checkSlotOccupancy({
        clinicId: state.clinicId,
        dateISO: pickedDate,
        slot,
        excludeApptId: appt.id
      }).catch(() => ({ count: 0, conflict: null }))
    )
  );

  slotSelect.innerHTML = slots.map((s, i) => {
    const occ = occupancies[i];
    const isOriginal = s === appt.slot && pickedDate === appt.date;
    const label = occ.count > 0
      ? `${fmtSlot(s)} — Booked (${occ.conflict?.patientName || 'another'})`
      : `${fmtSlot(s)} — Free`;
    return `<option value="${s}" ${isOriginal ? 'selected' : ''}>${esc(label)}</option>`;
  }).join('');

  updateEditSaveState();
}

function updateEditSaveState() {
  const saveBtn = $('#ea-save');
  if (!saveBtn || !state.editAppt) return;

  const orig = state.editAppt;
  const pickedPatient = state.editPatient || { id: orig.patientId };
  const pickedDate = $('#ea-date').value;
  const pickedSlot = $('#ea-slot').value;
  const pickedType = $('#ea-type').value;
  const pickedMode = $('#ea-mode').value;
  const pickedDuration = Number($('#ea-duration').value);

  const origDuration = orig.durationSlots || 1;

  const changed =
    pickedPatient.id !== orig.patientId ||
    pickedDate !== orig.date ||
    pickedSlot !== orig.slot ||
    pickedType !== (orig.type === 'new' ? 'new' : 'followup') ||
    pickedMode !== (orig.mode === 'call' ? 'call' : 'visit') ||
    pickedDuration !== origDuration;

  state.editChanged = changed;

  const valid = !!pickedPatient.id && !!pickedSlot && !!pickedDate;

  saveBtn.disabled = !(changed && valid && !state.editSaving);
}

async function handleEditSave() {
  if (state.editSaving) return;
  if (!state.editAppt) return;
  if (!state.editPatient) return;

  const appt = state.editAppt;
  const pickedDate = $('#ea-date').value;
  const pickedSlot = $('#ea-slot').value;
  if (!pickedDate || !pickedSlot) {
    showToast('Pick date and slot', 'error');
    return;
  }

  const dateChanged = pickedDate !== appt.date;
  const slotChanged = pickedSlot !== appt.slot;

  if (dateChanged || slotChanged) {
    try {
      const occ = await checkSlotOccupancy({
        clinicId: state.clinicId,
        dateISO: pickedDate,
        slot: pickedSlot,
        excludeApptId: appt.id
      });

      if (occ.count > 0) {
        const who = occ.conflict?.patientName || 'another patient';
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
  const origText = saveBtn.textContent;
  saveBtn.textContent = 'Saving...';
  saveBtn.disabled = true;

  try {
    const changes = {
      patientId: state.editPatient.id,
      patientName: state.editPatient.name,
      patientPhone: state.editPatient.phone || '',
      date: pickedDate,
      slot: pickedSlot,
      type: $('#ea-type').value,
      mode: $('#ea-mode').value,
      durationSlots: Number($('#ea-duration').value)
    };

    await updateAppointment(appt.id, changes);

    try { invalidateOccupancy(state.clinicId, appt.date); } catch {}
    if (dateChanged) {
      try { invalidateOccupancy(state.clinicId, pickedDate); } catch {}
    }

    showToast('Appointment updated', 'success');
    closeEditModal();
  } catch (err) {
    console.error('[edit] save failed', err);
    showToast(err.message || 'Could not save changes', 'error');
    state.editSaving = false;
    saveBtn.textContent = origText;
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
      resultsEl.innerHTML = '';
      resultsEl.classList.add('hidden');
      return;
    }

    timer = setTimeout(async () => {
      try {
        const matches = await searchByName(state.clinicId, q, 8);
        if (matches.length === 0) {
          resultsEl.innerHTML = `<div class="px-3 py-2 text-[12px] text-ink-faint">No matches.</div>`;
          resultsEl.classList.remove('hidden');
          return;
        }
        resultsEl.innerHTML = matches.map(p => `
          <div data-pid="${esc(p.id)}" data-pname="${esc(p.name)}" data-pphone="${esc(p.phone || '')}" class="px-3 py-2 hover:bg-surface-hover cursor-pointer border-b border-hairline last:border-0">
            <div class="text-[13px] font-bold text-ink">${esc(p.name)}</div>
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
    patientIn.value = state.editPatient.name;
    resultsEl.innerHTML = '';
    resultsEl.classList.add('hidden');
    updateEditSaveState();
  });

  const dateIn = $('#ea-date');
  dateIn?.addEventListener('click', () => {
    try { dateIn.showPicker && dateIn.showPicker(); } catch {}
  });
  dateIn?.addEventListener('change', () => {
    if (state.editAppt) populateEditSlots(state.editAppt);
    updateEditSaveState();
  });

  ['#ea-slot', '#ea-type', '#ea-mode', '#ea-duration'].forEach(sel => {
    $(sel)?.addEventListener('change', updateEditSaveState);
  });

  $('#ea-save')?.addEventListener('click', handleEditSave);
}