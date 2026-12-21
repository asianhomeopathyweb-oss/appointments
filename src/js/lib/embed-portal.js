// ============================================================
// Embedded External Portal Helper (/attendance, /sales, /invoice)
// ============================================================

import { requireAuth, isAdmin } from './auth-guards.js';
import { getActiveClinicId } from './clinic-context.js';

function buildUrl(origin, basePath, clinicKey, clinicId, extraParams = null) {
  const qs = new URLSearchParams(extraParams || {});
  if (clinicKey && clinicId) qs.set(clinicKey, clinicId);
  const query = qs.toString();
  return `${origin}${basePath}${query ? `?${query}` : ''}`;
}

export function postClinicToEmbedIframe(iframe, clinicId) {
  const origin = iframe?.dataset?.embedOrigin;
  if (!iframe || !iframe.contentWindow || !origin || !clinicId) return;
  try {
    iframe.contentWindow.postMessage({ type: 'ah:setClinic', clinicId }, origin);
  } catch {}
}

export async function initEmbedPortal() {
  await requireAuth();

  const iframe = document.querySelector('iframe[data-embed-origin]');
  if (!iframe) return;

  if (iframe.dataset.adminOnly === 'true' && !isAdmin()) {
    location.replace('/day');
    return;
  }

  const origin = iframe.dataset.embedOrigin;
  const basePath = iframe.dataset.embedBase || '/';
  const embedKey = iframe.dataset.embedKey || 'embed';
  const embedVal = iframe.dataset.embedVal || 'true';
  const clinicKey = iframe.dataset.clinicKey || 'clinicId';
  const extLink = document.querySelector('[data-embed-external-link]');

  const syncExternalLink = (clinicId) => {
    if (extLink) {
      extLink.href = buildUrl(origin, basePath, clinicKey, clinicId);
    }
  };

  const initialClinicId = getActiveClinicId();
  syncExternalLink(initialClinicId);

  iframe.addEventListener('load', () => {
    const latestClinicId = getActiveClinicId();
    syncExternalLink(latestClinicId);
    postClinicToEmbedIframe(iframe, latestClinicId);
  });

  window.addEventListener('ah:clinic-switched', (e) => {
    const nextClinicId = e?.detail?.clinicId || getActiveClinicId();
    syncExternalLink(nextClinicId);
  });

  iframe.src = buildUrl(origin, basePath, clinicKey, initialClinicId, {
    [embedKey]: embedVal
  });
}
