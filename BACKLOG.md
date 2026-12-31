# Appointments Backlog

## Pending

*(No pending items)*

## Completed

### 1. Fix Staff Firestore Permission Queries Missing `clinicId`
- **Status:** Done
- **Updated files:**
  1. [`src/js/lib/invoice-sync.js`](file:///d:/appointments/src/js/lib/invoice-sync.js): Added `fetchDocsByClinicAndPatient` so `reconcileUnbilledByPatient` queries `invoices` and `appointments` with `where('clinicId', '==', cid)` + `where('patientId', '==', pid)` in parallel across allowed `clinicIds`, deduplicated by `doc.id`.
  2. [`src/js/patients.js`](file:///d:/appointments/src/js/patients.js): Added `queryByClinicAndField` so `syncPatientDetails`, `checkPatientReferences`, and `mergePatients` scope `appointments`, `followUps`, `calls`, `invoices`, and `patients` (`referredByPatientId`) queries by `clinicId` across `me()?.clinicIds`, deduplicated by `doc.id`.
- **Clean BillBook URLs:** Verified `src/` has zero `billbook.asianhomeocare.in/*.html` URLs remaining.
