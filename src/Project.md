# Project.md — Clinic Appointments & Front-Desk App

## 1. Tech Stack & Architecture
- **Frontend**: Astro pages (`src/pages/*.astro`) and Astro components (`src/components/*.astro`, `src/layouts/*.astro`) paired with vanilla JavaScript modules (`src/js/*.js`, `src/js/lib/*.js`).
- **Backend / Database**: Firebase Firestore. Scope clinic data to the active clinic (`getActiveClinicId()`; default/active clinic in context: `ah-ubl`).
- **Key Layout & Views**:
  - `src/layouts/AppLayout.astro` wraps `AppSidebar.astro` and `AppHeader.astro`, plus shared drawers (such as the billing drawer).
  - `src/components/AppSidebar.astro` handles desktop sidebar and mobile drawer navigation, clinic switcher slot, and role-gated links (`data-admin-only="true"`).
  - `src/pages/day.astro` + `src/js/day-view.js` manage the daily schedule, date strip, and pending calls.
  - `src/pages/book.astro` + `src/js/booking-flow.js` manage patient search/creation, appointment type/mode toggles, date strip, slot selection, and booking save.

## 2. UI & Design Conventions
- **Single-screen usability**: Avoid unnecessary vertical scrolling where possible; keep spacing clean and compact enough for desktop and mobile viewports.
- **Color & surface language**: Deep blue sidebar (`bg-blue-950` with `border-blue-900`), light/blue-tinted surfaces (`bg-surface`, `bg-blue-50`, `bg-blue-100`), and clear active states (`bg-blue-700` / `bg-blue-800` with white text).
- **Controls & sizing**:
  - Use rectangular/card-style inputs (`rounded-lg`) for search inputs rather than pill shapes.
  - Keep time slots medium-sized and easy to tap (`h-10`, `rounded-xl`) in a balanced grid that fits without excessive scrolling.
  - Give primary action buttons (such as `Book Appointment`) solid weight (`h-12`, `rounded-lg`) rather than looking like thin strips or faded bars.
- **Preserving behavior**: Do not change element IDs, event hooks, or JS state logic unless asked.

## 3. Domain & Data Rules
- **Soft delete first**: Standard removal sets `deleted: true` to preserve history and audit trails. Only use permanent `deleteDoc` when explicitly asked for manual cleanup.
- **Permissions vs. UI visibility**: `isAdmin()` controls which UI controls appear; actual read/write permissions are enforced by Firestore security rules.
- **Appointments, follow-ups & slot blocks**:
  - Follow-ups are reminders (not scheduled appointments) and can be marked booked when converted into an appointment.
  - Multi-slot appointments (`durationSlots > 1`) block overlapping slots; conflicts inside a multi-slot block require explicit same-family confirmation before booking.

## 4. Working & Safety Rules for AI Changes
- Ask for or inspect the relevant source file before editing; provide full updated file code when editing.
- Keep explanations short and plain-spoken first.
- For live data checks in the browser console, default to **read-only** scripts scoped to `getActiveClinicId()`; never include write or delete code unless explicitly requested.
- Do not guess or invent file paths, schemas, or unverified details—mark anything unconfirmed so it can be checked in the codebase.

## 5. Current Status & Open Checks
- **Recently refined**: `src/pages/day.astro`, `src/components/AppHeader.astro`, `src/js/day-view.js`, `src/pages/book.astro`, `src/js/booking-flow.js`, and `src/components/AppSidebar.astro`.
- **Verify in repo before editing**: Exact Firestore collection/document field names, exact `billing-drawer.js` / `clinic-switcher.js` wiring, and any recent edits on other pages (`patients`, `followups`, `calls`, `dashboard`).