// ============================================================
// Short-Lived In-Memory Clinic Cache (Dashboard & Reports Only)
// ============================================================

import {
  collection,
  query,
  where,
  getDocs
} from 'https://www.gstatic.com/firebasejs/10.12.2/firebase-firestore.js';
import { db } from './firebase-init.js';
import { getActiveClinicId } from './clinic-context.js';

const DEFAULT_TTL_MS = 45_000; // 45 seconds
const cacheStore = new Map(); // key: `${clinicId}::${collectionName}` -> { fetchedAt, rows }

function makeKey(clinicId, collectionName) {
  return `${clinicId}::${collectionName}`;
}

async function fetchClinicCollection(clinicId, collectionName, { ttlMs = DEFAULT_TTL_MS, forceRefresh = false } = {}) {
  const key = makeKey(clinicId, collectionName);
  const now = Date.now();
  const existing = cacheStore.get(key);

  if (!forceRefresh && existing && now - existing.fetchedAt < ttlMs) {
    return existing.rows;
  }

  const q = query(collection(db, collectionName), where('clinicId', '==', clinicId));
  const snap = await getDocs(q);
  const rows = snap.docs.map((d) => ({ id: d.id, ...d.data() }));

  cacheStore.set(key, { fetchedAt: now, rows });
  return rows;
}

/**
 * Fetches documents for a collection scoped to the active clinic,
 * reusing recent in-memory results unless `forceRefresh` is true or TTL expired.
 */
export async function getCachedClinicCollection(
  collectionName,
  { ttlMs = DEFAULT_TTL_MS, forceRefresh = false } = {}
) {
  const clinicId = getActiveClinicId();
  if (!clinicId) {
    throw new Error('No active clinic selected.');
  }
  return fetchClinicCollection(clinicId, collectionName, { ttlMs, forceRefresh });
}

/**
 * Fetches and merges documents for a collection across multiple clinicIds
 * in parallel (e.g. shared patients across twin clinics), deduped by doc id.
 */
export async function getCachedClinicCollections(
  clinicIds,
  collectionName,
  { ttlMs = DEFAULT_TTL_MS, forceRefresh = false } = {}
) {
  const ids = [...new Set((Array.isArray(clinicIds) ? clinicIds : [clinicIds]).filter(Boolean))];
  if (ids.length === 0) return [];
  const lists = await Promise.all(
    ids.map((cid) => fetchClinicCollection(cid, collectionName, { ttlMs, forceRefresh }))
  );
  const byId = new Map();
  for (const list of lists) {
    for (const row of list) {
      if (!byId.has(row.id)) byId.set(row.id, row);
    }
  }
  return [...byId.values()];
}

/**
 * Clears cached items for a specific clinic (or all clinics if omitted).
 */
export function clearClinicCache(clinicId = null) {
  if (!clinicId) {
    cacheStore.clear();
    return;
  }
  const prefix = `${clinicId}::`;
  for (const key of cacheStore.keys()) {
    if (key.startsWith(prefix)) {
      cacheStore.delete(key);
    }
  }
}
