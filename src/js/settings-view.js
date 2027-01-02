import { doc, getDoc, setDoc } from "https://www.gstatic.com/firebasejs/10.12.2/firebase-firestore.js";
import { db } from './lib/firebase-init.js';
import { getActiveClinicId, clinicName, clinicCode } from './lib/clinic-context.js';
import { showToast } from './lib/toast.js';
import { writeAudit } from './lib/activity-log.js';
import { morphButton, waitMs } from './lib/ui-fx.js';
import { esc } from './lib/format.js';
import { loadReferralSources, saveReferralSources } from './lib/referral-sources.js';

const $ = (sel) => document.querySelector(sel);

export async function startSettingsView() {
  const clinicId = getActiveClinicId();
  if (!clinicId) return;

  const badge = $('#settings-clinic-badge');
  if (badge) {
    badge.textContent = `${clinicCode(clinicId)} · ${clinicName(clinicId)}`;
    badge.classList.remove('hidden');
  }

  const form = $('#settings-form');
  const saveBtn = $('#settings-save');
  if (!form || !saveBtn) return;

  // 1. Load existing schedule
  try {
    const snap = await getDoc(doc(db, 'clinicSchedule', clinicId));
    if (snap.exists()) {
      const data = snap.data();
      if (data.openTime) $('#set-open').value = data.openTime;
      if (data.closeTime) $('#set-close').value = data.closeTime;
      if (data.slotMinutes) $('#set-slot').value = data.slotMinutes;
      if (data.newPatientSlots) $('#set-new-slots').value = data.newPatientSlots;
      if (data.breakStart) $('#set-break-start').value = data.breakStart;
      if (data.breakEnd) $('#set-break-end').value = data.breakEnd;
      
      if (Array.isArray(data.daysOpen)) {
        document.querySelectorAll('input[name="days"]').forEach((cb) => {
          cb.checked = data.daysOpen.includes(parseInt(cb.value));
        });
      }
    }
  } catch (err) {
    console.error('[settings] load failed:', err);
    showToast('Could not load schedule', 'error');
  }

  // 2. Handle save
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    
    saveBtn.disabled = true;
    saveBtn.textContent = 'Saving...';

    const daysOpen = Array.from(document.querySelectorAll('input[name="days"]:checked')).map((cb) => parseInt(cb.value));
    
    morphButton(saveBtn, 'saving', 'Saving...');
    const payload = {
      clinicId,
      openTime: $('#set-open').value,
      closeTime: $('#set-close').value,
      slotMinutes: parseInt($('#set-slot').value, 10),
      newPatientSlots: parseInt($('#set-new-slots').value, 10),
      breakStart: $('#set-break-start').value,
      breakEnd: $('#set-break-end').value,
      daysOpen
    };

    try {
      await setDoc(doc(db, 'clinicSchedule', clinicId), payload, { merge: true });
      try { await writeAudit('settings_updated', clinicId); } catch {}
      morphButton(saveBtn, 'saved', 'Saved');
      showToast('Schedule updated');
      await waitMs(900);
    } catch (err) {
      console.error('[settings] save failed:', err);
      showToast('Failed to save', 'error');
    } finally {
      morphButton(saveBtn, 'idle');
      saveBtn.disabled = false;
    }
  });

  // 3. Patient Sources (Global)
  await initReferralSourcesCard();
}

async function initReferralSourcesCard() {
  const listEl = $('#rs-list');
  const inputEl = $('#rs-new-name');
  const addBtn = $('#rs-add-btn');
  const statusEl = $('#rs-save-status');
  if (!listEl || !inputEl || !addBtn) return;

  let items = await loadReferralSources({ forceRefresh: true });
  let saving = false;

  function showStatus(text) {
    if (!statusEl) return;
    statusEl.textContent = text;
    statusEl.classList.remove('hidden');
    clearTimeout(statusEl._timer);
    statusEl._timer = setTimeout(() => statusEl.classList.add('hidden'), 1800);
  }

  async function persist(nextItems, toastMsg) {
    if (saving) return;
    saving = true;
    addBtn.disabled = true;
    render();
    try {
      items = await saveReferralSources(nextItems);
      showStatus('Saved');
      if (toastMsg) showToast(toastMsg);
    } catch (err) {
      console.error('[settings] referral sources save failed:', err);
      showToast('Could not save sources', 'error');
      items = await loadReferralSources({ forceRefresh: true });
    } finally {
      saving = false;
      addBtn.disabled = false;
      render();
    }
  }

  function render() {
    listEl.innerHTML = items
      .map((item, idx) => {
        const isFirst = idx === 0;
        const isLast = idx === items.length - 1;
        const isSystem = item.system === true || item.value === 'Referral';
        const toggleCls = item.active
          ? 'bg-emerald-50 text-emerald-800 border-emerald-200 hover:bg-emerald-100'
          : 'bg-slate-100 text-slate-600 border-slate-200 hover:bg-slate-200';

        return `
          <div class="flex items-center justify-between gap-3 px-3.5 py-2.5 bg-white ${!item.active ? 'opacity-65' : ''}">
            <div class="flex items-center gap-2 min-w-0">
              <div class="flex items-center gap-0.5 shrink-0">
                <button type="button" data-rs-move="-1" data-rs-idx="${idx}" ${isFirst || saving ? 'disabled' : ''}
                  aria-label="Move up" title="Move up"
                  class="w-7 h-7 rounded-lg border border-hairline bg-surface hover:bg-surface-hover text-ink-mute grid place-items-center disabled:opacity-30 disabled:cursor-not-allowed cursor-pointer">
                  <i class="bi bi-chevron-up text-[11px]"></i>
                </button>
                <button type="button" data-rs-move="1" data-rs-idx="${idx}" ${isLast || saving ? 'disabled' : ''}
                  aria-label="Move down" title="Move down"
                  class="w-7 h-7 rounded-lg border border-hairline bg-surface hover:bg-surface-hover text-ink-mute grid place-items-center disabled:opacity-30 disabled:cursor-not-allowed cursor-pointer">
                  <i class="bi bi-chevron-down text-[11px]"></i>
                </button>
              </div>
              <div class="min-w-0">
                <div class="text-[13.5px] font-semibold text-ink truncate">${esc(item.label)}</div>
                ${isSystem ? `<div class="text-[10.5px] text-ink-faint">Opens patient referrer search picker</div>` : ''}
              </div>
            </div>
            <div class="flex items-center gap-2 shrink-0">
              ${isSystem
                ? `<span class="px-2.5 py-1 rounded-full bg-blue-50 text-blue-700 border border-blue-200 text-[11px] font-bold">Core</span>`
                : `<button type="button" data-rs-toggle="${idx}" ${saving ? 'disabled' : ''}
                    class="h-7 px-3 rounded-full border text-[11.5px] font-bold transition-colors cursor-pointer disabled:opacity-50 ${toggleCls}">
                    ${item.active ? 'Showing' : 'Hidden'}
                  </button>`}
            </div>
          </div>`;
      })
      .join('');
  }

  async function addSource() {
    const raw = inputEl.value.trim().replace(/\s+/g, ' ');
    if (!raw) {
      inputEl.focus();
      return;
    }
    const existingIdx = items.findIndex(
      (x) => x.value.toLowerCase() === raw.toLowerCase() || x.label.toLowerCase() === raw.toLowerCase()
    );
    if (existingIdx >= 0) {
      if (!items[existingIdx].active) {
        const next = items.map((x, i) => (i === existingIdx ? { ...x, active: true } : x));
        inputEl.value = '';
        await persist(next, `${items[existingIdx].label} re-enabled`);
      } else {
        showToast(`${items[existingIdx].label} already exists`, 'info');
      }
      return;
    }

    const next = [...items, { value: raw, label: raw, active: true, system: false }];
    inputEl.value = '';
    await persist(next, `Added ${raw}`);
  }

  addBtn.addEventListener('click', addSource);
  inputEl.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      addSource();
    }
  });

  listEl.addEventListener('click', async (e) => {
    const toggleBtn = e.target.closest('[data-rs-toggle]');
    if (toggleBtn) {
      const idx = Number(toggleBtn.getAttribute('data-rs-toggle'));
      const item = items[idx];
      if (!item || item.system) return;
      const next = items.map((x, i) => (i === idx ? { ...x, active: !x.active } : x));
      await persist(next, `${item.label} ${item.active ? 'hidden' : 'shown'}`);
      return;
    }

    const moveBtn = e.target.closest('[data-rs-move]');
    if (moveBtn) {
      const idx = Number(moveBtn.getAttribute('data-rs-idx'));
      const delta = Number(moveBtn.getAttribute('data-rs-move'));
      const swapIdx = idx + delta;
      if (swapIdx < 0 || swapIdx >= items.length) return;
      const next = items.slice();
      [next[idx], next[swapIdx]] = [next[swapIdx], next[idx]];
      await persist(next);
    }
  });

  render();
}