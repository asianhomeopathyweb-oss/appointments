import { doc, getDoc } from "https://www.gstatic.com/firebasejs/10.12.2/firebase-firestore.js";
import { db } from './firebase-init.js';
import { onAuth, signOut } from './auth.js';
import { hydrateClinics, syncClinicStorageForUser } from './clinic-context.js';

let _me = null;
let _authPromise = null;
let _blockingRedirect = false;
let _storageSyncBound = false;

function bindMultiTabSync() {
  if (_storageSyncBound) return;
  _storageSyncBound = true;

  window.addEventListener('storage', (e) => {
    if (!_me) return;

    // Another tab signed in as a different user on this shared browser
    if (e.key === 'ah.lastUid' && e.newValue && e.newValue !== _me.uid) {
      location.reload();
      return;
    }

    // Another tab switched the active clinic
    if (e.key === 'ah.activeClinicId' && e.newValue && Array.isArray(_me.clinicIds) && _me.clinicIds.includes(e.newValue)) {
      const embedIframe = document.querySelector('iframe[data-embed-origin]');
      const embedOrigin = embedIframe?.dataset?.embedOrigin;
      if (embedIframe && embedIframe.contentWindow && embedOrigin) {
        try {
          embedIframe.contentWindow.postMessage(
            { type: 'ah:setClinic', clinicId: e.newValue },
            embedOrigin
          );
        } catch {}
        window.dispatchEvent(new CustomEvent('ah:clinic-switched', { detail: { clinicId: e.newValue } }));
        window.dispatchEvent(new CustomEvent('ah:clinic-switched-external'));
        return;
      }
      location.reload();
    }
  });
}

export function requireAuth() {
  if (_me) return Promise.resolve(_me);
  if (_authPromise) return _authPromise;
  _authPromise = new Promise((resolve) => {
    onAuth(async (user) => {
      if (_blockingRedirect) return;
      if (!user) {
        _authPromise = null;
        const here = encodeURIComponent(location.pathname + location.search);
        location.replace(`/login?next=${here}`);
        return;
      }
      try {
        syncClinicStorageForUser(user.uid);
        const snap = await getDoc(doc(db, 'users', user.uid));
        if (!snap.exists()) {
          _blockingRedirect = true;
          _authPromise = null;
          try { await signOut(); } catch {}
          location.replace('/login?error=no-profile');
          return;
        }
        const data = snap.data();
        if (data.isActive === false) {
          _blockingRedirect = true;
          _authPromise = null;
          try { await signOut(); } catch {}
          location.replace('/login?error=no-profile');
          return;
        }
        const profile = {
          uid: user.uid,
          email: user.email || '',
          name: data.name || user.email || 'User',
          role: data.role === 'admin' ? 'admin' : 'staff',
          clinicIds: Array.isArray(data.clinicIds) ? data.clinicIds : [],
          defaultClinicId: typeof data.defaultClinicId === 'string' ? data.defaultClinicId.trim() : '',
          homeClinicId: typeof data.homeClinicId === 'string' ? data.homeClinicId.trim() : ''
        };
        await hydrateClinics(profile);
        _me = profile;
        bindMultiTabSync();
        resolve(_me);
      } catch (err) {
        console.error('[auth-guards] profile fetch failed:', err);
        _authPromise = null;
        location.replace('/login?error=no-profile');
      }
    });
  });
  return _authPromise;
}

export function me() { return _me; }
export function isAdmin() { return _me?.role === 'admin'; }
export function isStaff() { return _me?.role === 'staff'; }
export function belongsTo(clinicId) {
  return Array.isArray(_me?.clinicIds) && _me.clinicIds.includes(clinicId);
}
