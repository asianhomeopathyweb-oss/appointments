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

async function _loadDay(clinicId, dateISO) {
  const key = _cacheKey(clinicId, dateISO);
  const hit = _cache.get(key);
  const now = Date.now();
  if (hit && now - hit.at < 30_000) return hit.rows;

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

export function invalidateOccupancy(clinicId, dateISO) {
  _cache.delete(_cacheKey(clinicId, dateISO));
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
    if (a.status === "cancelled") continue;
    const duration = Math.max(1, Number(a.durationSlots) || 1);
    if (duration <= 1) continue;

    const startIndex = allSlots.indexOf(a.slot);
    if (startIndex === -1) continue;

    if (targetIndex > startIndex && targetIndex < startIndex + duration) {
      const range = formatAppointmentRange(a, schedule, allSlots);
      return {
        id: a.id,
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

export async function checkSlotOccupancy({ clinicId, dateISO, slot, excludeApptId, durationSlots = 1 }) {
  if (!clinicId || !dateISO || !slot) return { count: 0, conflict: null };

  const rows = await _loadDay(clinicId, dateISO);

  // SAFE: clinicSchedule docs are keyed by clinicId as the document ID
  // (see loadSchedule in day-view.js). Read by doc, not by where().
  const scheduleSnap = await getDoc(doc(db, "clinicSchedule", clinicId));
  const schedule = scheduleSnap.exists() ? scheduleSnap.data() : null;
  const allSlots = schedule ? generateSlots(schedule) : [];
  const targetIndex = allSlots.indexOf(slot);

  if (targetIndex === -1) return { count: 0, conflict: null };

  const targetEndIndex = targetIndex + Math.max(1, Number(durationSlots) || 1);

  let count = 0;
  let conflict = null;

  for (const a of rows) {
    if (a.id === excludeApptId) continue;
    if (a.status === "cancelled") continue;

    const startIndex = allSlots.indexOf(a.slot);
    if (startIndex === -1) continue;

    const duration = Math.max(1, Number(a.durationSlots) || 1);
    const endIndex = startIndex + duration;

    // Check for ANY overlap between the new duration and the existing duration
    const overlaps = (startIndex < targetEndIndex) && (endIndex > targetIndex);

    if (overlaps) {
      count++;
      const isDurationConflict = targetIndex !== startIndex || duration > 1;
      const range = formatAppointmentRange(a, schedule, allSlots);
      if (!conflict || (isDurationConflict && !conflict.isDurationConflict)) {
        conflict = {
          id: a.id,
          patientName: a.patientName || "Patient",
          status: a.status || "booked",
          startSlot: a.slot,
          endSlot: range.endSlot,
          slotRangeLabel: range.label,
          durationSlots: duration,
          isDurationConflict
        };
      }
    }
  }

  return { count, conflict };
}