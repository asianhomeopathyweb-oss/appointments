import { listClinics, getActiveClinicId, setActiveClinicId, clinicName } from './clinic-context.js';
import { esc } from './format.js';

let _docListenerBound = false;
let _renderSlotsRef = null;

export function initClinicSwitcher(user) {
  if (!user || !user.clinicIds || user.clinicIds.length === 0) return;

  const clinics = listClinics();
  if (clinics.length === 0) return;

  const renderAllSlots = () => {
    const activeId = getActiveClinicId();
    const active = clinics.find((c) => c.id === activeId) || clinics[0];
    const activeLabel = esc(active.shortName || active.name || clinicName(active.id));

    const renderSlot = (slotId) => {
      const slot = document.getElementById(slotId);
      if (!slot) return;

      const isSidebar = slotId === 'clinic-switcher-slot-sidebar' || slotId === 'clinic-switcher-slot-mobile-drawer';

      // If only 1 clinic, show a static chip/row
      if (clinics.length === 1) {
        slot.innerHTML = isSidebar
          ? `
            <div class="flex items-center gap-2 px-2.5 h-8 rounded-lg bg-white/[0.06] border border-white/10 text-slate-200 text-[12px] font-medium">
              <i class="bi bi-geo-alt text-[12px] text-emerald-300"></i>
              <span class="truncate">${activeLabel}</span>
            </div>`
          : `
            <span class="inline-flex items-center gap-1.5 px-3 h-8 rounded-full bg-surface text-ink-mute text-[12px] font-semibold border border-hairline">
              <i class="bi bi-geo-alt text-[12px] text-accent"></i>
              <span>${activeLabel}</span>
            </span>`;
        return;
      }

      // If multiple clinics, show a dropdown tailored to header vs. sidebar
      const uid = `cs-${slotId}`;
      slot.innerHTML = isSidebar
        ? `
          <div class="relative">
            <button type="button" id="${uid}-btn" class="w-full flex items-center justify-between gap-2 px-2.5 h-8 rounded-lg bg-white/[0.07] hover:bg-white/[0.12] border border-white/15 text-white text-[12px] font-medium transition-colors">
              <span class="flex items-center gap-2 min-w-0">
                <i class="bi bi-geo-alt text-[12px] text-emerald-300 shrink-0"></i>
                <span class="truncate">${activeLabel}</span>
              </span>
              <i class="bi bi-chevron-down text-[10px] text-slate-300 shrink-0"></i>
            </button>
            <div id="${uid}-menu" hidden class="absolute left-0 right-0 mt-1.5 z-50 rounded-xl bg-sidebar shadow-panel border border-white/15 py-1 overflow-hidden">
              ${clinics.map((c) => `
                <button type="button" data-clinic="${esc(c.id)}" class="w-full text-left px-3 py-2 text-[12px] font-medium hover:bg-white/10 transition-colors ${c.id === active.id ? 'text-emerald-300 bg-emerald-400/15 font-semibold' : 'text-slate-200'}">
                  ${esc(c.shortName || c.name)}
                </button>
              `).join('')}
            </div>
          </div>`
        : `
          <div class="relative">
            <button type="button" id="${uid}-btn" class="inline-flex items-center gap-1.5 px-3 h-8 rounded-full bg-white hover:bg-surface-hover border border-hairline text-ink text-[12px] font-bold transition-colors shadow-sm">
              <i class="bi bi-geo-alt text-accent"></i>
              <span>${activeLabel}</span>
              <i class="bi bi-chevron-down text-[10px] text-ink-faint"></i>
            </button>
            <div id="${uid}-menu" hidden class="absolute left-0 mt-2 z-50 min-w-[160px] rounded-xl bg-white shadow-xl border border-hairline py-1 overflow-hidden">
              ${clinics.map((c) => `
                <button type="button" data-clinic="${esc(c.id)}" class="w-full text-left px-4 py-2.5 text-[13px] font-semibold hover:bg-surface-hover transition-colors ${c.id === active.id ? 'text-accent bg-accent-soft/50' : 'text-ink'}">
                  ${esc(c.shortName || c.name)}
                </button>
              `).join('')}
            </div>
          </div>`;

      const btn = document.getElementById(`${uid}-btn`);
      const menu = document.getElementById(`${uid}-menu`);

      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        menu.hidden = !menu.hidden;
      });

      menu.addEventListener('click', (e) => {
        const target = e.target.closest('[data-clinic]');
        if (!target) return;
        const nextClinicId = target.dataset.clinic;
        setActiveClinicId(nextClinicId);

        const embedIframe = document.querySelector('iframe[data-embed-origin]');
        const embedOrigin = embedIframe?.dataset?.embedOrigin;
        if (embedIframe && embedIframe.contentWindow && embedOrigin) {
          try {
            embedIframe.contentWindow.postMessage(
              { type: 'ah:setClinic', clinicId: nextClinicId },
              embedOrigin
            );
          } catch {}
          window.dispatchEvent(new CustomEvent('ah:clinic-switched', { detail: { clinicId: nextClinicId } }));
          menu.hidden = true;
          renderAllSlots();
          return;
        }

        location.reload();
      });
    };

    renderSlot('clinic-switcher-slot-desktop');
    renderSlot('clinic-switcher-slot-mobile');
    renderSlot('clinic-switcher-slot-sidebar');
    renderSlot('clinic-switcher-slot-mobile-drawer');
  };

  _renderSlotsRef = renderAllSlots;
  renderAllSlots();

  if (!_docListenerBound) {
    _docListenerBound = true;
    window.addEventListener('ah:clinic-switched-external', () => {
      try { _renderSlotsRef && _renderSlotsRef(); } catch {}
    });
    document.addEventListener('click', (e) => {
      ['clinic-switcher-slot-desktop', 'clinic-switcher-slot-mobile', 'clinic-switcher-slot-sidebar', 'clinic-switcher-slot-mobile-drawer'].forEach((slotId) => {
        const slot = document.getElementById(slotId);
        const menu = document.getElementById(`cs-${slotId}-menu`);
        if (slot && menu && !slot.contains(e.target)) {
          menu.hidden = true;
        }
      });
    });
  }
}
