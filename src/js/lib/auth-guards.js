import { doc, getDoc } from "https://www.gstatic.com/firebasejs/10.12.2/firebase-firestore.js";
import { db } from './firebase-init.js';
import { onAuth, signOut } from './auth.js';
import { hydrateClinics, syncClinicStorageForUser } from './clinic-context.js';

let _me = null;
let _authPromise = null;
let _blockingRedirect = false;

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
