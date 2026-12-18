import { doc, getDoc } from "https://www.gstatic.com/firebasejs/10.12.2/firebase-firestore.js";
import { db } from './firebase-init.js';
import { me } from './auth-guards.js';

const STORAGE_KEY = 'ah.activeClinicId';
const LAST_UID_KEY = 'ah.lastUid';

const _clinicDocs = new Map();

function escHtml(s) {
  return String(s == null ? '' : s)
    .split('&').join('&amp;')
    .split('<').join('&lt;')
    .split('>').join('&gt;')
    .split('"').join('&quot;')
    .split("'").join('&#39;');
}

function fallbackCode(id) {
  const s = String(id || '').trim();
  if (!s) return '';
  const stripped = s.startsWith('ah-') ? s.slice(3) : s;
  return stripped.toUpperCase();
}

function normalizeClinicDoc(id, data = {}) {
  return {
    id,
    ...data,
    name: data.shortName || data.name || id,
    fullName: data.name || data.shortName || id,
    shortName: data.shortName || data.name || id,
    cityCode: data.cityCode || data.invoicePrefix || fallbackCode(id),
    patientGroup: typeof data.patientGroup === 'string' ? data.patientGroup.trim() : ''
  };
}

export async function hydrateClinics(user = me()) {
  const ids = Array.isArray(user?.clinicIds) ? user.clinicIds : [];
  if (ids.length === 0) return [];
  return Promise.all(
    ids.map(async (id) => {
      if (_clinicDocs.has(id)) return _clinicDocs.get(id);
      try {
        const snap = await getDoc(doc(db, 'clinics', id));
        const normalized = snap.exists()
          ? normalizeClinicDoc(id, snap.data())
          : normalizeClinicDoc(id, {});
        _clinicDocs.set(id, normalized);
        return normalized;
      } catch (err) {
        console.warn('[clinic-context] clinics doc fetch failed, using fallback:', id, err);
        const fallback = normalizeClinicDoc(id, {});
        _clinicDocs.set(id, fallback);
        return fallback;
      }
    })
  );
}

export function getClinicMeta(id) {
  if (!id) return null;
  return _clinicDocs.get(id) || normalizeClinicDoc(id, {});
}

export function clinicName(id) {
  if (!id) return '';
  const c = _clinicDocs.get(id);
  return c ? (c.shortName || c.name || id) : id;
}

export function clinicCode(id) {
  if (!id) return '';
  const c = _clinicDocs.get(id);
  return c ? (c.cityCode || fallbackCode(id)) : fallbackCode(id);
}

export function clinicBadgeHtml(id, { compact = false } = {}) {
  const code = clinicCode(id);
  if (!code) return '';
  const palette = code === 'DWR'
    ? 'bg-teal-50 text-teal-800 border-teal-200/90'
    : code === 'UBL'
      ? 'bg-indigo-50 text-indigo-800 border-indigo-200/90'
      : 'bg-slate-100 text-slate-700 border-slate-200';
  const sizeCls = compact
    ? 'px-1.5 py-0.5 text-[9px] rounded'
    : 'px-1.5 py-0.5 text-[9.5px] rounded-md';
  return `<span class="inline-flex items-center font-bold uppercase tracking-wider border ${palette} ${sizeCls} shrink-0">${escHtml(code)}</span>`;
}

export function listClinics() {
  const m = me();
  if (!m) return [];
  return m.clinicIds
    .map((id) => getClinicMeta(id))
    .filter((c) => c && c.active !== false);
}

export function getDefaultClinicId(user = me()) {
  if (!user || !Array.isArray(user.clinicIds) || user.clinicIds.length === 0) return null;
  const preferred = user.defaultClinicId || user.homeClinicId || '';
  if (preferred && user.clinicIds.includes(preferred)) return preferred;
  return user.clinicIds[0];
}

export function syncClinicStorageForUser(uid) {
  if (!uid) return;
  try {
    const prevUid = localStorage.getItem(LAST_UID_KEY);
    if (prevUid !== uid) {
      localStorage.removeItem(STORAGE_KEY);
      localStorage.setItem(LAST_UID_KEY, uid);
    }
  } catch {}
}

export function clearClinicStorage() {
  try {
    localStorage.removeItem(STORAGE_KEY);
    localStorage.removeItem(LAST_UID_KEY);
  } catch {}
}

export function getActiveClinicId() {
  const m = me();
  if (!m || m.clinicIds.length === 0) return null;
  if (m.clinicIds.length === 1) return m.clinicIds[0];
  const stored = localStorage.getItem(STORAGE_KEY);
  if (stored && m.clinicIds.includes(stored)) return stored;
  return getDefaultClinicId(m);
}

export function setActiveClinicId(id) {
  localStorage.setItem(STORAGE_KEY, id);
}

export function getSharedPatientClinicIds(baseClinicId = getActiveClinicId()) {
  const m = me();
  if (!baseClinicId) return [];
  const baseClinic = getClinicMeta(baseClinicId);
  const group = typeof baseClinic?.patientGroup === 'string' ? baseClinic.patientGroup.trim() : '';
  if (!group) return [baseClinicId];
  const allowed = Array.isArray(m?.clinicIds) ? m.clinicIds : [baseClinicId];
  const shared = allowed.filter((cid) => {
    const c = getClinicMeta(cid);
    return c && c.active !== false && typeof c.patientGroup === 'string' && c.patientGroup.trim() === group;
  });
  if (!shared.includes(baseClinicId)) shared.unshift(baseClinicId);
  return shared;
}

export async function getClinic(id) {
  if (!id) return null;
  if (_clinicDocs.has(id)) return _clinicDocs.get(id);
  try {
    const snap = await getDoc(doc(db, 'clinics', id));
    const normalized = snap.exists()
      ? normalizeClinicDoc(id, snap.data())
      : normalizeClinicDoc(id, {});
    _clinicDocs.set(id, normalized);
    return normalized;
  } catch (err) {
    console.warn('[clinic-context] clinics doc fetch failed, using fallback:', id, err);
    return normalizeClinicDoc(id, {});
  }
}

export async function getActiveClinic() {
  const id = getActiveClinicId();
  return getClinic(id);
}
