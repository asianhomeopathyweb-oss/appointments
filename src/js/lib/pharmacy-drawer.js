// ============================================================
// Pharmacy Drawer (Iframe)
// ============================================================

import { getActiveClinicId } from './clinic-context.js';

const PHARMACY_ORIGIN = 'https://pharmacy.asianhomeocare.in';

/**
 * Opens the full-screen Pharmacy iframe drawer for `stock` or `orders`,
 * passing `?embed=1` and the currently active Appointments clinic (`&clinic=...`).
 * @param {'stock'|'orders'} [page='stock']
 */
export function openPharmacyDrawer(page = 'stock') {
  const drawer = document.getElementById('pharmacy-drawer');
  const iframe = document.getElementById('pharmacy-iframe');
  const backdrop = document.getElementById('pharmacy-backdrop');
  const titleEl = document.getElementById('pharmacy-drawer-title');

  if (!drawer || !iframe || !backdrop) {
    console.error('Pharmacy drawer elements not found');
    return;
  }

  const targetPage = page === 'orders' ? 'orders' : 'stock';
  if (titleEl) {
    titleEl.textContent =
      targetPage === 'orders' ? 'Pharmacy — Orders' : 'Pharmacy — Stock';
  }

  const clinicId = getActiveClinicId();
  const qs = new URLSearchParams({ embed: '1' });
  if (clinicId) qs.set('clinic', clinicId);

  iframe.src = `${PHARMACY_ORIGIN}/${targetPage}?${qs.toString()}`;

  backdrop.classList.remove('hidden');
  setTimeout(() => {
    backdrop.classList.remove('opacity-0');
    backdrop.classList.add('opacity-100');
  }, 10);

  drawer.classList.remove('hidden', 'opacity-0', 'scale-95');
  drawer.classList.add('block', 'opacity-100', 'scale-100');
}

export function closePharmacyDrawer() {
  const drawer = document.getElementById('pharmacy-drawer');
  const iframe = document.getElementById('pharmacy-iframe');
  const backdrop = document.getElementById('pharmacy-backdrop');

  if (!drawer || !iframe || !backdrop) return;

  drawer.classList.remove('opacity-100', 'scale-100', 'block');
  drawer.classList.add('opacity-0', 'scale-95');

  backdrop.classList.remove('opacity-100');
  backdrop.classList.add('opacity-0');

  setTimeout(() => {
    backdrop.classList.add('hidden');
    drawer.classList.add('hidden');
    iframe.src = '';
  }, 300);
}
