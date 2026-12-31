// ============================================================
// Invoice Auto-Sync
// ============================================================

import {
  collection,
  query,
  where,
  getDocs,
  onSnapshot,
  doc,
  updateDoc
} from 'https://www.gstatic.com/firebasejs/10.12.2/firebase-firestore.js';
import { db } from './firebase-init.js';

function normalizeClinicIds(clinicIdOrIds) {
  const arr = Array.isArray(clinicIdOrIds) ? clinicIdOrIds : [clinicIdOrIds];
  return [...new Set(arr.filter(Boolean))];
}

/**
 * Fetch documents matching `(clinicId == cid, patientId == pid)` across allowed
 * clinics in parallel, deduplicated by document ID (required for staff rules).
 */
async function fetchDocsByClinicAndPatient(colName, clinicIds, patientId) {
  if (!clinicIds.length || !patientId) return [];
  const snaps = await Promise.all(
    clinicIds.map((cid) =>
      getDocs(query(collection(db, colName), where('clinicId', '==', cid), where('patientId', '==', patientId)))
    )
  );
  const byId = new Map();
  for (const snap of snaps) {
    for (const d of snap.docs) {
      if (!byId.has(d.id)) byId.set(d.id, { id: d.id, ...d.data() });
    }
  }
  return [...byId.values()];
}

function pickMatch(matches, preferredClinicId, createdAt) {
  const sameClinic = matches.filter((a) => !a.clinicId || !preferredClinicId || a.clinicId === preferredClinicId);
  const pool = sameClinic.length > 0 ? sameClinic : matches;
  const unbilled = pool.filter((a) => !(a.notes || '').includes('Invoice:'));
  return pickBestMatch(unbilled.length > 0 ? unbilled : pool, createdAt);
}

export function startInvoiceSync(clinicIdOrIds, getAppointments, options = {}) {
  const clinicIds = normalizeClinicIds(clinicIdOrIds);
  if (clinicIds.length === 0 || typeof getAppointments !== 'function') {
    const noop = () => {};
    noop.reconcile = () => {};
    noop.setDate = () => {};
    return noop;
  }

  let currentDateISO = options.dateISO || null;
  let unsubs = [];
  const invoicesById = new Map();
  const inFlightKeys = new Set();
  const checkedPatientKeys = new Set();

  async function tagAppointmentWithInvoice(target, invoiceNumber) {
    const existingNotes = target.notes || '';
    if (existingNotes.includes(`Invoice: ${invoiceNumber}`)) return;

    const flightKey = `${target.id}::${invoiceNumber}`;
    if (inFlightKeys.has(flightKey)) return;

    const cleanNotes = existingNotes
      .replace(/Invoice:\s*\S+/g, '')
      .replace(/\[No Bill\]/g, '')
      .trim();
    const newNotes = (cleanNotes + ` Invoice: ${invoiceNumber}`).trim();

    inFlightKeys.add(flightKey);
    try {
      await updateDoc(doc(db, 'appointments', target.id), {
        notes: newNotes
      });
    } catch (err) {
      console.error('[invoice-sync] failed to tag appointment', target.id, err);
    } finally {
      inFlightKeys.delete(flightKey);
    }
  }

  function isWithinDaysAfter(laterISO, baseISO, maxDays = 7) {
    if (!laterISO || !baseISO || laterISO < baseISO) return false;
    const d1 = new Date(`${baseISO}T00:00:00`);
    const d2 = new Date(`${laterISO}T00:00:00`);
    const diff = (d2.getTime() - d1.getTime()) / 86400000;
    return diff >= 0 && diff <= maxDays;
  }

  async function reconcileUnbilledByPatient(appointments) {
    const unbilled = appointments.filter((a) => {
      if (!a || a.deleted === true) return false;
      if (a.status !== 'seen') return false;
      if (!a.patientId || !a.date) return false;
      const notes = a.notes || '';
      if (notes.includes('Invoice:') || notes.includes('[No Bill]')) return false;
      return !checkedPatientKeys.has(`${a.id}::${a.date}`);
    });

    if (unbilled.length === 0) return;

    const patientIds = [...new Set(unbilled.map((a) => a.patientId))];
    for (const a of unbilled) {
      checkedPatientKeys.add(`${a.id}::${a.date}`);
    }

    await Promise.all(patientIds.map(async (pid) => {
      try {
        const [invDocs, apptDocs] = await Promise.all([
          fetchDocsByClinicAndPatient('invoices', clinicIds, pid),
          fetchDocsByClinicAndPatient('appointments', clinicIds, pid)
        ]);

        const patientInvs = invDocs
          .filter((inv) => {
            if (!inv || inv.deleted === true || !inv.invoiceDate) return false;
            if (inv.clinicId && !clinicIds.includes(inv.clinicId)) return false;
            return true;
          });

        if (patientInvs.length === 0) return;

        const activeDatesWithOtherVisits = new Set(
          apptDocs
            .filter((x) => x.deleted !== true && x.status !== 'cancelled' && x.date)
            .map((x) => `${x.id}::${x.date}`)
        );

        const patientUnbilledOnDay = unbilled.filter((a) => a.patientId === pid);
        for (const appt of patientUnbilledOnDay) {
          const sameDay = patientInvs.filter((inv) => inv.invoiceDate === appt.date);
          let chosen = sameDay.find((inv) => !inv.clinicId || inv.clinicId === appt.clinicId) || sameDay[0];

          if (!chosen) {
            const laterCandidates = patientInvs
              .filter((inv) => {
                if (!isWithinDaysAfter(inv.invoiceDate, appt.date, 7)) return false;
                // Avoid stealing an invoice belonging to another active visit on that later invoiceDate.
                for (const key of activeDatesWithOtherVisits) {
                  const [otherId, otherDate] = key.split('::');
                  if (otherId !== appt.id && otherDate === inv.invoiceDate) return false;
                }
                return true;
              })
              .sort((a, b) => (a.invoiceDate || '').localeCompare(b.invoiceDate || ''));
            chosen = laterCandidates.find((inv) => !inv.clinicId || inv.clinicId === appt.clinicId) || laterCandidates[0];
          }

          if (chosen) {
            const invoiceNumber = chosen.invoiceNumber || chosen.id;
            if (invoiceNumber) {
              await tagAppointmentWithInvoice(appt, invoiceNumber);
            }
          }
        }
      } catch (err) {
        console.warn('[invoice-sync] patient fallback lookup failed:', pid, err);
      }
    }));
  }

  async function reconcile() {
    const appointments = getAppointments();
    if (!Array.isArray(appointments) || appointments.length === 0) return;

    if (invoicesById.size > 0) {
      for (const inv of invoicesById.values()) {
        if (!inv || inv.deleted === true) continue;
        if (!inv.patientId || !inv.invoiceDate) continue;

        const invoiceNumber = inv.invoiceNumber || inv.id;
        if (!invoiceNumber) continue;

        const matches = appointments.filter((a) => {
          if (!a || a.deleted === true) return false;
          if (a.status !== 'seen' && a.status !== 'booked') return false;
          if (a.patientId !== inv.patientId) return false;
          if (a.date !== inv.invoiceDate) return false;
          if (a.clinicId && inv.clinicId && a.clinicId !== inv.clinicId) {
            // Match across shared twin clinics (e.g. UBL <-> DWR) when both are active.
            if (!(clinicIds.length > 1 && clinicIds.includes(a.clinicId) && clinicIds.includes(inv.clinicId))) {
              return false;
            }
          }
          return true;
        });

        if (matches.length === 0) continue;

        const target = pickMatch(matches, inv.clinicId, inv.createdAt);
        await tagAppointmentWithInvoice(target, invoiceNumber);
      }
    }

    await reconcileUnbilledByPatient(appointments);
  }

  function subscribeInvoices() {
    for (const u of unsubs) {
      try { u(); } catch {}
    }
    unsubs = [];
    invoicesById.clear();

    unsubs = clinicIds.map((clinicId) => {
      const q = currentDateISO
        ? query(
            collection(db, 'invoices'),
            where('clinicId', '==', clinicId),
            where('invoiceDate', '==', currentDateISO)
          )
        : query(
            collection(db, 'invoices'),
            where('clinicId', '==', clinicId)
          );

      return onSnapshot(
        q,
        (snap) => {
          snap.docChanges().forEach((change) => {
            if (change.type === 'removed') {
              invoicesById.delete(change.doc.id);
              return;
            }
            const inv = { id: change.doc.id, ...change.doc.data() };
            if (inv.deleted === true) {
              invoicesById.delete(change.doc.id);
            } else {
              invoicesById.set(change.doc.id, inv);
            }
          });
          reconcile();
        },
        (err) => {
          console.error('[invoice-sync] subscribe failed:', clinicId, err);
        }
      );
    });
  }

  subscribeInvoices();

  const stop = () => {
    for (const unsub of unsubs) {
      try { unsub(); } catch {}
    }
    unsubs = [];
    invoicesById.clear();
  };
  stop.reconcile = reconcile;
  stop.setDate = (dateISO) => {
    const next = dateISO || null;
    if (next === currentDateISO) {
      reconcile();
      return;
    }
    currentDateISO = next;
    subscribeInvoices();
  };
  return stop;
}

function pickBestMatch(matches, createdAt) {
  if (matches.length === 1) return matches[0];
  if (!createdAt) return matches[0];

  let invMinutes = null;
  try {
    const d = typeof createdAt.toDate === 'function'
      ? createdAt.toDate()
      : new Date(createdAt);
    invMinutes = d.getHours() * 60 + d.getMinutes();
  } catch {
    return matches[0];
  }
  if (invMinutes === null) return matches[0];

  let best = matches[0];
  let bestScore = Infinity;

  for (const a of matches) {
    if (!a.slot) continue;
    const [h, m] = a.slot.split(':').map(Number);
    if (isNaN(h) || isNaN(m)) continue;
    const apptMinutes = h * 60 + m;

    const delta = apptMinutes - invMinutes;
    const score = delta <= 0 ? -delta : delta + 60;

    if (score < bestScore) {
      bestScore = score;
      best = a;
    }
  }

  return best;
}
