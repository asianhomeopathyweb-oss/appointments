# Appointments Backlog

## Pending

### 1. Mobile Bottom Navigation Bar (Quick Access)
- **Status:** Open
- **Goal:** Build a compact fixed bottom navigation bar on mobile (`md:hidden`) for one-tap thumb access to key daily screens (e.g., Day, Book, Patients, Create Invoice / Calls / Follow-ups, or Menu) without crowding the top header or needing the drawer every time.
- **Notes to check before building:**
  - Confirm exact 4–5 tabs to pin in the bottom bar (admin vs staff visibility).
  - Account for mobile `env(safe-area-inset-bottom)` and ensure `<main>`, embedded iframes (`#billing-drawer`, `EmbedPortal.astro`), and floating actions don't overlap or clip behind the bottom bar.

## Completed

### 1. Fix Staff Firestore Permission Queries Missing `clinicId`
- **Status:** Done
- **Updated files:**
  1. [`src/js/lib/invoice-sync.js`](file:///d:/appointments/src/js/lib/invoice-sync.js): Added `fetchDocsByClinicAndPatient` so `reconcileUnbilledByPatient` queries `invoices` and `appointments` with `where('clinicId', '==', cid)` + `where('patientId', '==', pid)` in parallel across allowed `clinicIds`, deduplicated by `doc.id`.
  2. [`src/js/patients.js`](file:///d:/appointments/src/js/patients.js): Added `queryByClinicAndField` so `syncPatientDetails`, `checkPatientReferences`, and `mergePatients` scope `appointments`, `followUps`, `calls`, `invoices`, and `patients` (`referredByPatientId`) queries by `clinicId` across `me()?.clinicIds`, deduplicated by `doc.id`.
- **Clean BillBook URLs:** Verified `src/` has zero `billbook.asianhomeocare.in/*.html` URLs remaining.
