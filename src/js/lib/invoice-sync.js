// ============================================================
// Invoice Auto-Sync
// ============================================================

import {
  collection,
  query,
  where,
  onSnapshot,
  doc,
  updateDoc
} from 'https://www.gstatic.com/firebasejs/10.12.2/firebase-firestore.js';
import { db } from './firebase-init.js';

function normalizeClinicIds(clinicIdOrIds) {
  const arr = Array.isArray(clinicIdOrIds) ? clinicIdOrIds : [clinicIdOrIds];
  return [...new Set(arr.filter(Boolean))];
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

  async function reconcile() {
    const appointments = getAppointments();
    if (!Array.isArray(appointments) || appointments.length === 0 || invoicesById.size === 0) return;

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
      const existingNotes = target.notes || '';
      if (existingNotes.includes(`Invoice: ${invoiceNumber}`)) continue;

      const flightKey = `${target.id}::${invoiceNumber}`;
      if (inFlightKeys.has(flightKey)) continue;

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
