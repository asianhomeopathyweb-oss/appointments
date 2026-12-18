// ============================================================
// Calls
//
// Firestore wrapper for the calls collection.
// Single-field per-clinic queries, filter in JS — no composite indexes.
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
  onSnapshot,
  serverTimestamp,
  arrayUnion
} from 'https://www.gstatic.com/firebasejs/10.12.2/firebase-firestore.js';
import { db } from './lib/firebase-init.js';
import { me } from './lib/auth-guards.js';
import { writeAudit } from './lib/activity-log.js';

const FETCH_LIMIT = 500;

function normalizeClinicIds(clinicIdOrIds) {
  const arr = Array.isArray(clinicIdOrIds) ? clinicIdOrIds : [clinicIdOrIds];
  return [...new Set(arr.filter(Boolean))];
}

/** Fetch all non-deleted calls for one or more clinics, filter in JS. */
async function fetchAll(clinicIdOrIds) {
  const clinicIds = normalizeClinicIds(clinicIdOrIds);
  if (clinicIds.length === 0) return [];

  const snaps = await Promise.all(
    clinicIds.map((cid) =>
      getDocs(query(collection(db, 'calls'), where('clinicId', '==', cid)))
    )
  );

  const byId = new Map();
  for (const snap of snaps) {
    for (const d of snap.docs) {
      if (byId.has(d.id)) continue;
      const data = d.data();
      if (data.deleted === true) continue;
      byId.set(d.id, { id: d.id, ...data });
    }
  }
  return [...byId.values()].slice(0, FETCH_LIMIT * clinicIds.length);
}

/** Pending calls, newest first. */
export async function listPending(clinicIdOrIds) {
  const all = await fetchAll(clinicIdOrIds);
  return all
    .filter((x) => x.status === 'pending')
    .sort((a, b) => (b.createdAt?.toMillis?.() || 0) - (a.createdAt?.toMillis?.() || 0));
}

/** All calls for a patient, newest first. */
export async function listForPatient(clinicIdOrIds, patientId) {
  const all = await fetchAll(clinicIdOrIds);
  return all
    .filter((x) => x.patientId === patientId)
    .sort((a, b) => (b.createdAt?.toMillis?.() || 0) - (a.createdAt?.toMillis?.() || 0));
}

/** Fetch one call by id. */
export async function get(id) {
  const snap = await getDoc(doc(db, 'calls', id));
  if (!snap.exists()) return null;
  return { id: snap.id, ...snap.data() };
}

/** Create a new pending call. */
export async function create({ clinicId, patientId, patientName, patientPhone, reason }) {
  const m = me();
  const now = serverTimestamp();
  const record = {
    clinicId,
    patientId,
    patientName,
    patientPhone: patientPhone || '',
    reason: reason || '',
    status: 'pending',
    outcome: null,
    history: [{
      at: new Date().toISOString(),
      by: m.uid,
      byName: m.name,
      action: 'created',
      note: reason || ''
    }],
    createdAt: now,
    createdBy: { uid: m.uid, email: m.email || '', name: m.name, role: m.role },
    createdByEmail: m.email || '',
    createdByName: m.name || '',
    resolvedAt: null,
    resolvedBy: null,
    deleted: false
  };
  const ref = await addDoc(collection(db, 'calls'), record);
  try { await writeAudit('call_created', ref.id, clinicId); } catch {}
  return ref.id;
}

/**
 * Resolve a call.
 * outcome: 'completed' | 'add_to_appointment'
 */
export async function resolve(id, outcome, note, clinicIdOverride = null) {
  const m = me();
  const status = outcome === 'add_to_appointment' ? 'converted' : 'done';
  const entry = {
    at: new Date().toISOString(),
    by: m.uid,
    byName: m.name,
    action: status,
    note: note || '',
    outcome
  };
  await updateDoc(doc(db, 'calls', id), {
    status,
    outcome,
    history: arrayUnion(entry),
    resolvedAt: serverTimestamp(),
    resolvedBy: { uid: m.uid, email: m.email || '', name: m.name, role: m.role }
  });
  try { await writeAudit('call_resolved', id, clinicIdOverride); } catch {}
}

/** Append a note to the call history without changing status. */
export async function addNote(id, note) {
  const m = me();
  const entry = {
    at: new Date().toISOString(),
    by: m.uid,
    byName: m.name,
    action: 'note',
    note: note || ''
  };
  await updateDoc(doc(db, 'calls', id), {
    history: arrayUnion(entry)
  });
}

// ============================================================
// MERGED PENDING — Problem Calls + Scheduled Phone Appointments
// ============================================================

function todayISOLocal() {
  const d = new Date();
  const yyyy = d.getFullYear();
  const mm = String(d.getMonth() + 1).padStart(2, '0');
  const dd = String(d.getDate()).padStart(2, '0');
  return `${yyyy}-${mm}-${dd}`;
}

function buildMerged(callsAll, apptsAll) {
  const today = todayISOLocal();

  const problem = callsAll
    .filter((x) => x.status === 'pending')
    .map((x) => ({ ...x, _type: 'problem' }))
    .sort((a, b) => (a.createdAt?.toMillis?.() || 0) - (b.createdAt?.toMillis?.() || 0));

  const scheduled = apptsAll
    .filter((x) =>
      x.deleted !== true &&
      x.mode === 'call' &&
      x.status === 'booked' &&
      x.date === today
    )
    .map((x) => ({ ...x, _type: 'scheduled' }))
    .sort((a, b) => (a.slot || '').localeCompare(b.slot || ''));

  return { problem, scheduled };
}

/** One-shot fetch — used by pages that don't need live updates. */
export async function listMergedPending(clinicIdOrIds) {
  const clinicIds = normalizeClinicIds(clinicIdOrIds);
  if (clinicIds.length === 0) return { problem: [], scheduled: [] };

  const [callsAll, apptsAll] = await Promise.all([
    fetchAll(clinicIds),
    (async () => {
      const snaps = await Promise.all(
        clinicIds.map((cid) =>
          getDocs(query(collection(db, 'appointments'), where('clinicId', '==', cid)))
        )
      );
      const byId = new Map();
      for (const snap of snaps) {
        for (const d of snap.docs) {
          if (!byId.has(d.id)) byId.set(d.id, { id: d.id, ...d.data() });
        }
      }
      return [...byId.values()];
    })()
  ]);
  return buildMerged(callsAll, apptsAll);
}

/**
 * Realtime subscription for the merged pending list across one or more clinics.
 */
export function subscribeMergedPending(clinicIdOrIds, onData, onError) {
  const clinicIds = normalizeClinicIds(clinicIdOrIds);
  if (clinicIds.length === 0) {
    onData({ problem: [], scheduled: [] });
    return () => {};
  }

  const callsByClinic = new Map();
  const apptsByClinic = new Map();
  const readyCalls = new Set();
  const readyAppts = new Set();

  const emit = () => {
    if (readyCalls.size < clinicIds.length || readyAppts.size < clinicIds.length) return;
    try {
      const mergedCalls = new Map();
      const mergedAppts = new Map();
      for (const cid of clinicIds) {
        for (const c of callsByClinic.get(cid) || []) mergedCalls.set(c.id, c);
        for (const a of apptsByClinic.get(cid) || []) mergedAppts.set(a.id, a);
      }
      onData(buildMerged([...mergedCalls.values()], [...mergedAppts.values()]));
    } catch (err) {
      console.error('[calls] onData threw:', err);
    }
  };

  const unsubs = [];

  for (const cid of clinicIds) {
    const callsQ = query(collection(db, 'calls'), where('clinicId', '==', cid));
    unsubs.push(
      onSnapshot(
        callsQ,
        (snap) => {
          const rows = snap.docs
            .map((d) => ({ id: d.id, ...d.data() }))
            .filter((x) => x.deleted !== true)
            .slice(0, FETCH_LIMIT);
          callsByClinic.set(cid, rows);
          readyCalls.add(cid);
          emit();
        },
        (err) => {
          console.error('[calls] subscribe calls failed:', cid, err);
          if (onError) onError(err);
        }
      )
    );

    const apptsQ = query(collection(db, 'appointments'), where('clinicId', '==', cid));
    unsubs.push(
      onSnapshot(
        apptsQ,
        (snap) => {
          const rows = snap.docs.map((d) => ({ id: d.id, ...d.data() }));
          apptsByClinic.set(cid, rows);
          readyAppts.add(cid);
          emit();
        },
        (err) => {
          console.error('[calls] subscribe appointments failed:', cid, err);
          if (onError) onError(err);
        }
      )
    );
  }

  return () => {
    for (const unsub of unsubs) {
      try { unsub(); } catch {}
    }
  };
}

/**
 * Convert a scheduled call-mode appointment to a regular visit.
 */
export async function convertScheduledToVisit(appointmentId, clinicIdOverride = null) {
  if (!appointmentId) throw new Error('appointmentId required');
  await updateDoc(doc(db, 'appointments', appointmentId), {
    mode: 'visit',
    updatedAt: serverTimestamp()
  });
  try { await writeAudit('appointment_mode_changed', appointmentId, clinicIdOverride); } catch {}
  return appointmentId;
}
