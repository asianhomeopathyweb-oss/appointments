// ============================================================
// Patient Referral / Acquisition Sources (Global Settings)
// Stored in Firestore: settings/referral_sources
// Readable by all active staff & admin; writable by admin only.
// ============================================================

import { doc, getDoc, setDoc, serverTimestamp } from 'https://www.gstatic.com/firebasejs/10.12.2/firebase-firestore.js';
import { db } from './firebase-init.js';
import { me } from './auth-guards.js';
import { writeAudit } from './activity-log.js';
import { esc } from './format.js';

const CACHE_KEY = 'ah.referralSources.v1';
const CACHE_TTL_MS = 30 * 1000;

export const DEFAULT_REFERRAL_SOURCES = [
  { value: 'Google', label: 'Google', active: true, system: false },
  { value: 'Website', label: 'Website', active: true, system: false },
  { value: 'Practo', label: 'Practo', active: true, system: false },
  { value: 'Justdial', label: 'Justdial', active: true, system: false },
  { value: 'DocGenie', label: 'DocGenie', active: true, system: false },
  { value: 'Referral', label: 'Patient Referral', active: true, system: true },
  { value: 'Direct', label: 'Walk-in / Direct', active: true, system: false }
];

let _memSources = null;
let _memSavedAt = 0;

function normalizeSourceItem(item) {
  if (!item || typeof item !== 'object') return null;
  const value = String(item.value || item.label || '').trim();
  if (!value) return null;
  const label = String(item.label || value).trim() || value;
  const system = value === 'Referral' || item.system === true;
  return {
    value,
    label,
    active: system ? true : item.active !== false,
    system
  };
}

export function normalizeReferralSourcesList(rawItems) {
  if (!Array.isArray(rawItems) || rawItems.length === 0) {
    return DEFAULT_REFERRAL_SOURCES.map((x) => ({ ...x }));
  }
  const seen = new Set();
  const out = [];
  for (const raw of rawItems) {
    const item = normalizeSourceItem(raw);
    if (!item) continue;
    const key = item.value.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(item);
  }
  // Ensure core 'Referral' option always exists so patient-referral picker stays usable
  if (!seen.has('referral')) {
    out.push({ value: 'Referral', label: 'Patient Referral', active: true, system: true });
  }
  return out;
}

function readCachedSources() {
  if (_memSources && Date.now() - _memSavedAt < CACHE_TTL_MS) {
    return _memSources.map((x) => ({ ...x }));
  }
  try {
    const raw = localStorage.getItem(CACHE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (!parsed || !Array.isArray(parsed.items)) return null;
    if (Date.now() - (parsed.savedAt || 0) > CACHE_TTL_MS) return null;
    const norm = normalizeReferralSourcesList(parsed.items);
    _memSources = norm;
    _memSavedAt = parsed.savedAt || Date.now();
    return norm.map((x) => ({ ...x }));
  } catch {
    return null;
  }
}

function writeCachedSources(items) {
  const norm = normalizeReferralSourcesList(items);
  _memSources = norm;
  _memSavedAt = Date.now();
  try {
    localStorage.setItem(CACHE_KEY, JSON.stringify({ savedAt: _memSavedAt, items: norm }));
  } catch {}
  return norm.map((x) => ({ ...x }));
}

export function getCachedReferralSources() {
  return readCachedSources() || DEFAULT_REFERRAL_SOURCES.map((x) => ({ ...x }));
}

export async function loadReferralSources({ forceRefresh = false } = {}) {
  if (!forceRefresh) {
    const cached = readCachedSources();
    if (cached) return cached;
  }

  try {
    const snap = await getDoc(doc(db, 'settings', 'referral_sources'));
    if (snap.exists() && Array.isArray(snap.data()?.items)) {
      return writeCachedSources(snap.data().items);
    }
    return writeCachedSources(DEFAULT_REFERRAL_SOURCES);
  } catch (err) {
    console.warn('[referral-sources] load failed, using defaults:', err);
    return getCachedReferralSources();
  }
}

export async function saveReferralSources(items) {
  const m = me();
  const norm = normalizeReferralSourcesList(items);
  await setDoc(
    doc(db, 'settings', 'referral_sources'),
    {
      items: norm,
      updatedAt: serverTimestamp(),
      updatedBy: m?.uid || '',
      updatedByName: m?.name || m?.email || ''
    },
    { merge: true }
  );
  writeCachedSources(norm);
  try {
    await writeAudit('referral_sources_updated', 'referral_sources');
  } catch {}
  return norm;
}

/**
 * Populates a <select> with active referral sources, always keeping `selectedValue`
 * available if it already exists on an older patient record (even if hidden).
 */
export function renderReferralSelectOptions(selectEl, sources, selectedValue = '') {
  if (!selectEl) return;
  const list = normalizeReferralSourcesList(sources);
  const current = String(selectedValue || '').trim();
  const activeItems = list.filter((x) => x.active);

  const hasCurrentInActive =
    !current || activeItems.some((x) => x.value === current);

  let html = `<option value="">— Select —</option>`;
  for (const item of activeItems) {
    html += `<option value="${esc(item.value)}">${esc(item.label)}</option>`;
  }

  if (current && !hasCurrentInActive) {
    const hiddenMatch = list.find((x) => x.value === current);
    const label = hiddenMatch ? `${hiddenMatch.label} (Hidden)` : current;
    html += `<option value="${esc(current)}">${esc(label)}</option>`;
  }

  selectEl.innerHTML = html;
  selectEl.value = current;
}
