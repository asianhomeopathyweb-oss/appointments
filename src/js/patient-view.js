// ============================================================
// Patient view
// ============================================================

import { esc } from './lib/format.js';
import { me, isAdmin } from './lib/auth-guards.js';
import { getActiveClinicId, getSharedPatientClinicIds, clinicName, clinicCode, clinicBadgeHtml } from './lib/clinic-context.js';
import { get as getPatient, fetchAll as fetchAllPatients, updatePatient, mergePatients, deletePatient, checkPatientReferences } from './patients.js';
import { listForPatient as listApptsForPatient } from './appointments.js';
import { listForPatient as listFollowupsForPatient, FOLLOWUP_CATEGORIES } from './followups.js';
import { openBillingDrawer } from './lib/billing-drawer.js';
import { todayISO, fmtDate, fmtSlot } from './date-utils.js';
import { createReferralController, normalizeAgeForSave } from './lib/patient-details.js';
import {
  normalizeCourierAddressList,
  buildDefaultDraft,
  upsertCourierAddress,
  setDefaultCourierAddress,
  removeCourierAddress,
  formatCourierCopyText
} from './lib/courier-addresses.js';
import { showToast } from './lib/toast.js';
import { openWhatsApp } from './lib/whatsapp.js';

const $ = (sel) => document.querySelector(sel);

const state = {
  patientId: null,
  clinicId: null,
  sharedClinicIds: [],
  patient: null,
  appointments: [],
  followups: [],
  allPatients: [],      // for merge search
  mergeAbsorb: null,
  mergeCandidates: [],
  merging: false,
  deleting: false,
  loading: true,
  saving: false,
  savingCourier: false
};

const epReferralCtrl = createReferralController('ep', {
  getClinicId: () => state.clinicId,
  getExcludePatientId: () => state.patientId
});

// ---------- entry ----------
export async function startPatientView() {
  const m = me();
  if (!m) return;

  state.clinicId = getActiveClinicId();
  state.sharedClinicIds = getSharedPatientClinicIds(state.clinicId);
  state.patientId = new URLSearchParams(location.search).get('id');
  if (!state.patientId) { renderError('No patient specified.'); return; }

  try {
    state.patient = await getPatient(state.patientId);
  } catch (err) {
    renderError('Could not load patient.');
    return;
  }
  if (!state.patient || state.patient.deleted === true) {
    renderError('Patient not found.');
    return;
  }

  renderHeader();
  renderCourierAddresses();
  await loadHistory();
  renderSections();
  wireCourierModal();
  wireEditModal();
  wireAdminActions();
  wireMergeModal();
  wireDeleteModal();
}

// ---------- data ----------
async function loadHistory() {
  state.loading = true;
  try {
    const [appts, fus] = await Promise.all([
      listApptsForPatient(state.sharedClinicIds, state.patientId),
      listFollowupsForPatient(state.sharedClinicIds, state.patientId)
    ]);
    state.appointments = appts || [];
    state.followups = fus || [];
  } catch (err) {
    state.appointments = [];
    state.followups = [];
  } finally {
    state.loading = false;
  }
}

// ---------- render: header ----------
function renderHeader() {
  const p = state.patient;
  setText('#pt-name', p.name || 'Patient');
  setText('#pt-phone', p.phone || '');

  const clinicEl = $('#pt-clinic');
  if (clinicEl && state.sharedClinicIds.length > 1 && p.clinicId) {
    clinicEl.outerHTML = `<span id="pt-clinic">${clinicBadgeHtml(p.clinicId, { compact: true })}</span>`;
  }

  const metaEl = $('#pt-meta');
  if (metaEl) {
    const metaParts = [];
    if (p.age !== null && p.age !== undefined && p.age !== '') metaParts.push(`${p.age} yrs`);
    if (p.sex) metaParts.push(p.sex);
    if (p.address) metaParts.push(p.address);
    if (p.referral) {
      metaParts.push(
        p.referral === 'Referral' && p.referredByPatientName
          ? `Ref: ${p.referredByPatientName}`
          : p.referral
      );
    }
    if (metaParts.length > 0) {
      metaEl.textContent = metaParts.join(' · ');
      metaEl.classList.remove('hidden');
    } else {
      metaEl.classList.add('hidden');
    }
  }

  const bookBtn = $('#pt-book');
  if (bookBtn) bookBtn.addEventListener('click', () => {
    location.href = `/book?patientId=${encodeURIComponent(state.patientId)}`;
  });

  const billBtn = $('#pt-bill');
  if (billBtn) billBtn.addEventListener('click', () => {
    openBillingDrawer(state.patientId, null, 'invoice', state.clinicId);
  });

  const callBtn = $('#pt-call');
  if (callBtn) callBtn.addEventListener('click', () => {
    const phone = state.patient.phone;
    if (!phone) { showToast('No phone on file', 'error'); return; }
    if (/Mobi|Android|iPhone/i.test(navigator.userAgent)) {
      location.href = 'tel:' + phone;
    } else {
      navigator.clipboard.writeText(phone).then(() => showToast('Copied: ' + phone)).catch(() => showToast(phone));
    }
  });

  const waBtn = $('#pt-whatsapp');
  if (waBtn) waBtn.addEventListener('click', () => {
    openWhatsApp({
      name: state.patient.name,
      phone: state.patient.phone
    });
  });
}

// ---------- render: courier addresses (shown only if available) ----------
function renderCourierAddresses() {
  const card = $('#pt-courier-card');
  const listEl = $('#pt-courier-list');
  const countEl = $('#pt-courier-count');
  if (!card || !listEl) return;

  const addresses = normalizeCourierAddressList(state.patient?.courierAddresses);
  if (addresses.length === 0) {
    card.classList.add('hidden');
    listEl.innerHTML = '';
    return;
  }

  card.classList.remove('hidden');
  if (countEl) countEl.textContent = String(addresses.length);

  listEl.innerHTML = addresses.map((addr) => `
    <div class="p-4 md:px-6 flex flex-col sm:flex-row sm:items-start justify-between gap-3 hover:bg-surface-hover/40 transition-colors">
      <div class="min-w-0 flex-1 space-y-1">
        <div class="flex flex-wrap items-center gap-2">
          <span class="text-[14px] font-bold text-ink">${esc(addr.name || state.patient.name || 'Recipient')}</span>
          ${addr.isDefault ? `<span class="text-[10px] font-bold uppercase tracking-wider text-accent bg-accent-soft px-2 py-0.5 rounded-full">Primary</span>` : ''}
          ${addr.phone ? `<span class="text-[12px] text-ink-mute tnum"><i class="bi bi-telephone text-[11px] mr-1"></i>${esc(addr.phone)}</span>` : ''}
        </div>
        <div class="text-[13px] text-ink-mute whitespace-pre-line break-words leading-snug">${esc(addr.fullAddress)}</div>
        ${addr.pincode ? `<div class="text-[12px] font-semibold text-ink tnum">Pincode: ${esc(addr.pincode)}</div>` : ''}
      </div>

      <div class="flex items-center gap-2 shrink-0 pt-1 sm:pt-0">
        <button type="button" data-ca-copy="${esc(addr.id)}"
          class="flex-1 sm:flex-initial h-9 px-3 rounded-xl bg-accent-soft hover:bg-accent text-accent hover:text-white text-[12px] font-bold transition-colors flex items-center justify-center gap-1.5">
          <i class="bi bi-clipboard"></i> Copy
        </button>
        ${!addr.isDefault ? `
          <button type="button" data-ca-default="${esc(addr.id)}" title="Make primary"
            class="h-9 px-2.5 rounded-xl bg-white hover:bg-surface-hover border border-hairline text-[11.5px] font-semibold text-ink-mute hover:text-ink transition-colors">
            Set Primary
          </button>
        ` : ''}
        <button type="button" data-ca-edit="${esc(addr.id)}" aria-label="Edit address" title="Edit"
          class="w-9 h-9 grid place-items-center rounded-xl bg-white hover:bg-surface-hover border border-hairline text-ink-mute hover:text-ink transition-colors">
          <i class="bi bi-pencil text-[13px]"></i>
        </button>
        <button type="button" data-ca-del="${esc(addr.id)}" aria-label="Remove address" title="Remove"
          class="w-9 h-9 grid place-items-center rounded-xl bg-white hover:bg-red-50 border border-hairline text-ink-mute hover:text-red-600 transition-colors">
          <i class="bi bi-trash text-[13px]"></i>
        </button>
      </div>
    </div>
  `).join('');

  listEl.querySelectorAll('[data-ca-copy]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const id = btn.getAttribute('data-ca-copy');
      const found = addresses.find((x) => x.id === id);
      if (!found) return;
      const text = formatCourierCopyText(found);
      navigator.clipboard.writeText(text)
        .then(() => showToast('Courier address copied'))
        .catch(() => showToast('Could not copy address', 'error'));
    });
  });

  listEl.querySelectorAll('[data-ca-default]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const id = btn.getAttribute('data-ca-default');
      if (!id || state.savingCourier) return;
      const nextList = setDefaultCourierAddress(state.patient.courierAddresses, id);
      await persistCourierAddresses(nextList, 'Primary courier address updated');
    });
  });

  listEl.querySelectorAll('[data-ca-edit]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const id = btn.getAttribute('data-ca-edit');
      const found = addresses.find((x) => x.id === id);
      if (found) openCourierModal(found);
    });
  });

  listEl.querySelectorAll('[data-ca-del]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const id = btn.getAttribute('data-ca-del');
      if (!id || state.savingCourier) return;
      if (!confirm('Remove this courier address?')) return;
      const nextList = removeCourierAddress(state.patient.courierAddresses, id);
      await persistCourierAddresses(nextList, 'Courier address removed');
    });
  });
}

async function persistCourierAddresses(nextList, toastMsg) {
  state.savingCourier = true;
  try {
    await updatePatient(state.patientId, { courierAddresses: nextList });
    state.patient.courierAddresses = nextList;
    renderCourierAddresses();
    if (toastMsg) showToast(toastMsg, 'success');
  } catch (err) {
    console.error(err);
    showToast('Could not update courier address', 'error');
  } finally {
    state.savingCourier = false;
  }
}

// ---------- courier address modal ----------
function openCourierModal(existing = null) {
  const draft = existing ? { ...existing } : buildDefaultDraft(state.patient);

  $('#ca-modal-title').textContent = existing ? 'Edit Courier Address' : 'Add Courier Address';
  $('#ca-id').value = draft.id || '';
  $('#ca-name').value = draft.name || '';
  $('#ca-address').value = draft.fullAddress || '';
  $('#ca-pincode').value = draft.pincode || '';
  $('#ca-phone').value = draft.phone || '';
  $('#ca-default').checked = draft.isDefault === true;

  $('#ca-backdrop').classList.remove('hidden');
  $('#ca-modal').classList.remove('hidden');
  $('#ca-modal').classList.add('flex');

  updateCourierSaveState();
  setTimeout(() => {
    if (!existing) {
      $('#ca-address')?.focus();
    } else {
      $('#ca-name')?.focus();
    }
  }, 120);
}

function closeCourierModal() {
  $('#ca-backdrop').classList.add('hidden');
  $('#ca-modal').classList.add('hidden');
  $('#ca-modal').classList.remove('flex');
}

function updateCourierSaveState() {
  const name = $('#ca-name')?.value.trim() || '';
  const address = $('#ca-address')?.value.trim() || '';
  const pincode = $('#ca-pincode')?.value.trim() || '';
  const phone = $('#ca-phone')?.value.trim() || '';
  const btn = $('#ca-save');
  if (btn) {
    btn.disabled = !name || !address || !pincode || !phone || state.savingCourier;
  }
}

async function saveCourierAddress() {
  if (state.savingCourier) return;

  const draft = {
    id: $('#ca-id').value.trim() || undefined,
    name: $('#ca-name').value.trim(),
    fullAddress: $('#ca-address').value.trim(),
    pincode: $('#ca-pincode').value.trim(),
    phone: $('#ca-phone').value.trim(),
    isDefault: $('#ca-default').checked
  };

  if (!draft.name || !draft.fullAddress || !draft.pincode || !draft.phone) return;

  const btn = $('#ca-save');
  if (btn) btn.textContent = 'Saving...';
  updateCourierSaveState();

  const nextList = upsertCourierAddress(state.patient.courierAddresses, draft);
  await persistCourierAddresses(nextList, draft.id ? 'Courier address updated' : 'Courier address added');

  if (btn) btn.textContent = 'Save Address';
  closeCourierModal();
}

function wireCourierModal() {
  $('#pt-courier-add-quick')?.addEventListener('click', () => openCourierModal(null));
  $('#pt-courier-add-header')?.addEventListener('click', () => openCourierModal(null));
  $('#ca-close')?.addEventListener('click', closeCourierModal);
  $('#ca-cancel')?.addEventListener('click', closeCourierModal);
  $('#ca-backdrop')?.addEventListener('click', closeCourierModal);

  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && !$('#ca-modal')?.classList.contains('hidden')) {
      closeCourierModal();
    }
  });

  const nameIn = $('#ca-name');
  if (nameIn) {
    nameIn.addEventListener('input', (e) => {
      const v = e.target.value;
      const next = v.replace(/(^|\s)([a-z])/g, (m, pre, ch) => pre + ch.toUpperCase());
      if (next !== v) {
        const pos = e.target.selectionStart;
        e.target.value = next;
        try { e.target.setSelectionRange(pos, pos); } catch {}
      }
      updateCourierSaveState();
    });
  }

  const pinIn = $('#ca-pincode');
  if (pinIn) {
    pinIn.addEventListener('input', (e) => {
      e.target.value = e.target.value.replace(/\D/g, '').slice(0, 6);
      updateCourierSaveState();
    });
  }

  ['#ca-address', '#ca-phone'].forEach((sel) => {
    $(sel)?.addEventListener('input', updateCourierSaveState);
  });

  $('#ca-save')?.addEventListener('click', saveCourierAddress);
}

// ---------- render: sections ----------
function renderSections() {
  const root = $('#pt-sections');
  if (!root) return;

  if (state.loading) {
    root.innerHTML = `<div class="p-8 text-center text-[13px] text-ink-mute">Loading history...</div>`;
    return;
  }

  const today = todayISO();
  const upcoming = state.appointments
    .filter((a) => a.status === 'booked' && a.date >= today)
    .sort((a, b) => (a.date + a.slot).localeCompare(b.date + b.slot));
  const past = state.appointments
    .filter((a) => a.status === 'seen' || (a.status === 'booked' && a.date < today))
    .sort((a, b) => (b.date + b.slot).localeCompare(a.date + a.slot));
  const cancelled = state.appointments
    .filter((a) => a.status === 'cancelled')
    .sort((a, b) => (b.date + b.slot).localeCompare(a.date + a.slot));
  const followups = state.followups
    .slice()
    .sort((a, b) => (b.dueDate || '').localeCompare(a.dueDate || ''));

  const parts = [];
  if (upcoming.length > 0)  parts.push(section('Upcoming Appointments', upcoming.length, upcoming.map(apptRow).join('')));
  if (past.length > 0)      parts.push(section('Past Visits',          past.length,     past.map(apptRow).join('')));
  if (followups.length > 0) parts.push(section('Follow-up Reminders',  followups.length, followups.map(fuRow).join('')));
  if (cancelled.length > 0) parts.push(section('Cancelled Visits',     cancelled.length, cancelled.map(apptRow).join('')));

  if (parts.length === 0) {
    root.innerHTML = `
      <div class="p-10 text-center">
        <div class="text-[14px] font-semibold text-ink-mute mb-1">No history yet</div>
        <div class="text-[12.5px] text-ink-faint">Book the first appointment to start building this patient's record.</div>
      </div>`;
    return;
  }

  root.innerHTML = parts.join('');

  root.querySelectorAll('[data-appt-id]').forEach((el) => {
    el.addEventListener('click', () => {
      location.href = `/appointment?id=${encodeURIComponent(el.getAttribute('data-appt-id'))}`;
    });
  });
  root.querySelectorAll('[data-fu-id]').forEach((el) => {
    el.addEventListener('click', () => {
      location.href = `/followup?id=${encodeURIComponent(el.getAttribute('data-fu-id'))}`;
    });
  });
}

function section(title, count, inner) {
  return `
    <div class="border-t border-hairline first:border-t-0">
      <div class="px-4 md:px-6 pt-3.5 pb-1.5 bg-surface-hover/25 flex items-center justify-between">
        <div class="text-[10.5px] font-bold uppercase tracking-widest text-ink-mute">${esc(title)}</div>
        <div class="text-[11px] font-bold text-ink-faint tnum">${count}</div>
      </div>
      <div class="divide-y divide-hairline/60">${inner}</div>
    </div>`;
}

function apptStatusInfo(a, today) {
  const status = a.status || 'booked';
  if (status === 'seen') {
    const billed = a.notes && (a.notes.includes('Invoice:') || a.notes.includes('[No Bill]'));
    return billed
      ? { label: 'Completed', cls: 'bg-emerald-50 text-emerald-700 border-emerald-200' }
      : { label: 'Visited · Unbilled', cls: 'bg-amber-50 text-amber-800 border-amber-200' };
  }
  if (status === 'cancelled') {
    if (a.cancelledReason === 'no_medicine') {
      return { label: 'Enquiry · No Medicine', cls: 'bg-slate-100 text-slate-700 border-slate-300' };
    }
    const reason = a.cancelledReason === 'no_show'
      ? 'No show'
      : a.cancelledReason === 'patient'
        ? 'Cancelled by patient'
        : a.cancelledReason === 'clinic'
          ? 'Cancelled by clinic'
          : 'Cancelled';
    return { label: reason, cls: 'bg-red-50 text-red-700 border-red-200' };
  }
  if (a.date < today) {
    return { label: 'Past booking', cls: 'bg-slate-100 text-slate-600 border-slate-200' };
  }
  return { label: 'Booked', cls: 'bg-sky-50 text-sky-700 border-sky-200' };
}

function apptRow(a) {
  const today = todayISO();
  const status = a.status || 'booked';
  const info = apptStatusInfo(a, today);
  const nameStyle = status === 'cancelled' ? 'line-through text-ink-faint' : 'text-ink';

  const typeBadge = a.type === 'new'
    ? `<span class="px-1.5 py-0.5 rounded text-[9.5px] font-bold uppercase bg-indigo-50 text-indigo-700 border border-indigo-200">New Visit</span>`
    : `<span class="px-1.5 py-0.5 rounded text-[9.5px] font-bold uppercase bg-sky-50 text-sky-700 border border-sky-200">Follow-up Visit</span>`;
  const clinicPill = state.sharedClinicIds.length > 1 && a.clinicId
    ? clinicBadgeHtml(a.clinicId, { compact: true })
    : '';

  const modeLabel = a.mode === 'call' ? 'Phone Call' : 'Clinic Visit';

  return `
    <div data-appt-id="${esc(a.id)}"
      class="flex items-center justify-between gap-3 px-4 md:px-6 py-3 hover:bg-surface-hover cursor-pointer transition-colors">
      <div class="min-w-0 flex-1">
        <div class="flex items-center gap-2 flex-wrap">
          <span class="text-[13px] font-bold ${nameStyle} tnum">Visit on ${esc(fmtDate(a.date))}</span>
          <span class="text-[11.5px] text-ink-faint tnum">at ${esc(fmtSlot(a.slot))}</span>
          ${clinicPill}
          ${typeBadge}
        </div>
        <div class="text-[12px] text-ink-mute mt-0.5 truncate">${esc(modeLabel)}</div>
      </div>
      <div class="shrink-0 flex items-center gap-2">
        <span class="px-2 py-0.5 rounded-full text-[10.5px] font-bold border ${info.cls}">${esc(info.label)}</span>
        <i class="bi bi-chevron-right text-ink-faint text-[12px]"></i>
      </div>
    </div>`;
}

function followupStatusInfo(f, today) {
  if (f.status === 'pending') {
    if (f.dueDate && f.dueDate < today) {
      return { label: 'Overdue call', cls: 'bg-red-50 text-red-700 border-red-200' };
    }
    if (f.dueDate === today) {
      return { label: 'Call due today', cls: 'bg-amber-50 text-amber-800 border-amber-200' };
    }
    return { label: 'Call scheduled', cls: 'bg-emerald-50 text-emerald-700 border-emerald-200' };
  }
  if (f.status === 'done') {
    return { label: 'Completed', cls: 'bg-slate-100 text-slate-700 border-slate-200' };
  }
  if (f.status === 'superseded') {
    return { label: 'Replaced', cls: 'bg-amber-50/80 text-amber-800 border-amber-200' };
  }
  if (f.status === 'booked') {
    return { label: 'Booked visit', cls: 'bg-indigo-50 text-indigo-700 border-indigo-200' };
  }
  return { label: 'Closed', cls: 'bg-slate-100 text-slate-600 border-slate-200' };
}

function followupCategoryBadge(category) {
  if (category === FOLLOWUP_CATEGORIES.PENDING_REPORTS) {
    return `<span class="px-1.5 py-0.5 rounded text-[9.5px] font-bold uppercase bg-purple-50 text-purple-700 border border-purple-200">Pending Reports</span>`;
  }
  if (category === FOLLOWUP_CATEGORIES.NO_SHOW_CALL) {
    return `<span class="px-1.5 py-0.5 rounded text-[9.5px] font-bold uppercase bg-amber-50 text-amber-800 border border-amber-200">No-Show Call</span>`;
  }
  return '';
}

function formatIsoIfPresent(val) {
  if (!val) return '';
  if (/^\d{4}-\d{2}-\d{2}$/.test(String(val))) return fmtDate(val);
  return String(val);
}

function cleanMoveNote(rawNote) {
  const n = String(rawNote || '').trim();
  if (!n) return '';
  const match = n.match(/^Moved from (\S+) to (\S+)$/i);
  if (match) {
    return `from ${formatIsoIfPresent(match[1])} to ${formatIsoIfPresent(match[2])}`;
  }
  return n;
}

function followupReasonText(f) {
  if (f.status === 'superseded') {
    return 'Replaced by a newer follow-up or visit';
  }
  if (f.lastMoveNote) {
    const movedFrom = f.movedFromDate ? ` (from ${fmtDate(f.movedFromDate)})` : '';
    return `Last move${movedFrom}: ${cleanMoveNote(f.lastMoveNote)}`;
  }
  if (f.note) {
    return f.note;
  }
  const latest = Array.isArray(f.history) && f.history.length > 0
    ? f.history[f.history.length - 1]
    : null;
  if (latest?.note && !/^Moved from /i.test(latest.note)) {
    return latest.note;
  }
  return '';
}

function fuRow(f) {
  const today = todayISO();
  const info = followupStatusInfo(f, today);
  const catBadge = followupCategoryBadge(f.category);
  const clinicPill = state.sharedClinicIds.length > 1 && f.clinicId
    ? clinicBadgeHtml(f.clinicId, { compact: true })
    : '';
  const reason = followupReasonText(f);

  const detailBits = [];
  if (f.seenOn) {
    const label = f.category === FOLLOWUP_CATEGORIES.NO_SHOW_CALL ? 'Missed visit on' : 'After visit on';
    detailBits.push(`${label} ${fmtDate(f.seenOn)}`);
  }
  if (f.intervalDays) detailBits.push(`Gap: ${intervalLabel(f.intervalDays)}`);
  if (detailBits.length === 0) detailBits.push('Follow-up reminder');

  return `
    <div data-fu-id="${esc(f.id)}"
      class="flex items-start justify-between gap-3 px-4 md:px-6 py-3 hover:bg-surface-hover cursor-pointer transition-colors">
      <div class="min-w-0 flex-1">
        <div class="flex items-center gap-2 flex-wrap">
          <span class="text-[13px] font-bold text-ink tnum">Call due: ${esc(fmtDate(f.dueDate))}</span>
          ${clinicPill}
          ${catBadge}
        </div>
        <div class="text-[12px] text-ink-mute mt-0.5 truncate">${esc(detailBits.join(' · '))}</div>
        ${reason ? `<div class="text-[11.5px] text-ink-mute bg-surface-hover/70 border border-hairline/70 rounded-lg px-2 py-1 mt-1.5 truncate">${esc(reason)}</div>` : ''}
      </div>
      <div class="shrink-0 flex items-center gap-2 pt-0.5">
        <span class="px-2 py-0.5 rounded-full text-[10.5px] font-bold border ${info.cls}">${esc(info.label)}</span>
        <i class="bi bi-chevron-right text-ink-faint text-[12px]"></i>
      </div>
    </div>`;
}

function intervalLabel(days) {
  const map = { 3: '3 days', 7: '1 week', 15: '15 days', 30: '1 month', 60: '2 months', 90: '3 months', 180: '6 months', 365: '12 months' };
  return map[days] || (days ? `${days} days` : '—');
}

function setText(sel, value) {
  const el = $(sel);
  if (el) el.textContent = value;
}

function renderError(msg) {
  const root = $('#pt-sections');
  if (root) root.innerHTML = `<div class="p-8 text-center text-[14px] text-ink-mute">${esc(msg)}</div>`;
}

// ---------- edit patient modal ----------
function populateEditClinicSelect(currentClinicId) {
  const wrap = $('#ep-clinic-wrap');
  const sel = $('#ep-clinic');
  if (!wrap || !sel) return;

  if (state.sharedClinicIds.length <= 1) {
    wrap.classList.add('hidden');
    sel.innerHTML = '';
    return;
  }

  const options = [...state.sharedClinicIds];
  if (currentClinicId && !options.includes(currentClinicId)) {
    options.unshift(currentClinicId);
  }

  sel.innerHTML = options.map((cid) => {
    const label = `${clinicName(cid)} (${clinicCode(cid)})`;
    return `<option value="${esc(cid)}">${esc(label)}</option>`;
  }).join('');
  sel.value = currentClinicId || state.clinicId || options[0];
  wrap.classList.remove('hidden');
}

function openEditModal() {
  const p = state.patient;

  populateEditClinicSelect(p.clinicId || state.clinicId);
  $('#ep-name').value = p.name || '';
  $('#ep-phone').value = p.phone || '';
  $('#ep-sex').value = p.sex || 'Male';
  $('#ep-address').value = p.address || '';

  if (p.age !== null && p.age !== undefined && p.age !== '') {
    const numAge = Number(p.age);
    if (Number.isFinite(numAge) && numAge > 0 && numAge < 1) {
      $('#ep-age').value = Math.round(numAge * 12);
      $('#ep-age-unit').value = 'months';
    } else {
      $('#ep-age').value = p.age;
      $('#ep-age-unit').value = 'years';
    }
  } else {
    $('#ep-age').value = '';
    $('#ep-age-unit').value = 'years';
  }

  epReferralCtrl.reset(
    p.referral || '',
    p.referredByPatientName
      ? { id: p.referredByPatientId || '', name: p.referredByPatientName, phone: '' }
      : null
  );

  $('#ep-backdrop').classList.remove('hidden');
  $('#ep-modal').classList.remove('hidden');
  $('#ep-modal').classList.add('flex');

  updateSaveState();
  setTimeout(() => $('#ep-name').focus(), 150);
}

function closeEditModal() {
  $('#ep-backdrop').classList.add('hidden');
  $('#ep-modal').classList.add('hidden');
  $('#ep-modal').classList.remove('flex');
  epReferralCtrl.reset('');
}

function updateSaveState() {
  const name = $('#ep-name').value.trim();
  const phone = $('#ep-phone').value.trim();
  $('#ep-save').disabled = !name || !phone || state.saving;
}

async function savePatient() {
  if (state.saving) return;

  const name = $('#ep-name').value.trim();
  const phone = $('#ep-phone').value.trim();
  if (!name || !phone) return;

  state.saving = true;
  const btn = $('#ep-save');
  btn.textContent = 'Saving...';
  updateSaveState();

  const finalAge = normalizeAgeForSave($('#ep-age').value, $('#ep-age-unit').value);
  const referralData = epReferralCtrl.getReferralPayload();

  const changes = {
    name,
    phone,
    age: finalAge,
    sex: $('#ep-sex').value,
    address: $('#ep-address').value,
    ...referralData
  };

  const clinicWrap = $('#ep-clinic-wrap');
  const clinicSel = $('#ep-clinic');
  if (clinicWrap && !clinicWrap.classList.contains('hidden') && clinicSel?.value) {
    changes.clinicId = clinicSel.value;
  }

  try {
    await updatePatient(state.patientId, changes);
    showToast('Patient updated', 'success');
    setTimeout(() => location.reload(), 400);
  } catch (err) {
    console.error(err);
    showToast('Could not save changes', 'error');
    state.saving = false;
    btn.textContent = 'Save Changes';
    updateSaveState();
  }
}

function wireEditModal() {
  const editBtn = $('#pt-edit');
  if (editBtn) editBtn.addEventListener('click', openEditModal);

  const closeBtn = $('#ep-close');
  if (closeBtn) closeBtn.addEventListener('click', closeEditModal);

  const cancelBtn = $('#ep-cancel');
  if (cancelBtn) cancelBtn.addEventListener('click', closeEditModal);

  const backdrop = $('#ep-backdrop');
  if (backdrop) backdrop.addEventListener('click', closeEditModal);

  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && !$('#ep-modal').classList.contains('hidden')) closeEditModal();
  });

  const nameIn = $('#ep-name');
  if (nameIn) {
    nameIn.addEventListener('input', (e) => {
      const v = e.target.value;
      const next = v.replace(/(^|\s)([a-z])/g, (m, pre, ch) => pre + ch.toUpperCase());
      if (next !== v) {
        const pos = e.target.selectionStart;
        e.target.value = next;
        try { e.target.setSelectionRange(pos, pos); } catch {}
      }
      updateSaveState();
    });
  }

  ['#ep-clinic', '#ep-phone', '#ep-age', '#ep-age-unit', '#ep-sex', '#ep-address'].forEach((sel) => {
    const el = $(sel);
    if (el) {
      el.addEventListener('input', updateSaveState);
      el.addEventListener('change', updateSaveState);
    }
  });

  epReferralCtrl.wire(updateSaveState);

  const saveBtn = $('#ep-save');
  if (saveBtn) saveBtn.addEventListener('click', savePatient);
}

// ============================================================
// ADMIN ACTIONS (Merge + Delete) — header icons
// ============================================================
function wireAdminActions() {
  const wrap = $('#pt-admin-actions');
  if (!wrap) return;

  const admin = (typeof isAdmin === 'function') ? isAdmin() : (me()?.role === 'admin');
  if (!admin) return;

  wrap.classList.remove('hidden');
  wrap.classList.add('flex');

  $('#pt-merge')?.addEventListener('click', () => openMergeModal());
  $('#pt-delete')?.addEventListener('click', () => openDeleteModal());
}

// ============================================================
// MERGE MODAL
// ============================================================
async function openMergeModal() {
  if (state.allPatients.length === 0) {
    try {
      state.allPatients = await fetchAllPatients(state.sharedClinicIds);
    } catch (err) {
      showToast('Could not load patients for merge', 'error');
      return;
    }
  }

  state.mergeAbsorb = null;
  state.mergeCandidates = [];
  state.merging = false;

  renderMergeKeepCard();
  resetMergeAbsorb();

  $('#merge-backdrop').classList.remove('hidden');
  $('#merge-modal').classList.remove('hidden');
  $('#merge-modal').classList.add('flex');

  setTimeout(() => $('#merge-search')?.focus(), 150);
}

function closeMergeModal() {
  $('#merge-backdrop').classList.add('hidden');
  $('#merge-modal').classList.add('hidden');
  $('#merge-modal').classList.remove('flex');
  state.mergeAbsorb = null;
  state.mergeCandidates = [];
  state.merging = false;
}

function renderMergeKeepCard() {
  const el = $('#merge-keep-card');
  if (!el || !state.patient) return;
  const p = state.patient;
  el.innerHTML = `
    <div class="flex items-center gap-3">
      <div class="w-9 h-9 rounded-full bg-emerald-500 text-white flex items-center justify-center font-bold text-[13px] shrink-0">
        ${esc((p.name || '?').charAt(0).toUpperCase())}
      </div>
      <div class="flex-1 min-w-0">
        <div class="text-[13.5px] font-bold text-ink truncate">${esc(p.name)}</div>
        <div class="text-[11.5px] text-ink-mute truncate">${esc(p.phone || 'No phone')}</div>
      </div>
    </div>`;
}

function resetMergeAbsorb() {
  state.mergeAbsorb = null;

  $('#merge-absorb-empty')?.classList.remove('hidden');
  const list = $('#merge-absorb-list');
  if (list) { list.classList.add('hidden'); list.innerHTML = ''; }
  const card = $('#merge-absorb-card');
  if (card) { card.classList.add('hidden'); card.innerHTML = ''; }
  const search = $('#merge-search');
  if (search) search.value = '';
  $('#merge-confirm-wrap')?.classList.add('hidden');
  const ci = $('#merge-confirm-input');
  if (ci) ci.value = '';
  const exec = $('#merge-execute');
  if (exec) exec.disabled = true;
}

function renderMergeCandidates(q) {
  const list = $('#merge-absorb-list');
  if (!list) return;

  const query = (q || '').trim().toLowerCase();
  const keepId = state.patientId;

  state.mergeCandidates = state.allPatients.filter((p) => {
    if (p.id === keepId) return false;
    if (!query) return true;
    return (p.name || '').toLowerCase().includes(query) || (p.phone || '').includes(query);
  }).slice(0, 30);

  if (state.mergeCandidates.length === 0) {
    list.innerHTML = `<div class="p-4 text-center text-ink-faint text-[13px]">No matches. Try a different name or phone.</div>`;
    list.classList.remove('hidden');
    return;
  }

  const showBadge = state.sharedClinicIds.length > 1;
  list.innerHTML = state.mergeCandidates.map((p) => `
    <button type="button" data-absorb-id="${esc(p.id)}"
      class="w-full text-left flex items-center gap-3 px-4 py-3 hover:bg-surface-hover transition-colors">
      <div class="w-8 h-8 rounded-full bg-red-100 text-red-600 flex items-center justify-center font-bold text-[12px] shrink-0">
        ${esc((p.name || '?').charAt(0).toUpperCase())}
      </div>
      <div class="flex-1 min-w-0">
        <div class="flex items-center gap-2">
          <div class="text-[13px] font-bold text-ink truncate">${esc(p.name)}</div>
          ${showBadge ? clinicBadgeHtml(p.clinicId, { compact: true }) : ''}
        </div>
        <div class="text-[11px] text-ink-mute truncate">${esc(p.phone || 'No phone')}</div>
      </div>
    </button>
  `).join('');

  list.classList.remove('hidden');

  list.querySelectorAll('[data-absorb-id]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const id = btn.getAttribute('data-absorb-id');
      const picked = state.mergeCandidates.find((x) => x.id === id);
      if (picked) selectAbsorb(picked);
    });
  });
}

function selectAbsorb(patient) {
  state.mergeAbsorb = patient;

  $('#merge-absorb-empty')?.classList.add('hidden');
  const list = $('#merge-absorb-list');
  if (list) { list.classList.add('hidden'); list.innerHTML = ''; }

  const card = $('#merge-absorb-card');
  if (card) {
    card.innerHTML = `
      <div class="flex items-center gap-3">
        <div class="w-9 h-9 rounded-full bg-red-500 text-white flex items-center justify-center font-bold text-[13px] shrink-0">
          ${esc((patient.name || '?').charAt(0).toUpperCase())}
        </div>
        <div class="flex-1 min-w-0">
          <div class="text-[13.5px] font-bold text-ink truncate">${esc(patient.name)}</div>
          <div class="text-[11.5px] text-ink-mute truncate">${esc(patient.phone || 'No phone')}</div>
        </div>
        <button type="button" id="merge-change-absorb"
          class="text-[11px] font-bold text-accent hover:underline shrink-0">Change</button>
      </div>`;
    card.classList.remove('hidden');

    $('#merge-change-absorb')?.addEventListener('click', () => {
      resetMergeAbsorb();
      $('#merge-search')?.focus();
      renderMergeCandidates('');
    });
  }

  $('#merge-confirm-wrap')?.classList.remove('hidden');
  updateMergeExecuteState();
}

function updateMergeExecuteState() {
  const exec = $('#merge-execute');
  const ci = $('#merge-confirm-input');
  if (!exec || !ci) return;

  const ok = !!state.patient
    && !!state.mergeAbsorb
    && ci.value.trim() === 'MERGE'
    && !state.merging;

  exec.disabled = !ok;
}

async function executeMerge() {
  if (state.merging) return;
  if (!state.patient || !state.mergeAbsorb) return;

  const keep = state.patient;
  const absorb = state.mergeAbsorb;

  const proceed = confirm(
    `Merge "${absorb.name}" INTO "${keep.name}"?\n\n` +
    `• All appointments, follow-ups, calls and invoices of "${absorb.name}" will be moved to "${keep.name}".\n` +
    `• "${absorb.name}" will be soft-deleted.\n\n` +
    `This cannot be undone from the UI. Continue?`
  );
  if (!proceed) return;

  state.merging = true;
  const exec = $('#merge-execute');
  if (exec) { exec.disabled = true; exec.textContent = 'Merging...'; }

  try {
    await mergePatients(keep.id, absorb.id, keep);
    showToast(`Merged "${absorb.name}" into "${keep.name}"`, 'success');
    closeMergeModal();
    await loadHistory();
    renderSections();
  } catch (err) {
    console.error('[merge] failed', err);
    showToast(err.message || 'Merge failed', 'error');
    state.merging = false;
    if (exec) {
      exec.textContent = 'Merge and Delete Duplicate';
      updateMergeExecuteState();
    }
  }
}

function wireMergeModal() {
  $('#merge-close')?.addEventListener('click', closeMergeModal);
  $('#merge-cancel')?.addEventListener('click', closeMergeModal);
  $('#merge-backdrop')?.addEventListener('click', closeMergeModal);

  const search = $('#merge-search');
  if (search) {
    let timer = null;
    search.addEventListener('input', (e) => {
      clearTimeout(timer);
      timer = setTimeout(() => renderMergeCandidates(e.target.value), 150);
    });
    search.addEventListener('focus', () => {
      if (!state.mergeAbsorb) renderMergeCandidates(search.value);
    });
  }

  $('#merge-confirm-input')?.addEventListener('input', updateMergeExecuteState);
  $('#merge-execute')?.addEventListener('click', executeMerge);
}

// ============================================================
// DELETE MODAL
// ============================================================
async function openDeleteModal() {
  if (!state.patient) return;

  const body = $('#del-body');
  const confirmWrap = $('#del-confirm-wrap');
  const exec = $('#del-execute');

  if (body) body.innerHTML = `<div class="p-4 text-center text-[13px] text-ink-mute">Checking references...</div>`;
  if (confirmWrap) confirmWrap.classList.add('hidden');
  if (exec) { exec.disabled = true; exec.textContent = 'Delete Patient'; }
  const ci = $('#del-confirm-input');
  if (ci) ci.value = '';

  $('#del-backdrop').classList.remove('hidden');
  $('#del-modal').classList.remove('hidden');
  $('#del-modal').classList.add('flex');

  let refs = { hasReferences: false, count: 0 };
  try {
    refs = await checkPatientReferences(state.patient.id);
  } catch (err) {
    console.error('[delete] ref check failed', err);
  }

  const p = state.patient;

  if (refs.hasReferences) {
    body.innerHTML = `
      <div class="flex items-start gap-3">
        <div class="w-10 h-10 rounded-full bg-red-100 flex items-center justify-center shrink-0">
          <i class="bi bi-shield-exclamation text-red-600 text-[18px]"></i>
        </div>
        <div class="flex-1 min-w-0">
          <div class="text-[14px] font-bold text-ink mb-1">Cannot delete "${esc(p.name)}"</div>
          <div class="text-[12.5px] text-ink-mute leading-relaxed">
            This patient has <strong>${refs.count}</strong> associated record${refs.count === 1 ? '' : 's'} (appointments, bills, calls, or follow-ups).
          </div>
        </div>
      </div>
      <div class="mt-3 p-3 rounded-xl bg-surface-hover/50 border border-hairline text-[12.5px] text-ink-mute leading-relaxed">
        Deleting a patient with history would break their past records. Instead, use the <strong>Merge</strong> tool to combine them with the correct patient.
      </div>`;
    confirmWrap.classList.add('hidden');
    exec.disabled = true;
    exec.textContent = 'Cannot Delete';
  } else {
    body.innerHTML = `
      <div class="flex items-start gap-3">
        <div class="w-10 h-10 rounded-full bg-red-100 flex items-center justify-center shrink-0">
          <i class="bi bi-trash text-red-600 text-[18px]"></i>
        </div>
        <div class="flex-1 min-w-0">
          <div class="text-[14px] font-bold text-ink mb-1">Delete "${esc(p.name)}"?</div>
          <div class="text-[12.5px] text-ink-mute leading-relaxed">
            This patient has <strong>no appointments, bills, calls, or follow-ups</strong>. They can be safely removed from the directory.
          </div>
        </div>
      </div>
      <div class="mt-3 p-3 rounded-xl bg-orange-50 border border-orange-200 text-[12px] text-orange-800 leading-relaxed">
        <div class="flex gap-2">
          <i class="bi bi-exclamation-triangle-fill text-orange-600 mt-0.5 shrink-0"></i>
          <div>The record will be <strong>soft-deleted</strong>. It will disappear from search and the directory, but remain in the database for audit.</div>
        </div>
      </div>`;
    confirmWrap.classList.remove('hidden');
    exec.disabled = true;
    exec.textContent = 'Delete Patient';
  }

  setTimeout(() => $('#del-confirm-input')?.focus(), 150);
}

function closeDeleteModal() {
  $('#del-backdrop').classList.add('hidden');
  $('#del-modal').classList.add('hidden');
  $('#del-modal').classList.remove('flex');
  state.deleting = false;
}

function updateDeleteExecuteState() {
  const exec = $('#del-execute');
  const ci = $('#del-confirm-input');
  if (!exec || !ci) return;
  const wrapVisible = !$('#del-confirm-wrap').classList.contains('hidden');
  exec.disabled = !(wrapVisible && ci.value.trim() === 'DELETE' && !state.deleting);
}

async function executeDelete() {
  if (state.deleting) return;
  if (!state.patient) return;

  state.deleting = true;
  const exec = $('#del-execute');
  if (exec) { exec.disabled = true; exec.textContent = 'Deleting...'; }

  try {
    await deletePatient(state.patient.id);
    showToast(`"${state.patient.name}" deleted`, 'success');
    closeDeleteModal();
    setTimeout(() => { location.href = '/patients'; }, 600);
  } catch (err) {
    console.error('[delete] failed', err);
    showToast(err.message || 'Delete failed', 'error');
    state.deleting = false;
    if (exec) {
      exec.textContent = 'Delete Patient';
      updateDeleteExecuteState();
    }
  }
}

function wireDeleteModal() {
  $('#del-close')?.addEventListener('click', closeDeleteModal);
  $('#del-cancel')?.addEventListener('click', closeDeleteModal);
  $('#del-backdrop')?.addEventListener('click', closeDeleteModal);
  $('#del-confirm-input')?.addEventListener('input', updateDeleteExecuteState);
  $('#del-execute')?.addEventListener('click', executeDelete);
}