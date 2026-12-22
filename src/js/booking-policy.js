// ============================================================
// Booking policy
// ============================================================

import { collection, query, where, getDocs, doc, getDoc } from "https://www.gstatic.com/firebasejs/10.12.2/firebase-firestore.js";
import { db } from "./lib/firebase-init.js";
import { generateSlots } from "./slot-grid.js";
import { fmtSlot } from "./date-utils.js";

export function checkSlot({ existingCount, source }) {
  const count = Number(existingCount) || 0;
  const src = source || "frontdesk";
  if (src === "patient" && count >= 1) {
    return { allowed: false, reason: "This slot is already taken." };
  }
  if (count >= 1) {
    const n = count + 1;
    return {
      allowed: true,
      warn: `Slot already has ${count} patient${count > 1 ? "s" : ""}. This will be patient ${n}.`
    };
  }
  return { allowed: true };
}

export function slotsForType(type, newPatientSlots) {
  const n = Number(newPatientSlots) || 2;
  return type === "new" ? n : 1;
}

export function fitsInGrid(slots, slot, n) {
  const i = slots.indexOf(slot);
  if (i < 0) return false;
  return i + n <= slots.length;
}

function addMinutesToSlot(slot, slotMinutes, steps) {
  const minsPerSlot = Number(slotMinutes) || 15;
  const [h, m] = String(slot || "00:00").split(":").map(Number);
  const total = (Number.isFinite(h) ? h : 0) * 60 + (Number.isFinite(m) ? m : 0) + (minsPerSlot * steps);
  const hh = String(Math.floor(total / 60)).padStart(2, "0");
  const mm = String(total % 60).padStart(2, "0");
  return `${hh}:${mm}`;
}

export function formatAppointmentRange(appt, schedule, allSlots = []) {
  const duration = Math.max(1, Number(appt?.durationSlots) || 1);
  const slotMins = schedule?.slotMinutes || 15;
  const startSlot = appt?.slot || "";
  const idx = allSlots.indexOf(startSlot);
  const endSlot = (idx !== -1 && allSlots[idx + duration])
    ? allSlots[idx + duration]
    : addMinutesToSlot(startSlot, slotMins, duration);

  return {
    startSlot,
    endSlot,
    label: duration > 1 ? `${fmtSlot(startSlot)} – ${fmtSlot(endSlot)}` : fmtSlot(startSlot)
  };
}

// ============================================================
// Occupancy cache
// ============================================================

const _cache = new Map();

function _cacheKey(clinicId, dateISO) {
  return `${clinicId}|${dateISO}`;
}

function normalizeClinicIds(clinicIdOrIds) {
  const arr = Array.isArray(clinicIdOrIds) ? clinicIdOrIds : [clinicIdOrIds];
  return [...new Set(arr.filter(Boolean))];
}

async function _loadDay(clinicId, dateISO, bypassCache = false) {
  const key = _cacheKey(clinicId, dateISO);
  const hit = _cache.get(key);
  const now = Date.now();
  if (!bypassCache && hit && now - hit.at < 30_000) return hit.rows;

  // SAFE: only query by clinicId (single field), then filter by
  // date and deleted in JavaScript. This avoids composite indexes.
  const q = query(
    collection(db, "appointments"),
    where("clinicId", "==", clinicId)
  );
  const snap = await getDocs(q);
  const rows = snap.docs
    .map((d) => ({ id: d.id, ...d.data() }))
    .filter((a) => a.deleted !== true && a.date === dateISO);
  _cache.set(key, { at: now, rows });
  return rows;
}

async function _loadDayMulti(clinicIds, dateISO, bypassCache = false) {
  const lists = await Promise.all(
    clinicIds.map((cid) => _loadDay(cid, dateISO, bypassCache))
  );
  const byId = new Map();
  for (const list of lists) {
    for (const row of list) {
      if (!byId.has(row.id)) byId.set(row.id, row);
    }
  }
  return [...byId.values()];
}

export function invalidateOccupancy(clinicIdOrIds, dateISO) {
  for (const cid of normalizeClinicIds(clinicIdOrIds)) {
    _cache.delete(_cacheKey(cid, dateISO));
  }
}

export async function findCoveringAppointment(clinicId, dateISO, slot, providedSlots = null) {
  if (!clinicId || !dateISO || !slot) return null;

  const rows = await _loadDay(clinicId, dateISO);
  let allSlots = Array.isArray(providedSlots) ? providedSlots : null;
  let schedule = null;

  if (!allSlots || allSlots.length === 0) {
    const scheduleSnap = await getDoc(doc(db, "clinicSchedule", clinicId));
    schedule = scheduleSnap.exists() ? scheduleSnap.data() : null;
    allSlots = schedule ? generateSlots(schedule) : [];
  }

  const targetIndex = allSlots.indexOf(slot);
  if (targetIndex === -1) return null;

  for (const a of rows) {
    if (a.deleted === true || a.status === "cancelled") continue;
    const duration = Math.max(1, Number(a.durationSlots) || 1);
    if (duration <= 1) continue;

    const startIndex = allSlots.indexOf(a.slot);
    if (startIndex === -1) continue;

    if (targetIndex > startIndex && targetIndex < startIndex + duration) {
      const range = formatAppointmentRange(a, schedule, allSlots);
      return {
        id: a.id,
        clinicId: a.clinicId || clinicId,
        patientId: a.patientId || "",
        patientName: a.patientName || "Patient",
        status: a.status || "booked",
        startSlot: a.slot,
        endSlot: range.endSlot,
        slotRangeLabel: range.label,
        durationSlots: duration
      };
    }
  }

  return null;
}

export async function checkSlotOccupancy({
  clinicId,
  clinicIds,
  dateISO,
  slot,
  patientId = null,
  excludeApptId,
  durationSlots = 1,
  bypassCache = false
}) {
  const ids = normalizeClinicIds(clinicIds && clinicIds.length ? clinicIds : clinicId);
  if (ids.length === 0 || !dateISO || !slot) {
    return { count: 0, conflict: null, samePatientConflict: null, sameDayPatientConflict: null };
  }

  const primaryClinicId = clinicId || ids[0];

  const [rows, scheduleSnaps] = await Promise.all([
    _loadDayMulti(ids, dateISO, bypassCache),
    Promise.all(ids.map((cid) => getDoc(doc(db, "clinicSchedule", cid))))
  ]);

  const schedulesByClinic = new Map();
  const slotSet = new Set();
  ids.forEach((cid, idx) => {
    const snap = scheduleSnaps[idx];
    const sched = snap && snap.exists() ? snap.data() : null;
    schedulesByClinic.set(cid, sched);
    if (sched) {
      for (const s of generateSlots(sched)) slotSet.add(s);
    }
  });

  const primarySchedule = schedulesByClinic.get(primaryClinicId) || schedulesByClinic.get(ids[0]) || null;
  const allSlots = [...slotSet].sort((a, b) => a.localeCompare(b));
  const targetIndex = allSlots.indexOf(slot);

  if (targetIndex === -1) {
    return { count: 0, conflict: null, samePatientConflict: null, sameDayPatientConflict: null };
  }

  const targetEndIndex = targetIndex + Math.max(1, Number(durationSlots) || 1);

  let count = 0;
  let conflict = null;
  let samePatientConflict = null;
  let sameDayPatientConflict = null;

  for (const a of rows) {
    if (a.deleted === true) continue;
    if (a.id === excludeApptId) continue;
    if (a.status === "cancelled") continue;

    const apptSched = schedulesByClinic.get(a.clinicId) || primarySchedule;
    const range = formatAppointmentRange(a, apptSched, allSlots);

    if (patientId && a.patientId === patientId && !sameDayPatientConflict) {
      sameDayPatientConflict = {
        id: a.id,
        clinicId: a.clinicId || primaryClinicId,
        patientId: a.patientId || "",
        patientName: a.patientName || "Patient",
        status: a.status || "booked",
        startSlot: a.slot,
        endSlot: range.endSlot,
        slotRangeLabel: range.label,
        durationSlots: Math.max(1, Number(a.durationSlots) || 1)
      };
    }

    const startIndex = allSlots.indexOf(a.slot);
    if (startIndex === -1) continue;

    const duration = Math.max(1, Number(a.durationSlots) || 1);
    const endIndex = startIndex + duration;

    // Check for ANY overlap between the new duration and the existing duration
    const overlaps = (startIndex < targetEndIndex) && (endIndex > targetIndex);

    if (overlaps) {
      count++;
      const isDurationConflict = targetIndex !== startIndex || duration > 1;
      const item = {
        id: a.id,
        clinicId: a.clinicId || primaryClinicId,
        patientId: a.patientId || "",
        patientName: a.patientName || "Patient",
        status: a.status || "booked",
        startSlot: a.slot,
        endSlot: range.endSlot,
        slotRangeLabel: range.label,
        durationSlots: duration,
        isDurationConflict
      };

      if (!conflict || (isDurationConflict && !conflict.isDurationConflict)) {
        conflict = item;
      }

      if (patientId && a.patientId === patientId && !samePatientConflict) {
        samePatientConflict = item;
      }
    }
  }

  return { count, conflict, samePatientConflict, sameDayPatientConflict };
}