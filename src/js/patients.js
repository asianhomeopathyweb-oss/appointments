// ============================================================
// Patients
//
// Firestore wrapper for the shared patients collection.
// Appointments creates and edits patients; BillBook also reads
// and edits them. Appointments never deletes.
//
// Search approach: fetch patients per clinicId in parallel,
// merge/dedupe, and filter in JavaScript (avoids composite indexes).
// ============================================================

import {
  collection,
  query,
  where,
  getDocs,
  doc,
  getDoc,
  addDoc,
  updateDoc,
  serverTimestamp,
  writeBatch
} from 'https://www.gstatic.com/firebasejs/10.12.2/firebase-firestore.js';
import { db } from './lib/firebase-init.js';
import { me } from './lib/auth-guards.js';
import { writeAudit } from './lib/activity-log.js';
import { normalizeCourierAddressList } from './lib/courier-addresses.js';
import { clearClinicCache } from './lib/clinic-cache.js';
import {
  buildSearchTokens,
  filterAndRankPatients,
  normalizeDigits,
  normalizeSearchText
} from './lib/patient-search.js';

const PATIENTS_CACHE_TTL_MS = 5 * 60 * 1000;
const PATIENTS_SESSION_PREFIX = 'ah.patientsCache.v1:';
const _clinicMemCache = new Map();
const _inflightClinicFetches = new Map();

function getCacheUid() {
  try { return me()?.uid || ''; } catch { return ''; }
}

function readCachedClinicPatients(clinicId) {
  const uid = getCacheUid();
  const now = Date.now();
  const mem = _clinicMemCache.get(clinicId);
  if (mem && (!uid || mem.uid === uid) && (now - mem.savedAt) < PATIENTS_CACHE_TTL_MS) {
    return mem.rows;
  }
  try {
    const raw = sessionStorage.getItem(`${PATIENTS_SESSION_PREFIX}${clinicId}`);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (!parsed || !Array.isArray(parsed.rows)) return null;
    if (uid && parsed.uid && parsed.uid !== uid) return null;
    if ((now - (parsed.savedAt || 0)) >= PATIENTS_CACHE_TTL_MS) {
      sessionStorage.removeItem(`${PATIENTS_SESSION_PREFIX}${clinicId}`);
      return null;
    }
    _clinicMemCache.set(clinicId, parsed);
    return parsed.rows;
  } catch {
    return null;
  }
}

function writeCachedClinicPatients(clinicId, rows) {
  const entry = { uid: getCacheUid(), savedAt: Date.now(), rows };
  _clinicMemCache.set(clinicId, entry);
  try {
    sessionStorage.setItem(`${PATIENTS_SESSION_PREFIX}${clinicId}`, JSON.stringify(entry));
  } catch {
    // Ignore sessionStorage quota limits
  }
}

export function invalidatePatientsCache(clinicId = null) {
  if (!clinicId) {
    _clinicMemCache.clear();
    try {
      for (let i = sessionStorage.length - 1; i >= 0; i--) {
        const k = sessionStorage.key(i);
        if (k && k.startsWith(PATIENTS_SESSION_PREFIX)) sessionStorage.removeItem(k);
      }
    } catch {}
    return;
  }
  _clinicMemCache.delete(clinicId);
  try { sessionStorage.removeItem(`${PATIENTS_SESSION_PREFIX}${clinicId}`); } catch {}
}

async function fetchClinicPatients(clinicId, { forceRefresh = false } = {}) {
  if (!forceRefresh) {
    const cached = readCachedClinicPatients(clinicId);
    if (cached) return cached;
  }
  if (!forceRefresh && _inflightClinicFetches.has(clinicId)) {
    return _inflightClinicFetches.get(clinicId);
  }
  const p = (async () => {
    const snap = await getDocs(query(collection(db, 'patients'), where('clinicId', '==', clinicId)));
    const rows = [];
    for (const d of snap.docs) {
      const data = d.data();
      if (data.deleted === true) continue;
      rows.push({ id: d.id, ...data });
    }
    writeCachedClinicPatients(clinicId, rows);
    return rows;
  })().finally(() => {
    _inflightClinicFetches.delete(clinicId);
  });
  _inflightClinicFetches.set(clinicId, p);
  return p;
}

// Helper to force Title Case
function toTitleCase(str) {
  if (!str) return '';
  return String(str)
    .trim()
    .replace(/\s+/g, ' ')
    .replace(/\S+/g, (w) => w.charAt(0).toUpperCase() + w.slice(1).toLowerCase());
}

function normalizeClinicIds(clinicIdOrIds) {
  const arr = Array.isArray(clinicIdOrIds) ? clinicIdOrIds : [clinicIdOrIds];
  return [...new Set(arr.filter(Boolean))];
}

/**
 * Fetch all non-deleted patients across one or more clinicIds in parallel
 * (uses 5-minute in-memory + sessionStorage cache to minimize Firestore reads).
 */
export async function fetchAll(clinicIdOrIds, { forceRefresh = false } = {}) {
  const clinicIds = normalizeClinicIds(clinicIdOrIds);
  if (clinicIds.length === 0) return [];

  const lists = await Promise.all(
    clinicIds.map((cid) => fetchClinicPatients(cid, { forceRefresh }))
  );

  const byId = new Map();
  for (const rows of lists) {
    for (const row of rows) {
      if (!row || row.deleted === true || byId.has(row.id)) continue;
      byId.set(row.id, row);
    }
  }
  return [...byId.values()];
}

/**
 * Smart multi-word patient search (first, middle, 4th/last name, any case,
 * irregular spaces/punctuation, out-of-order words, or partial digits).
 */
export async function searchByName(clinicIdOrIds, queryText, max = 20) {
  const q = String(queryText || '').trim();
  if (!q) return [];
  const all = await fetchAll(clinicIdOrIds);
  return filterAndRankPatients(all, q, { limit: max });
}

/**
 * Search patients by exact phone number (10-digit normalized) for duplicate guards.
 */
export async function searchByPhone(clinicIdOrIds, phone) {
  const p = (phone || '').trim();
  const digits = normalizeDigits(p);
  if (!p && !digits) return [];
  const tail10 = digits.length >= 10 ? digits.slice(-10) : digits;
  const all = await fetchAll(clinicIdOrIds);
  return all
    .filter((x) => {
      const xp = (x.phone || '').trim();
      if (p && xp === p) return true;
      if (tail10.length >= 10) {
        const xd = normalizeDigits(xp);
        return xd.length >= 10 && xd.slice(-10) === tail10;
      }
      return false;
    })
    .slice(0, 10);
}

/** Fetch a single patient by id. */
export async function get(id) {
  const snap = await getDoc(doc(db, 'patients', id));
  if (!snap.exists()) return null;
  return { id: snap.id, ...snap.data() };
}

/** Check for an exact normalized-name match across one or more clinics. */
export async function findExact(clinicIdOrIds, nameLower) {
  const norm = normalizeSearchText(nameLower);
  if (!norm) return null;
  const all = await fetchAll(clinicIdOrIds);
  const match = all.find((x) => normalizeSearchText(x.name_lower || x.name || '') === norm);
  return match || null;
}

/**
 * Create a new patient.
 */
export async function create({
  clinicId,
  name,
  phone,
  age,
  sex,
  address,
  referral,
  referredByPatientId,
  referredByPatientName,
  courierAddresses,
  isLegacyPatient = false
}) {
  const m = me();
  const finalName = toTitleCase(name);
  const trimmedPhone = (phone || '').trim();
  const cleanReferral = (referral || '').trim();
  const isReferral = cleanReferral === 'Referral';

  const record = {
    name: finalName,
    name_lower: finalName.toLowerCase(),
    searchTokens: buildSearchTokens(finalName, trimmedPhone),
    phone: trimmedPhone,
    clinicId,
    age: (age === null || age === undefined || age === '') ? null : Number(age),
    sex: sex || '',
    address: (address || '').trim(),
    referral: cleanReferral,
    referredByPatientId: isReferral ? String(referredByPatientId || '').trim() : '',
    referredByPatientName: isReferral ? toTitleCase(referredByPatientName || '') : '',
    courierAddresses: normalizeCourierAddressList(courierAddresses),
    ...(isLegacyPatient ? { isLegacyPatient: true } : {}),
    created_at: serverTimestamp(),
    createdBy: m.uid,
    createdByEmail: m.email || '',
    createdByName: m.name || '',
    created_via: 'appointments',
    deleted: false
  };

  const ref = await addDoc(collection(db, 'patients'), record);
  invalidatePatientsCache(clinicId);
  clearClinicCache(clinicId);
  try { await writeAudit('patient_created', ref.id, clinicId); } catch {}
  return ref.id;
}

/**
 * Update an existing patient.
 */
export async function updatePatient(id, changes) {
  if (!id) throw new Error('updatePatient: id required');
  if (!changes || typeof changes !== 'object') {
    throw new Error('updatePatient: changes object required');
  }

  const m = me();
  const patch = { ...changes };

  // Normalize string fields if present
  if (typeof patch.name === 'string') {
    patch.name = toTitleCase(patch.name);
    patch.name_lower = patch.name.toLowerCase();
  }
  if (typeof patch.phone === 'string') {
    patch.phone = patch.phone.trim();
  }
  if (typeof patch.name === 'string' || typeof patch.phone === 'string') {
    let tokenName = patch.name;
    let tokenPhone = patch.phone;
    if (tokenName === undefined || tokenPhone === undefined) {
      let existing = null;
      for (const entry of _clinicMemCache.values()) {
        const hit = entry?.rows?.find((r) => r.id === id);
        if (hit) { existing = hit; break; }
      }
      if (!existing) {
        try { existing = await get(id); } catch {}
      }
      if (tokenName === undefined) tokenName = existing?.name || '';
      if (tokenPhone === undefined) tokenPhone = existing?.phone || '';
    }
    patch.searchTokens = buildSearchTokens(tokenName, tokenPhone);
  }
  if (typeof patch.address === 'string') {
    patch.address = patch.address.trim();
  }
  if (typeof patch.referral === 'string') {
    patch.referral = patch.referral.trim();
    if (patch.referral !== 'Referral') {
      patch.referredByPatientId = '';
      patch.referredByPatientName = '';
    }
  }
  if (typeof patch.referredByPatientId === 'string') {
    patch.referredByPatientId = patch.referredByPatientId.trim();
  }
  if (typeof patch.referredByPatientName === 'string') {
    patch.referredByPatientName = toTitleCase(patch.referredByPatientName);
  }
  if (patch.age === '' || patch.age === undefined) {
    patch.age = null;
  } else if (patch.age !== null && patch.age !== undefined) {
    patch.age = Number(patch.age);
  }
  if (Array.isArray(patch.courierAddresses)) {
    patch.courierAddresses = normalizeCourierAddressList(patch.courierAddresses);
  }

  // Stamp the update
  patch.updated_at = serverTimestamp();
  patch.updatedBy = m.uid;
  patch.updatedByEmail = m.email || '';
  patch.updatedByName = m.name || '';
  patch.updated_via = 'appointments';

  await updateDoc(doc(db, 'patients', id), patch);

  // Sync denormalized data if name or phone changed
  if (patch.name || patch.phone) {
    await syncPatientDetails(id, patch.name, patch.phone);
  }

  invalidatePatientsCache();
  clearClinicCache();
  try { await writeAudit('patient_updated', id, patch.clinicId || null); } catch {}
  return true;
}

/**
 * Query documents by `(clinicId == cid, fieldName == value)` across all allowed
 * clinics in parallel, deduplicated by document ID (required by staff rules).
 */
async function queryByClinicAndField(colName, clinicIds, fieldName, value) {
  if (!clinicIds.length || !value) return [];
  const snaps = await Promise.all(
    clinicIds.map((cid) =>
      getDocs(query(collection(db, colName), where('clinicId', '==', cid), where(fieldName, '==', value)))
    )
  );
  const byId = new Map();
  for (const snap of snaps) {
    for (const d of snap.docs) {
      if (!byId.has(d.id)) byId.set(d.id, d);
    }
  }
  return [...byId.values()];
}

/**
 * Sync updated name/phone to appointments, followUps, and calls
 */
async function syncPatientDetails(patientId, newName, newPhone) {
  const clinicIds = normalizeClinicIds(me()?.clinicIds || []);
  if (!clinicIds.length) return;
  const collections = ['appointments', 'followUps', 'calls'];

  for (const colName of collections) {
    try {
      const docs = await queryByClinicAndField(colName, clinicIds, 'patientId', patientId);

      const updates = [];
      docs.forEach((d) => {
        const data = d.data();
        const updateData = {};
        let needsUpdate = false;

        if (newName && data.patientName !== newName) {
          updateData.patientName = newName;
          needsUpdate = true;
        }
        if (newPhone && data.patientPhone !== newPhone) {
          updateData.patientPhone = newPhone;
          needsUpdate = true;
        }

        if (needsUpdate) {
          updates.push(updateDoc(doc(db, colName, d.id), updateData));
        }
      });

      if (updates.length > 0) {
        await Promise.all(updates);
      }
    } catch (err) {
      console.warn(`Failed to sync details in ${colName}`, err);
    }
  }
}

// ============================================================
// MERGE & DELETE LOGIC
// ============================================================

/**
 * Check if a patient has any references in other collections.
 * Used to block deletion if the patient has history.
 */
export async function checkPatientReferences(patientId) {
  if (!patientId) return { hasReferences: false, count: 0 };

  const clinicIds = normalizeClinicIds(me()?.clinicIds || []);
  if (!clinicIds.length) return { hasReferences: false, count: 0 };

  let count = 0;
  // We check: appointments, followUps, calls, invoices
  const collectionsToCheck = ['appointments', 'followUps', 'calls', 'invoices'];

  for (const colName of collectionsToCheck) {
    try {
      const docs = await queryByClinicAndField(colName, clinicIds, 'patientId', patientId);
      // Only count non-deleted ones
      docs.forEach((d) => {
        if (d.data().deleted !== true) count++;
      });
    } catch (err) {
      console.warn(`Failed to check references in ${colName}`, err);
    }
  }

  return { hasReferences: count > 0, count };
}

/**
 * Soft delete a patient. Only allowed if they have no references.
 */
export async function deletePatient(patientId) {
  if (!patientId) throw new Error('deletePatient: id required');

  const refs = await checkPatientReferences(patientId);
  if (refs.hasReferences) {
    throw new Error(`Cannot delete patient. They have ${refs.count} associated records (appointments/bills/calls). Use the Merge tool to consolidate them instead.`);
  }

  const m = me();
  await updateDoc(doc(db, 'patients', patientId), {
    deleted: true,
    deleted_at: serverTimestamp(),
    deletedBy: m.uid
  });

  invalidatePatientsCache();
  clearClinicCache();
  try { await writeAudit('patient_deleted', patientId); } catch {}
  return true;
}

/**
 * Merge two patients.
 * @param {string} keepId - The ID of the patient we are keeping.
 * @param {string} absorbId - The ID of the duplicate patient to absorb.
 * @param {object} keepData - The full data object of the patient we are keeping.
 */
export async function mergePatients(keepId, absorbId, keepData) {
  if (!keepId || !absorbId) throw new Error('mergePatients: both IDs required');
  if (keepId === absorbId) throw new Error('mergePatients: cannot merge patient into themselves');

  const m = me();
  const clinicIds = normalizeClinicIds(m?.clinicIds || []);
  const batch = writeBatch(db);

  const collectionsToUpdate = ['appointments', 'followUps', 'calls', 'invoices'];

  for (const colName of collectionsToUpdate) {
    try {
      const docs = await queryByClinicAndField(colName, clinicIds, 'patientId', absorbId);

      docs.forEach((d) => {
        const ref = doc(db, colName, d.id);
        // Overwrite the patient snapshot fields AND the ID
        batch.update(ref, {
          patientId: keepId,
          patientName: keepData.name,
          patientPhone: keepData.phone || ''
        });
      });
    } catch (err) {
      console.warn(`Failed to fetch records to merge in ${colName}`, err);
      throw new Error(`Failed to read from ${colName}. Merge aborted to prevent data loss.`);
    }
  }

  // Repoint referral links from other patients that referenced the absorbed patient
  try {
    const refDocs = await queryByClinicAndField('patients', clinicIds, 'referredByPatientId', absorbId);
    refDocs.forEach((d) => {
      if (d.id === absorbId || d.id === keepId) return;
      batch.update(doc(db, 'patients', d.id), {
        referredByPatientId: keepId,
        referredByPatientName: keepData.name
      });
    });
  } catch (err) {
    console.warn('Failed to read referral links for merge', err);
    throw new Error('Failed to read patient referral links. Merge aborted to prevent data loss.');
  }

  // 1. Soft-delete the absorbed patient
  const absorbRef = doc(db, 'patients', absorbId);
  batch.update(absorbRef, {
    deleted: true,
    deleted_at: serverTimestamp(),
    deletedBy: m.uid,
    merged_into: keepId
  });

  // 2. Update the kept patient with audit info
  const keepRef = doc(db, 'patients', keepId);
  batch.update(keepRef, {
    updated_at: serverTimestamp(),
    updatedBy: m.uid,
    updatedByEmail: m.email || '',
    updatedByName: m.name || '',
    updated_via: 'merge'
  });

  // Commit everything in one transaction
  await batch.commit();

  invalidatePatientsCache();
  clearClinicCache();
  try { await writeAudit('patient_merged', keepId, keepData?.clinicId || null); } catch {}
  return true;
}
