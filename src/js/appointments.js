// ============================================================
// Appointments
//
// Read and write appointments in the appointments collection.
// Every query filters by clinicId (per-clinic parallel queries
// for twin groups). Every document carries a clinicId field.
// ============================================================

import {
  collection,
  query,
  where,
  onSnapshot,
  getDocs,
  doc,
  getDoc,
  addDoc,
  updateDoc,
  serverTimestamp
} from "https://www.gstatic.com/firebasejs/10.12.2/firebase-firestore.js";
import { db } from "./lib/firebase-init.js";
import { me } from "./lib/auth-guards.js";
import { writeAudit } from "./lib/activity-log.js";

function normalizeClinicIds(clinicIdOrIds) {
  const arr = Array.isArray(clinicIdOrIds) ? clinicIdOrIds : [clinicIdOrIds];
  return [...new Set(arr.filter(Boolean))];
}

function sortDayAppointments(rows) {
  return rows.sort((a, b) => {
    const slotCompare = (a.slot || '').localeCompare(b.slot || '');
    if (slotCompare !== 0) return slotCompare;
    const clinicCompare = (a.clinicId || '').localeCompare(b.clinicId || '');
    if (clinicCompare !== 0) return clinicCompare;
    return (a.order || 1) - (b.order || 1);
  });
}

/**
 * All appointments for one or more clinics on a given date.
 * SAFE: Only queries per clinicId (single field), then merges & filters
 * by date and deleted in JavaScript. Avoids composite indexes.
 */
export async function listForDay(clinicIdOrIds, dateISO) {
  const clinicIds = normalizeClinicIds(clinicIdOrIds);
  if (clinicIds.length === 0) return [];

  const snaps = await Promise.all(
    clinicIds.map((cid) =>
      getDocs(query(collection(db, "appointments"), where("clinicId", "==", cid)))
    )
  );

  const byId = new Map();
  for (const snap of snaps) {
    for (const d of snap.docs) {
      if (byId.has(d.id)) continue;
      const a = { id: d.id, ...d.data() };
      if (a.deleted !== true && a.date === dateISO) {
        byId.set(d.id, a);
      }
    }
  }
  return sortDayAppointments([...byId.values()]);
}

/**
 * Subscribe to appointments for one or more clinics + date.
 * SAFE: Only queries per clinicId (single field), then merges & filters
 * by date and deleted in JavaScript. Avoids composite indexes.
 */
export function subscribeForDay(clinicIdOrIds, dateISO, onData, onError) {
  const clinicIds = normalizeClinicIds(clinicIdOrIds);
  if (clinicIds.length === 0) {
    onData([]);
    return () => {};
  }

  const rowsByClinic = new Map();
  const readyClinics = new Set();

  const emit = () => {
    if (readyClinics.size < clinicIds.length) return;
    const byId = new Map();
    for (const cid of clinicIds) {
      for (const a of rowsByClinic.get(cid) || []) {
        byId.set(a.id, a);
      }
    }
    onData(sortDayAppointments([...byId.values()]));
  };

  const unsubs = clinicIds.map((cid) => {
    const q = query(
      collection(db, "appointments"),
      where("clinicId", "==", cid)
    );
    return onSnapshot(
      q,
      (snap) => {
        const rows = snap.docs
          .map((d) => ({ id: d.id, ...d.data() }))
          .filter((a) => a.deleted !== true && a.date === dateISO);
        rowsByClinic.set(cid, rows);
        readyClinics.add(cid);
        emit();
      },
      (err) => {
        console.error("[appointments] subscribe failed:", cid, err);
        if (onError) onError(err);
      }
    );
  });

  return () => {
    for (const unsub of unsubs) {
      try { unsub(); } catch {}
    }
  };
}

/**
 * All appointments for a patient across one or more clinics, newest first.
 */
export async function listForPatient(clinicIdOrIds, patientId) {
  const clinicIds = normalizeClinicIds(clinicIdOrIds);
  if (clinicIds.length === 0 || !patientId) return [];

  const snaps = await Promise.all(
    clinicIds.map((cid) =>
      getDocs(query(collection(db, "appointments"), where("clinicId", "==", cid)))
    )
  );

  const byId = new Map();
  for (const snap of snaps) {
    for (const d of snap.docs) {
      if (byId.has(d.id)) continue;
      const a = { id: d.id, ...d.data() };
      if (a.patientId === patientId && a.deleted !== true) {
        byId.set(d.id, a);
      }
    }
  }
  return [...byId.values()].sort((a, b) => {
    const dateCmp = (b.date || '').localeCompare(a.date || '');
    if (dateCmp !== 0) return dateCmp;
    return (b.slot || '').localeCompare(a.slot || '');
  });
}

/**
 * Fetch a single appointment by id.
 */
export async function get(id) {
  const snap = await getDoc(doc(db, "appointments", id));
  if (!snap.exists()) return null;
  return { id: snap.id, ...snap.data() };
}

/**
 * Create a new appointment.
 * Hard-blocks duplicate same-patient active bookings on the same date
 * (no override allowed).
 */
export async function create(payload, options = {}) {
  const m = me();
  const clinicIds = normalizeClinicIds([
    payload.clinicId,
    ...(Array.isArray(options.clinicIds) ? options.clinicIds : [])
  ]);

  if (payload.patientId && payload.date && clinicIds.length > 0) {
    const existing = await listForPatient(clinicIds, payload.patientId);
    const duplicate = existing.find(
      (a) =>
        a.deleted !== true &&
        a.status !== "cancelled" &&
        a.date === payload.date
    );
    if (duplicate) {
      throw new Error("This patient already has an active appointment on this date.");
    }
  }

  const now = serverTimestamp();
  const record = {
    ...payload,
    status: payload.status || "booked",
    cancelledReason: payload.cancelledReason || "",
    notes: payload.notes || "",
    deleted: false,
    createdAt: now,
    updatedAt: now,
    createdBy: {
      uid: m.uid,
      email: m.email || "",
      name: m.name,
      role: m.role
    },
    createdByEmail: m.email || "",
    createdByName: m.name || ""
  };
  const ref = await addDoc(collection(db, "appointments"), record);
  try { await writeAudit("appointment_created", ref.id, payload.clinicId || null); } catch {}
  return ref.id;
}

/**
 * Change status of an appointment.
 */
export async function updateStatus(id, status, cancelledReason, clinicIdOverride = null) {
  const patch = {
    status,
    updatedAt: serverTimestamp()
  };
  if (status === "cancelled") {
    patch.cancelledReason = cancelledReason || "";
  }
  await updateDoc(doc(db, "appointments", id), patch);
  const action = status === "cancelled" ? "appointment_cancelled" : "appointment_status_changed";
  try { await writeAudit(action, id, clinicIdOverride); } catch {}
}

/**
 * Change order within a slot (for double-booked slots).
 */
export async function updateOrder(id, order) {
  await updateDoc(doc(db, "appointments", id), {
    order,
    updatedAt: serverTimestamp()
  });
}

/**
 * Move an appointment to a new date and slot.
 */
export async function reschedule(id, newDate, newSlot, clinicIdOverride = null) {
  await updateDoc(doc(db, "appointments", id), {
    date: newDate,
    slot: newSlot,
    updatedAt: serverTimestamp()
  });
  try { await writeAudit("appointment_rescheduled", id, clinicIdOverride); } catch {}
}

/**
 * Soft-delete an appointment (admin only, enforced by rules).
 */
export async function softDelete(id, clinicIdOverride = null) {
  await updateDoc(doc(db, "appointments", id), {
    deleted: true,
    updatedAt: serverTimestamp()
  });
  try { await writeAudit("appointment_deleted", id, clinicIdOverride); } catch {}
}

/**
 * Update any editable field of an appointment.
 */
export async function updateAppointment(id, changes, clinicIdOverride = null) {
  if (!id) throw new Error('updateAppointment: id required');
  if (!changes || typeof changes !== 'object') {
    throw new Error('updateAppointment: changes object required');
  }

  const allowed = ['clinicId', 'patientId', 'patientName', 'patientPhone', 'date', 'slot', 'type', 'mode', 'durationSlots'];
  const patch = {};
  for (const key of allowed) {
    if (changes[key] !== undefined) patch[key] = changes[key];
  }
  if (Object.keys(patch).length === 0) {
    throw new Error('updateAppointment: no valid fields to update');
  }

  patch.updatedAt = serverTimestamp();

  await updateDoc(doc(db, 'appointments', id), patch);
  try { await writeAudit('appointment_edited', id, clinicIdOverride); } catch {}
  return true;
}