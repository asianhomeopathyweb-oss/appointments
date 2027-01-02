// ============================================================
// Shared Patient Details & Referral Helpers
// ============================================================

import {
  fetchAll as fetchAllPatients,
  searchByName,
  searchByPhone,
  create as createPatient
} from '../patients.js';
import { getSharedPatientClinicIds, clinicBadgeHtml } from './clinic-context.js';
import { getCachedReferralSources, loadReferralSources, renderReferralSelectOptions } from './referral-sources.js';
import { showToast } from './toast.js';
import { normalizeDigits } from './patient-search.js';
import { esc } from './format.js';

const $ = (sel) => document.querySelector(sel);

export function toTitleCase(str) {
  if (!str) return '';
  return String(str)
    .trim()
    .replace(/\s+/g, ' ')
    .replace(/\S+/g, (w) => w.charAt(0).toUpperCase() + w.slice(1).toLowerCase());
}

export function normalizeAgeForSave(rawAge, unit) {
  if (rawAge === '' || rawAge === null || rawAge === undefined) return null;
  const num = Number(rawAge);
  if (Number.isNaN(num)) return null;
  if (unit === 'months') return Math.round((num / 12) * 10) / 10;
  if (unit === 'days') return Math.round((num / 365) * 100) / 100;
  return num;
}

function mergeUniquePatients(a, b) {
  const seen = new Set(a.map((x) => x.id));
  const out = a.slice();
  for (const x of b) {
    if (!seen.has(x.id)) out.push(x);
  }
  return out;
}

/**
 * Creates a controller bound to a patient modal prefix (e.g. 'np' or 'ep').
 */
export function createReferralController(prefix, { getClinicId, getExcludePatientId = () => null } = {}) {
  let selectedReferrer = null;
  let searchTimer = null;
  let currentSources = getCachedReferralSources();
  let lastDesiredReferral = '';

  const sel = (suffix) => $(`#${prefix}-${suffix}`);

  function renderOptions(valueToKeep) {
    const refEl = sel('referral');
    if (!refEl) return;
    const val = valueToKeep !== undefined ? valueToKeep : (refEl.value || lastDesiredReferral || '');
    renderReferralSelectOptions(refEl, currentSources, val);
  }

  function hideQuickAdd() {
    const qaBox = sel('referrer-quickadd');
    if (qaBox) qaBox.classList.add('hidden');
    const errEl = sel('qa-error');
    if (errEl) {
      errEl.classList.add('hidden');
      errEl.innerHTML = '';
    }
  }

  function ensureQuickAddBox() {
    const wrap = sel('referrer-wrap');
    if (!wrap) return null;
    let qaBox = sel('referrer-quickadd');
    if (qaBox) return qaBox;

    qaBox = document.createElement('div');
    qaBox.id = `${prefix}-referrer-quickadd`;
    qaBox.className = 'hidden mt-2 p-3 rounded-xl border border-blue-200 bg-white space-y-2.5 shadow-xs';
    qaBox.innerHTML = `
      <div class="flex items-center justify-between gap-2">
        <span class="text-[11px] font-bold tracking-wider uppercase text-blue-800 flex items-center gap-1.5">
          <i class="bi bi-person-plus-fill"></i> Quick-Add Old Patient
        </span>
        <span class="text-[10.5px] text-ink-faint">Zero fake visits added</span>
      </div>
      <div class="grid grid-cols-1 sm:grid-cols-2 gap-2">
        <input id="${prefix}-qa-name" type="text" autocomplete="off" placeholder="Full name (e.g. Manjunath D)"
          class="w-full h-9 px-3 rounded-lg border border-hairline bg-surface text-[13px] focus:outline-none focus:border-accent" />
        <input id="${prefix}-qa-phone" type="tel" autocomplete="off" inputmode="numeric" maxlength="14" placeholder="Mobile (optional)"
          class="w-full h-9 px-3 rounded-lg border border-hairline bg-surface text-[13px] focus:outline-none focus:border-accent" />
      </div>
      <div id="${prefix}-qa-error" class="hidden text-[12px] text-amber-800 bg-amber-50 border border-amber-200 rounded-lg px-2.5 py-2"></div>
      <div class="flex items-center justify-end gap-2">
        <button id="${prefix}-qa-cancel" type="button"
          class="h-8 px-3 rounded-lg border border-hairline bg-surface hover:bg-surface-hover text-[12px] font-semibold text-ink cursor-pointer">
          Cancel
        </button>
        <button id="${prefix}-qa-save" type="button"
          class="h-8 px-3.5 rounded-lg bg-accent hover:bg-accent-hover text-white text-[12px] font-bold cursor-pointer disabled:opacity-50">
          Save &amp; Select
        </button>
      </div>
    `;
    wrap.appendChild(qaBox);
    return qaBox;
  }

  function clearReferrer() {
    selectedReferrer = null;
    const searchEl = sel('referrer-search');
    const resultsEl = sel('referrer-results');
    const selectedEl = sel('referrer-selected');
    if (searchEl) {
      searchEl.value = '';
      searchEl.classList.remove('hidden');
    }
    if (resultsEl) resultsEl.innerHTML = '';
    if (selectedEl) selectedEl.classList.add('hidden');
    hideQuickAdd();
  }

  function setReferrer(refPatient) {
    if (!refPatient || !refPatient.name) {
      clearReferrer();
      return;
    }
    selectedReferrer = {
      id: refPatient.id || '',
      name: toTitleCase(refPatient.name),
      phone: refPatient.phone || ''
    };
    const searchEl = sel('referrer-search');
    const resultsEl = sel('referrer-results');
    const selectedEl = sel('referrer-selected');
    const labelEl = sel('referrer-label');

    if (searchEl) searchEl.classList.add('hidden');
    if (resultsEl) resultsEl.innerHTML = '';
    if (labelEl) {
      labelEl.textContent = selectedReferrer.phone
        ? `${selectedReferrer.name} (${selectedReferrer.phone})`
        : selectedReferrer.name;
    }
    if (selectedEl) selectedEl.classList.remove('hidden');
    hideQuickAdd();
  }

  function syncVisibility() {
    const refVal = sel('referral')?.value || '';
    const wrap = sel('referrer-wrap');
    if (!wrap) return;
    if (refVal === 'Referral') {
      wrap.classList.remove('hidden');
    } else {
      wrap.classList.add('hidden');
      clearReferrer();
    }
  }

  function reset(initialReferral = '', existingReferrer = null) {
    lastDesiredReferral = initialReferral || '';
    const refEl = sel('referral');
    if (refEl) {
      renderOptions(lastDesiredReferral);
      refEl.value = lastDesiredReferral;
    }
    clearReferrer();
    syncVisibility();
    if (lastDesiredReferral === 'Referral' && existingReferrer && existingReferrer.name) {
      setReferrer(existingReferrer);
    }
  }

  async function runSearch(q, { allowEmpty = false } = {}) {
    const resultsEl = sel('referrer-results');
    if (!resultsEl) return;
    const clinicId = typeof getClinicId === 'function' ? getClinicId() : null;
    if (!clinicId) return;

    const sharedClinicIds = getSharedPatientClinicIds(clinicId);
    const showClinicBadge = sharedClinicIds.length > 1;

    const queryText = (q || '').trim();
    if (!allowEmpty && queryText.length < 2) {
      resultsEl.innerHTML = '';
      return;
    }

    const excludeId = typeof getExcludePatientId === 'function' ? getExcludePatientId() : null;

    try {
      let merged = [];
      if (queryText.length >= 2) {
        const [byName, byPhone] = await Promise.all([
          searchByName(sharedClinicIds, queryText, 8),
          /^[0-9+ -]{4,}$/.test(queryText) ? searchByPhone(sharedClinicIds, queryText) : Promise.resolve([])
        ]);
        merged = mergeUniquePatients(byName, byPhone);
      } else {
        const all = await fetchAllPatients(sharedClinicIds);
        merged = all.slice(0, 8);
      }

      const filtered = merged.filter((p) => p.id !== excludeId);
      const isDigitsOnly = /^\d+$/.test(queryText.replace(/[\s+-]/g, ''));
      const quickAddBtn = queryText.length >= 2
        ? `<button type="button" data-ref-quickadd="1" data-qa-raw="${esc(queryText)}"
            class="w-full text-left px-3 py-2.5 bg-blue-50/70 hover:bg-blue-100/80 text-blue-800 text-[12.5px] font-semibold flex items-center gap-2 border-t border-hairline cursor-pointer transition-colors">
            <i class="bi bi-person-plus-fill text-[13px] shrink-0"></i>
            <span class="truncate">${isDigitsOnly ? `Quick-Add old patient (${esc(queryText)})` : `Quick-Add "${esc(toTitleCase(queryText))}" (Old Patient)`}</span>
          </button>`
        : '';

      if (filtered.length === 0) {
        resultsEl.innerHTML = `
          <div class="px-3 py-2 text-[12px] text-ink-faint">No registered match found</div>
          ${quickAddBtn}`;
        return;
      }

      resultsEl.innerHTML =
        filtered
          .map(
            (p) => `
            <div data-ref-id="${esc(p.id)}" data-ref-name="${esc(p.name || '')}" data-ref-phone="${esc(p.phone || '')}"
              class="px-3 py-2.5 hover:bg-surface-hover cursor-pointer transition-colors">
              <div class="flex items-center justify-between gap-2">
                <div class="text-[13px] font-bold text-ink truncate">${esc(p.name || '')}</div>
                ${showClinicBadge ? clinicBadgeHtml(p.clinicId, { compact: true }) : ''}
              </div>
              ${p.phone ? `<div class="text-[11.5px] text-ink-mute">${esc(p.phone)}</div>` : ''}
            </div>`
          )
          .join('') + quickAddBtn;
    } catch {
      resultsEl.innerHTML = `<div class="px-3 py-2.5 text-[12.5px] text-red-500">Search failed</div>`;
    }
  }

  function wire(onChange) {
    renderOptions(sel('referral')?.value || lastDesiredReferral);
    loadReferralSources()
      .then((sources) => {
        currentSources = sources;
        const refEl = sel('referral');
        const activeVal = refEl ? (refEl.value || lastDesiredReferral) : lastDesiredReferral;
        renderOptions(activeVal);
        syncVisibility();
      })
      .catch(() => {});

    sel('referral')?.addEventListener('change', () => {
      lastDesiredReferral = sel('referral')?.value || '';
      syncVisibility();
      if (typeof onChange === 'function') onChange();
    });

    sel('referrer-clear')?.addEventListener('click', () => {
      clearReferrer();
      if (typeof onChange === 'function') onChange();
    });

    sel('referrer-search')?.addEventListener('input', (e) => {
      clearTimeout(searchTimer);
      const q = e.target.value.trim();
      if (q.length < 2) {
        const resEl = sel('referrer-results');
        if (resEl) resEl.innerHTML = '';
        return;
      }
      searchTimer = setTimeout(() => runSearch(q), 250);
    });

    sel('referrer-search')?.addEventListener('focus', (e) => {
      if (!selectedReferrer) {
        runSearch(e.target.value.trim(), { allowEmpty: true });
      }
    });

    sel('referrer-results')?.addEventListener('click', (e) => {
      const qaTrigger = e.target.closest('[data-ref-quickadd]');
      if (qaTrigger) {
        const raw = (qaTrigger.getAttribute('data-qa-raw') || '').trim();
        const qaBox = ensureQuickAddBox();
        if (!qaBox) return;
        const nameIn = sel('qa-name');
        const phoneIn = sel('qa-phone');
        const errEl = sel('qa-error');
        if (errEl) { errEl.classList.add('hidden'); errEl.innerHTML = ''; }
        const digitsOnly = normalizeDigits(raw);
        const isPureDigits = /^\d+$/.test(raw.replace(/[\s+-]/g, ''));
        if (isPureDigits) {
          if (nameIn) nameIn.value = '';
          if (phoneIn) phoneIn.value = digitsOnly.slice(-10);
          qaBox.classList.remove('hidden');
          sel('referrer-results').innerHTML = '';
          nameIn?.focus();
        } else {
          if (nameIn) nameIn.value = toTitleCase(raw);
          if (phoneIn) phoneIn.value = '';
          qaBox.classList.remove('hidden');
          sel('referrer-results').innerHTML = '';
          phoneIn?.focus();
        }
        return;
      }

      const row = e.target.closest('[data-ref-id]');
      if (!row) return;
      setReferrer({
        id: row.getAttribute('data-ref-id'),
        name: row.getAttribute('data-ref-name'),
        phone: row.getAttribute('data-ref-phone') || ''
      });
      if (typeof onChange === 'function') onChange();
    });

    const qaBox = ensureQuickAddBox();
    if (qaBox && qaBox.dataset.wired !== '1') {
      qaBox.dataset.wired = '1';
      let qaSaving = false;

      sel('qa-cancel')?.addEventListener('click', () => {
        hideQuickAdd();
        sel('referrer-search')?.focus();
      });

      sel('qa-save')?.addEventListener('click', async () => {
        if (qaSaving) return;
        const nameIn = sel('qa-name');
        const phoneIn = sel('qa-phone');
        const errEl = sel('qa-error');
        const saveBtn = sel('qa-save');
        const rawName = (nameIn?.value || '').trim();
        const rawPhone = (phoneIn?.value || '').trim();
        const digits = normalizeDigits(rawPhone);
        const cleanPhone = digits.length >= 10 ? digits.slice(-10) : rawPhone;

        const showErr = (html) => {
          if (!errEl) return;
          errEl.innerHTML = html;
          errEl.classList.remove('hidden');
        };

        if (rawName.length < 2) {
          showErr('Enter at least 2 characters for name.');
          nameIn?.focus();
          return;
        }
        if (rawPhone && digits.length !== 10) {
          showErr('Enter a valid 10-digit mobile number, or leave Mobile blank.');
          phoneIn?.focus();
          return;
        }

        const clinicId = typeof getClinicId === 'function' ? getClinicId() : null;
        if (!clinicId) {
          showErr('Select a clinic first.');
          return;
        }
        const sharedClinicIds = getSharedPatientClinicIds(clinicId);

        qaSaving = true;
        if (saveBtn) {
          saveBtn.disabled = true;
          saveBtn.textContent = 'Saving...';
        }
        if (errEl) errEl.classList.add('hidden');

        try {
          if (cleanPhone) {
            const existing = await searchByPhone(sharedClinicIds, cleanPhone);
            if (existing.length > 0) {
              const hit = existing[0];
              showErr(`Already registered: <strong>${esc(hit.name)}</strong> (${esc(hit.phone || cleanPhone)}).
                <button type="button" data-qa-use-existing="1" class="ml-1.5 underline font-bold text-blue-800 cursor-pointer">Use existing</button>`);
              errEl?.querySelector('[data-qa-use-existing]')?.addEventListener('click', () => {
                setReferrer({ id: hit.id, name: hit.name, phone: hit.phone || '' });
                if (typeof onChange === 'function') onChange();
              });
              return;
            }
          }

          const finalName = toTitleCase(rawName);
          const newId = await createPatient({
            clinicId,
            name: finalName,
            phone: cleanPhone,
            referral: 'Old Patient',
            isLegacyPatient: true
          });

          setReferrer({ id: newId, name: finalName, phone: cleanPhone });
          showToast('Old patient added & linked');
          if (typeof onChange === 'function') onChange();
        } catch (err) {
          console.error('[patient-details] quick-add referrer failed:', err);
          showErr('Could not save old patient. Please try again.');
        } finally {
          qaSaving = false;
          if (saveBtn) {
            saveBtn.disabled = false;
            saveBtn.textContent = 'Save & Select';
          }
        }
      });
    }
  }

  function getReferralPayload() {
    const referral = sel('referral')?.value || '';
    const isReferral = referral === 'Referral';
    return {
      referral,
      referredByPatientId: isReferral && selectedReferrer ? selectedReferrer.id : '',
      referredByPatientName: isReferral && selectedReferrer ? selectedReferrer.name : ''
    };
  }

  return {
    reset,
    clearReferrer,
    setReferrer,
    syncVisibility,
    wire,
    getReferralPayload
  };
}
