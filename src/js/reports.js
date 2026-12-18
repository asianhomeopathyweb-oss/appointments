// ============================================================
// Reports Data & Analytics Controller
// ============================================================

import { getActiveClinicId, getSharedPatientClinicIds } from './lib/clinic-context.js';
import { getCachedClinicCollection, getCachedClinicCollections } from './lib/clinic-cache.js';
import { wireDateFilter } from './lib/date-filter.js';

function isActiveRecord(rec) {
  return rec && rec.deleted !== true && rec.status !== 'cancelled';
}

function inRange(dateISO, startISO, endISO) {
  if (!dateISO || !startISO || !endISO) return false;
  return dateISO >= startISO && dateISO <= endISO;
}

/**
 * Loads appointments and patients for the active clinic (via shared
 * Dashboard/Reports cache) and computes report metrics for [startISO, endISO].
 */
export async function fetchReportData(startISO, endISO, { forceRefresh = false } = {}) {
  const clinicId = getActiveClinicId();
  if (!clinicId) {
    throw new Error('No active clinic selected.');
  }

  const sharedPatientClinicIds = getSharedPatientClinicIds(clinicId);
  const [rawAppts, rawPatients] = await Promise.all([
    getCachedClinicCollection('appointments', { forceRefresh }),
    getCachedClinicCollections(sharedPatientClinicIds, 'patients', { forceRefresh })
  ]);

  const patientsById = new Map();
  for (const p of rawPatients) {
    if (p && p.deleted !== true) {
      patientsById.set(p.id, p);
    }
  }

  const activeRangeAppts = rawAppts.filter(
    (a) => a && a.deleted !== true && isActiveRecord(a) && inRange(a.date, startISO, endISO)
  );

  const newAppts = activeRangeAppts.filter((a) => a.type === 'new');
  const followupAppts = activeRangeAppts.filter((a) => a.type === 'followup');

  // Type of new patients (by referral source)
  const sourceCounts = new Map();
  // Referring patient counts (who referred whom)
  const referrerCounts = new Map();

  for (const a of newAppts) {
    const pt = a.patientId ? patientsById.get(a.patientId) : null;
    const rawSource = String(a.referral || pt?.referral || '').trim();
    const sourceLabel = rawSource || 'Unspecified';
    sourceCounts.set(sourceLabel, (sourceCounts.get(sourceLabel) || 0) + 1);

    const refName = String(a.referredByPatientName || pt?.referredByPatientName || '').trim();
    if (refName) {
      referrerCounts.set(refName, (referrerCounts.get(refName) || 0) + 1);
    }
  }

  const newPatientSources = [...sourceCounts.entries()]
    .map(([source, count]) => ({ source, count }))
    .sort((a, b) => b.count - a.count || a.source.localeCompare(b.source));

  const sortedReferrers = [...referrerCounts.entries()]
    .map(([name, count]) => ({ name, count }))
    .sort((a, b) => b.count - a.count || a.name.localeCompare(b.name));

  const maxReferrals = sortedReferrers.length > 0 ? sortedReferrers[0].count : 0;
  const topReferrers = maxReferrals > 0
    ? sortedReferrers.filter((r) => r.count === maxReferrals)
    : [];

  // Currently >= 1 so single referrals appear; raise back to > 3 or > 5 when desired
  const overThreeReferrers = sortedReferrers.filter((r) => r.count >= 1);

  return {
    totalAppointments: activeRangeAppts.length,
    totalNewPatients: newAppts.length,
    totalFollowups: followupAppts.length,
    newPatientSources,
    topReferrers,
    overThreeReferrers
  };
}

export { wireDateFilter };