// ============================================================
// Shared Patient Details & Referral Helpers
// ============================================================

import { fetchAll as fetchAllPatients, searchByName, searchByPhone } from '../patients.js';
import { getSharedPatientClinicIds, clinicBadgeHtml } from './clinic-context.js';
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

  const sel = (suffix) => $(`#${prefix}-${suffix}`);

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
    const refEl = sel('referral');
    if (refEl) refEl.value = initialReferral;
    clearReferrer();
    syncVisibility();
    if (initialReferral === 'Referral' && existingReferrer && existingReferrer.name) {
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

      if (filtered.length === 0) {
        resultsEl.innerHTML = `<div class="px-3 py-2.5 text-[12.5px] text-ink-faint">No matching patient</div>`;
        return;
      }

      resultsEl.innerHTML = filtered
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
        .join('');
    } catch {
      resultsEl.innerHTML = `<div class="px-3 py-2.5 text-[12.5px] text-red-500">Search failed</div>`;
    }
  }

  function wire(onChange) {
    sel('referral')?.addEventListener('change', () => {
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
      const row = e.target.closest('[data-ref-id]');
      if (!row) return;
      setReferrer({
        id: row.getAttribute('data-ref-id'),
        name: row.getAttribute('data-ref-name'),
        phone: row.getAttribute('data-ref-phone') || ''
      });
      if (typeof onChange === 'function') onChange();
    });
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
