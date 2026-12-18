// ============================================================
// Follow-ups
//
// Follow-ups are reminders that a patient should come back
// or be contacted. They are NOT appointments — no slot, no order,
// no status beyond pending / done / cancelled / superseded / booked.
//
// Search approach: single-field per-clinic queries in parallel,
// merge and filter in JavaScript. Avoids composite indexes.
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
  arrayUnion
} from 'https://www.gstatic.com/firebasejs/10.12.2/firebase-firestore.js';
import { db } from './lib/firebase-init.js';
import { me } from './lib/auth-guards.js';
import { writeAudit } from './lib/activity-log.js';

const FETCH_LIMIT = 1000;

export const FOLLOWUP_CATEGORIES = {
  STANDARD: 'standard',
  NO_SHOW_CALL: 'no_show_call',
  PENDING_REPORTS: 'pending_reports'
};

const VALID_CATEGORIES = new Set(Object.values(FOLLOWUP_CATEGORIES));

export function normalizeFollowupCategory(category) {
  return VALID_CATEGORIES.has(category) ? category : FOLLOWUP_CATEGORIES.STANDARD;
}

function normalizeClinicIds(clinicIdOrIds) {
  const arr = Array.isArray(clinicIdOrIds) ? clinicIdOrIds : [clinicIdOrIds];
  return [...new Set(arr.filter(Boolean))];
}

/**
 * Fetch all follow-ups for one or more clinics in parallel, then filter in JS.
 * Only requires a single-field index on clinicId.
 */
async function fetchAll(clinicIdOrIds) {
  const clinicIds = normalizeClinicIds(clinicIdOrIds);
  if (clinicIds.length === 0) return [];

  const snaps = await Promise.all(
    clinicIds.map((cid) =>
      getDocs(query(collection(db, 'followUps'), where('clinicId', '==', cid)))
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

/**
 * Pending follow-ups due on or before a date.
 * Sorted by dueDate ascending.
 */
export async function listDue(clinicIdOrIds, upToDateISO) {
  const all = await fetchAll(clinicIdOrIds);
  return all
    .filter((x) => x.status === 'pending')
    .filter((x) => !upToDateISO || x.dueDate <= upToDateISO)
    .sort((a, b) => (a.dueDate || '').localeCompare(b.dueDate || ''));
}

/**
 * Pending follow-ups due on a specific date.
 * Sorted by patient name (case-insensitive).
 */
export async function listForDate(clinicIdOrIds, dateISO) {
  const all = await fetchAll(clinicIdOrIds);
  return all
    .filter((x) => x.status === 'pending')
    .filter((x) => x.dueDate === dateISO)
    .sort((a, b) => (a.patientName || '').toLowerCase().localeCompare((b.patientName || '').toLowerCase()));
}

/**
 * All follow-ups for a patient across one or more clinics, newest first.
 */
export async function listForPatient(clinicIdOrIds, patientId) {
  if (!patientId) return [];
  const all = await fetchAll(clinicIdOrIds);
  return all
    .filter((x) => x.patientId === patientId)
    .sort((a, b) => (b.dueDate || '').localeCompare(a.dueDate || ''));
}

/** Fetch one follow-up by id. */
export async function get(id) {
  const snap = await getDoc(doc(db, 'followUps', id));
  if (!snap.exists()) return null;
  return { id: snap.id, ...snap.data() };
}

/** The single pending follow-up for a patient across one or more clinics, or null. */
export async function findPendingForPatient(clinicIdOrIds, patientId) {
  if (!clinicIdOrIds || !patientId) return null;
  const all = await fetchAll(clinicIdOrIds);
  const matches = all
    .filter((x) => x.patientId === patientId && x.status === 'pending')
    .sort((a, b) => (b.updatedAt?.toMillis?.() || 0) - (a.updatedAt?.toMillis?.() || 0));
  return matches[0] || null;
}

/**
 * Create a follow-up from a visit or missed appointment.
 */
export async function createFromVisit(appointment, intervalDays, dueDate, options = {}) {
  const m = me();
  const seenOn = appointment.date;
  const now = serverTimestamp();
  const category = normalizeFollowupCategory(options?.category);
  const detailNote = (options?.note || '').trim();
  const sourceVisitType = appointment.type || null;
  const historyNote = detailNote
    ? `${detailNote}${intervalDays ? ` · Interval ${intervalDays} days` : ''}`
    : intervalDays
      ? `Interval ${intervalDays} days`
      : 'Reminder scheduled';

  const record = {
    clinicId: appointment.clinicId,
    patientId: appointment.patientId,
    patientName: appointment.patientName,
    patientPhone: appointment.patientPhone || '',
    fromAppointmentId: appointment.id,
    sourceVisitType,
    seenOn,
    dueDate,
    intervalDays: intervalDays ?? null,
    category,
    note: detailNote,
    lastMoveNote: '',
    movedFromDate: null,
    status: 'pending',
    bookedAppointmentId: null,
    history: [{
      at: new Date().toISOString(),
      by: m.uid,
      byName: m.name,
      action: 'created',
      category,
      sourceVisitType,
      note: historyNote
    }],
    createdAt: now,
    createdBy: { uid: m.uid, email: m.email || '', name: m.name, role: m.role },
    createdByEmail: m.email || '',
    createdByName: m.name || '',
    updatedAt: now,
    deleted: false
  };

  const ref = await addDoc(collection(db, 'followUps'), record);
  try { await writeAudit('followup_created', ref.id, appointment.clinicId || null); } catch {}
  return ref.id;
}

/**
 * Option A helper: if the patient already has a pending follow-up,
 * mark that older one as superseded before creating the new reminder.
 */
export async function replacePendingWithVisit(appointment, intervalDays, dueDate, options = {}) {
  const clinicLookup = options?.sharedClinicIds || appointment.clinicId;
  const existing = await findPendingForPatient(clinicLookup, appointment.patientId);
  if (existing) {
    const label = options?.category === FOLLOWUP_CATEGORIES.NO_SHOW_CALL
      ? 'Replaced by no-show call reminder'
      : 'Replaced by newer follow-up';
    await supersede(existing.id, label, dueDate, existing.clinicId || appointment.clinicId);
  }
  return createFromVisit(appointment, intervalDays, dueDate, options);
}

/**
 * Mark a follow-up as booked when an appointment is scheduled from it.
 */
export async function markBooked(id, bookedAppointmentId = null, note = '', clinicIdOverride = null) {
  const m = me();
  const cleanNote = (note || '').trim() || 'Booked appointment';
  const entry = {
    at: new Date().toISOString(),
    by: m.uid,
    byName: m.name,
    action: 'booked',
    note: cleanNote,
    bookedAppointmentId: bookedAppointmentId || null
  };
  await updateDoc(doc(db, 'followUps', id), {
    status: 'booked',
    bookedAppointmentId: bookedAppointmentId || null,
    history: arrayUnion(entry),
    updatedAt: serverTimestamp()
  });
  try { await writeAudit('followup_booked', id, clinicIdOverride); } catch {}
}

/** Mark a follow-up done or cancelled with a note. */
export async function resolve(id, status, note, clinicIdOverride = null) {
  const m = me();
  const entry = {
    at: new Date().toISOString(),
    by: m.uid,
    byName: m.name,
    action: status,
    note: note || ''
  };
  await updateDoc(doc(db, 'followUps', id), {
    status,
    history: arrayUnion(entry),
    updatedAt: serverTimestamp()
  });
  try { await writeAudit('followup_resolved', id, clinicIdOverride); } catch {}
}

/**
 * Mark a follow-up superseded (replaced by a newer one).
 */
export async function supersede(id, note, replacedByDate, clinicIdOverride = null) {
  const m = me();
  const entry = {
    at: new Date().toISOString(),
    by: m.uid,
    byName: m.name,
    action: 'superseded',
    note: note || '',
    to: replacedByDate || undefined
  };
  await updateDoc(doc(db, 'followUps', id), {
    status: 'superseded',
    history: arrayUnion(entry),
    updatedAt: serverTimestamp()
  });
  try { await writeAudit('followup_superseded', id, clinicIdOverride); } catch {}
}

/** Change the due date of a pending follow-up and record move reason. */
export async function move(id, newDueDate, note) {
  const m = me();
  const cleanNote = (note || '').trim();
  const snap = await getDoc(doc(db, 'followUps', id));
  const previousDueDate = snap.exists() ? (snap.data()?.dueDate || null) : null;
  const entry = {
    at: new Date().toISOString(),
    by: m.uid,
    byName: m.name,
    action: 'moved',
    note: cleanNote,
    from: previousDueDate,
    to: newDueDate
  };
  const updates = {
    dueDate: newDueDate,
    history: arrayUnion(entry),
    updatedAt: serverTimestamp()
  };
  if (cleanNote) {
    updates.lastMoveNote = cleanNote;
    updates.movedFromDate = previousDueDate;
  }
  await updateDoc(doc(db, 'followUps', id), updates);
}

/** Append a note to the history without changing status. */
export async function addNote(id, note) {
  const m = me();
  const entry = {
    at: new Date().toISOString(),
    by: m.uid,
    byName: m.name,
    action: 'note',
    note: note || ''
  };
  await updateDoc(doc(db, 'followUps', id), {
    history: arrayUnion(entry),
    updatedAt: serverTimestamp()
  });
}

// ============================================================
// Activity Log
// ============================================================

/**
 * Fetch recent follow-up activity across one or more clinics,
 * sorted by newest updatedAt first.
 */
export async function listRecentActivity(clinicIdOrIds, limit = 500) {
  const all = await fetchAll(clinicIdOrIds);

  const resolved = all.filter((x) => x.status !== 'pending');

  resolved.sort((a, b) => {
    const aTime = a.updatedAt?.toMillis?.() || 0;
    const bTime = b.updatedAt?.toMillis?.() || 0;
    return bTime - aTime;
  });

  return resolved.slice(0, limit);
}
