// ============================================================
// Billing Drawer (Iframe) — Invoices & Payments-In
// ============================================================

import { getActiveClinicId, clinicName } from './clinic-context.js';

let checkInterval = null;
let activeAppointmentId = null; // Which appointment we are billing
let activeMode = 'invoice';     // 'invoice' | 'payment-in'
let savedThisSession = false;   // Did we dispatch a save event for this open?

function buildDrawerUrl(mode, patientId = null, clinicId = null) {
  const base = mode === 'payment-in'
    ? 'https://billbook.asianhomeocare.in/payments-in.html'
    : 'https://billbook.asianhomeocare.in/invoice.html';
  const params = new URLSearchParams();
  if (patientId) params.set('patientId', patientId);
  if (clinicId) params.set('clinicId', clinicId);
  params.set('embed', 'true');
  return `${base}?${params.toString()}`;
}

export function openBillingDrawer(patientId = null, appointmentId = null, mode = 'invoice', clinicId = null) {
  const drawer = document.getElementById('billing-drawer');
  const iframe = document.getElementById('billing-iframe');
  const backdrop = document.getElementById('billing-backdrop');
  const titleEl = document.getElementById('billing-drawer-title');

  if (!drawer || !iframe || !backdrop) {
    console.error('Billing drawer elements not found');
    return;
  }

  const targetClinicId = clinicId || getActiveClinicId();

  activeMode = mode === 'payment-in' ? 'payment-in' : 'invoice';
  activeAppointmentId = appointmentId;
  savedThisSession = false;

  if (titleEl) {
    const label = activeMode === 'payment-in' ? 'BillBook — Payment In' : 'BillBook — Invoice';
    const cLabel = targetClinicId ? ` (${clinicName(targetClinicId)})` : '';
    titleEl.textContent = label + cLabel;
  }

  iframe.src = buildDrawerUrl(activeMode, patientId, targetClinicId);

  backdrop.classList.remove('hidden');
  setTimeout(() => {
    backdrop.classList.remove('opacity-0');
    backdrop.classList.add('opacity-100');
  }, 10);

  drawer.classList.remove('hidden', 'opacity-0', 'scale-95');
  drawer.classList.add('block', 'opacity-100', 'scale-100');

  if (checkInterval) clearInterval(checkInterval);
  checkInterval = setInterval(() => {
    try {
      const iframeUrl = iframe.contentWindow.location.href;
      const parsed = new URL(iframeUrl);

      if (activeMode === 'payment-in') {
        if (parsed.pathname.includes('payment-view.html')) {
          const paymentId = parsed.searchParams.get('id');
          if (!paymentId) return;

          savedThisSession = true;
          window.dispatchEvent(new CustomEvent('payment-saved', {
            detail: { paymentId, appointmentId: activeAppointmentId }
          }));

          closeBillingDrawer();
          if (window.showToast) window.showToast('Payment saved successfully', 'success');
        }
        return;
      }

      // If BillBook redirects to invoice-view.html, it means it saved
      if (iframeUrl.includes('invoice-view.html')) {
        const rawId = parsed.searchParams.get('id');
        if (!rawId) return;

        savedThisSession = true;
        window.dispatchEvent(new CustomEvent('invoice-saved', {
          detail: { invoiceId: rawId, appointmentId: activeAppointmentId }
        }));

        closeBillingDrawer();
        if (window.showToast) window.showToast('Invoice saved successfully', 'success');
      }
    } catch (e) {}
  }, 1000);
}

export function openPaymentInDrawer(patientId = null, appointmentId = null, clinicId = null) {
  openBillingDrawer(patientId, appointmentId, 'payment-in', clinicId);
}

export function closeBillingDrawer() {
  const drawer = document.getElementById('billing-drawer');
  const iframe = document.getElementById('billing-iframe');
  const backdrop = document.getElementById('billing-backdrop');

  if (!drawer || !iframe || !backdrop) return;

  // Capture the appointmentId for this close session so the 300ms
  // timeout can't clobber a newer open's activeAppointmentId.
  const closingApptId = activeAppointmentId;
  const wasSaved = savedThisSession;

  if (checkInterval) {
    clearInterval(checkInterval);
    checkInterval = null;
  }

  drawer.classList.remove('opacity-100', 'scale-100', 'block');
  drawer.classList.add('opacity-0', 'scale-95');

  backdrop.classList.remove('opacity-100');
  backdrop.classList.add('opacity-0');

  setTimeout(() => {
    backdrop.classList.add('hidden');
    drawer.classList.add('hidden');
    iframe.src = '';
    // Only clear if it still refers to the appointment we closed.
    if (activeAppointmentId === closingApptId) {
      activeAppointmentId = null;
    }
    activeMode = 'invoice';
  }, 300);

  // Notify listeners when the drawer was closed WITHOUT a save,
  // so the Day View can reset its cameFromFollowup flag.
  if (!wasSaved) {
    window.dispatchEvent(new CustomEvent('billing-drawer-closed', {
      detail: { appointmentId: closingApptId, mode: activeMode }
    }));
  }
}

// Listen for messages from the iframe (BillBook)
window.addEventListener('message', (event) => {
  if (event.origin !== 'https://billbook.asianhomeocare.in') return;

  if (event.data && event.data.action === 'closeBillingDrawer') {
    closeBillingDrawer();
  }

  if (event.data && event.data.action === 'paymentSaved') {
    savedThisSession = true;
    window.dispatchEvent(new CustomEvent('payment-saved', {
      detail: {
        paymentId: event.data.paymentId || 'saved',
        appointmentId: activeAppointmentId
      }
    }));
    closeBillingDrawer();
    if (window.showToast) {
      window.showToast('Payment saved successfully', 'success');
    }
  }

  if (event.data && event.data.action === 'invoiceSaved') {
    savedThisSession = true;
    window.dispatchEvent(new CustomEvent('invoice-saved', {
      detail: {
        invoiceId: event.data.invoiceId || 'saved',
        appointmentId: activeAppointmentId
      }
    }));
    closeBillingDrawer();
    if (window.showToast) {
      window.showToast('Invoice saved successfully', 'success');
    }
  }
});
