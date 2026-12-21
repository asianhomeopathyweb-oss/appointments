// ============================================================
// UI Micro-Interaction Helpers (Pure visual polish)
// ============================================================

import { esc } from './format.js';

const lastPillRects = new WeakMap();

/**
 * Slides an indicator pill smoothly behind the currently active button inside `container`.
 * Works both for persistent buttons and containers whose innerHTML is re-rendered.
 */
export function syncSlidingPill(
  container,
  activeBtn,
  sliderClass = 'bg-blue-700 rounded-lg shadow-2xs'
) {
  if (!container || !activeBtn) return;

  container.classList.add('relative');
  let slider = container.querySelector('[data-pill-slider]');
  if (!slider) {
    slider = document.createElement('span');
    slider.setAttribute('data-pill-slider', '1');
    slider.setAttribute('aria-hidden', 'true');
    container.prepend(slider);
  }
  slider.className = `pill-slider ${sliderClass}`;

  const targetLeft = activeBtn.offsetLeft;
  const targetTop = activeBtn.offsetTop;
  const targetWidth = activeBtn.offsetWidth;
  const targetHeight = activeBtn.offsetHeight;
  if (!targetWidth || !targetHeight) return;

  const prev = lastPillRects.get(container);
  if (prev && (prev.left !== targetLeft || prev.width !== targetWidth || prev.top !== targetTop)) {
    slider.style.transition = 'none';
    slider.style.width = `${prev.width}px`;
    slider.style.height = `${prev.height}px`;
    slider.style.transform = `translate3d(${prev.left}px, ${prev.top}px, 0)`;
    void slider.offsetWidth;
    slider.style.transition = '';
  } else if (!prev) {
    slider.style.transition = 'none';
  }

  requestAnimationFrame(() => {
    slider.style.width = `${targetWidth}px`;
    slider.style.height = `${targetHeight}px`;
    slider.style.transform = `translate3d(${targetLeft}px, ${targetTop}px, 0)`;
    if (!prev) {
      requestAnimationFrame(() => {
        slider.style.transition = '';
      });
    }
  });

  lastPillRects.set(container, {
    left: targetLeft,
    top: targetTop,
    width: targetWidth,
    height: targetHeight
  });
}

/**
 * Checks if a phone string contains a valid 10-digit mobile number (allowing optional +91 / 0 / spaces).
 */
export function isValidTenDigitPhone(raw) {
  let digits = String(raw || '').replace(/\D/g, '');
  if (digits.length === 12 && digits.startsWith('91')) {
    digits = digits.slice(2);
  } else if (digits.length === 11 && digits.startsWith('0')) {
    digits = digits.slice(1);
  }
  return /^\d{10}$/.test(digits);
}

/**
 * Shows or hides a subtle green validation checkmark inside an input/select's `.relative` wrapper.
 */
export function setFieldValidTick(fieldEl, isValid, { rightOffsetClass = 'right-3' } = {}) {
  if (!fieldEl) return;
  const parent = fieldEl.parentElement;
  if (!parent) return;

  if (!parent.classList.contains('relative')) {
    parent.classList.add('relative');
  }

  fieldEl.classList.add(rightOffsetClass === 'right-8' ? 'pr-12' : 'pr-9');

  let tick = parent.querySelector(`[data-valid-tick-for="${fieldEl.id || 'field'}"]`);
  if (!tick) {
    tick = document.createElement('span');
    tick.setAttribute('data-valid-tick-for', fieldEl.id || 'field');
    tick.setAttribute('aria-hidden', 'true');
    tick.className = `valid-tick-icon pointer-events-none absolute ${rightOffsetClass} top-1/2 -translate-y-1/2 text-emerald-600 flex items-center justify-center opacity-0 scale-75`;
    tick.innerHTML = `<i class="bi bi-check-circle-fill text-[14px]"></i>`;
    parent.appendChild(tick);
  }

  if (isValid) {
    tick.classList.remove('opacity-0', 'scale-75');
    tick.classList.add('opacity-100', 'scale-100');
  } else {
    tick.classList.remove('opacity-100', 'scale-100');
    tick.classList.add('opacity-0', 'scale-75');
  }
}

/**
 * Morphs a submit/save button cleanly: 'idle' | 'saving' | 'saved'.
 */
export function morphButton(btn, mode, labelText) {
  if (!btn) return;
  if (btn.dataset.origHtml === undefined) {
    btn.dataset.origHtml = btn.innerHTML;
  }

  if (mode === 'saving') {
    btn.disabled = true;
    btn.dataset.morphedSaved = '';
    btn.innerHTML = `
      <span class="inline-flex items-center justify-center gap-2">
        <span class="w-3.5 h-3.5 border-2 border-current border-t-transparent rounded-full animate-spin shrink-0"></span>
        <span>${esc(labelText || 'Saving...')}</span>
      </span>`;
    return;
  }

  if (mode === 'saved') {
    btn.disabled = true;
    btn.dataset.morphedSaved = '1';
    btn.classList.add('!bg-emerald-600', '!border-emerald-600', '!text-white');
    btn.innerHTML = `
      <span class="inline-flex items-center justify-center gap-1.5">
        <i class="bi bi-check-lg text-[15px] leading-none"></i>
        <span>${esc(labelText || 'Saved')}</span>
      </span>`;
    return;
  }

  btn.dataset.morphedSaved = '';
  btn.classList.remove('!bg-emerald-600', '!border-emerald-600', '!text-white');
  if (btn.dataset.origHtml !== undefined) {
    btn.innerHTML = btn.dataset.origHtml;
  }
}

export function waitMs(ms = 900) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export function renderDayTableSkeleton(rows = 8) {
  let desktop = '';
  let mobile = '';
  for (let i = 0; i < rows; i++) {
    desktop += `
      <tr class="border-b border-hairline bg-surface">
        <td class="px-4 py-3"><div class="h-4 w-24 rounded-md skeleton-shimmer"></div></td>
        <td class="px-3 py-3"><div class="flex gap-1.5"><div class="h-4 w-10 rounded-md skeleton-shimmer"></div><div class="h-4 w-11 rounded-md skeleton-shimmer"></div></div></td>
        <td class="px-4 py-3"><div class="h-4 w-40 rounded-md skeleton-shimmer"></div></td>
        <td class="px-4 py-3 text-right"><div class="h-7 w-36 rounded-lg skeleton-shimmer ml-auto"></div></td>
      </tr>`;
    mobile += `
      <div class="flex items-center gap-2.5 px-3.5 py-3 bg-surface border-b border-hairline last:border-0">
        <div class="w-[58px] shrink-0"><div class="h-4 w-12 rounded skeleton-shimmer"></div></div>
        <div class="flex-1 min-w-0"><div class="h-4 w-36 rounded skeleton-shimmer"></div></div>
        <div class="shrink-0 flex gap-1"><div class="h-5 w-6 rounded skeleton-shimmer"></div><div class="h-5 w-6 rounded skeleton-shimmer"></div></div>
      </div>`;
  }
  return { desktop, mobile };
}

export function renderPatientListSkeleton(rows = 6) {
  let html = '';
  for (let i = 0; i < rows; i++) {
    html += `
      <div class="flex items-center gap-4 px-4 md:px-6 py-4 border-b border-hairline last:border-0 bg-surface">
        <div class="w-10 h-10 rounded-full skeleton-shimmer shrink-0"></div>
        <div class="flex-1 min-w-0 space-y-2">
          <div class="h-4 w-44 max-w-[70%] rounded skeleton-shimmer"></div>
          <div class="h-3 w-28 rounded skeleton-shimmer"></div>
        </div>
        <div class="w-4 h-4 rounded skeleton-shimmer shrink-0"></div>
      </div>`;
  }
  return html;
}

export function renderSearchDropdownSkeleton(rows = 3) {
  let html = '';
  for (let i = 0; i < rows; i++) {
    html += `
      <div class="px-4 py-3 border-b border-hairline last:border-b-0 bg-surface space-y-1.5">
        <div class="h-4 w-36 rounded skeleton-shimmer"></div>
        <div class="h-3 w-24 rounded skeleton-shimmer"></div>
      </div>`;
  }
  return html;
}
