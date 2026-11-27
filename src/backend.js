// Accounts and the submissions inbox, on Firebase Authentication and Cloud Firestore.
// The site is static, so the browser talks to Firebase directly; who may read or write
// what is enforced on Firebase's side by firestore.rules. The SDK loads only when needed.

import { CONFIG } from './config.js';

export const backendReady = () => !!CONFIG.firebase?.apiKey;

let fb = null; // one shared load, however many callers ask at once
/** Start loading the SDK early (a form got focus), so sending does not wait for it. */
export const warm = () => { if (backendReady()) sdk().catch(() => {}); };

function sdk() {
  if (!backendReady()) return Promise.reject(new Error('Sign-in is not set up on this site yet.'));
  // Firestore Lite: each read or write is one HTTPS request, no long-lived streaming channel
  fb ||= Promise.all([import('firebase/app'), import('firebase/auth'), import('firebase/firestore/lite')]).then(([app, A, F]) => {
    const a = app.initializeApp(CONFIG.firebase);
    return { A, F, auth: A.getAuth(a), db: F.getFirestore(a) };
  });
  fb.catch(() => { fb = null; });
  return fb;
}

const MESSAGES = {
  'auth/invalid-credential': 'Email or password is wrong.',
  'auth/wrong-password': 'Email or password is wrong.',
  'auth/user-not-found': 'No account with this email. Create one below.',
  'auth/email-already-in-use': 'An account with this email exists. Sign in instead.',
  'auth/weak-password': 'Use at least 8 characters.',
  'auth/invalid-email': 'Enter a valid email.',
  'auth/popup-closed-by-user': 'The Google window was closed before sign-in finished.',
  'auth/popup-blocked': 'The browser blocked the Google window. Allow pop-ups for this site and try again.',
  'auth/unauthorized-domain': 'This address is not on the sign-in allow list yet.',
  'auth/too-many-requests': 'Too many attempts. Wait a minute and try again.',
  'auth/network-request-failed': 'No connection to the sign-in service.',
  'permission-denied': 'This account has no access to that.',
};
export const explain = (err) => MESSAGES[err?.code] || err?.message || String(err);

// ---- accounts -----------------------------------------------------------------------
export async function onUser(cb) {
  if (!backendReady()) { cb(null); return () => {}; }
  const { A, auth } = await sdk();
  return A.onAuthStateChanged(auth, cb);
}

export async function currentUser() {
  if (!backendReady()) return null;
  const { auth } = await sdk();
  await auth.authStateReady();
  return auth.currentUser;
}

export async function signInGoogle() {
  const { A, auth } = await sdk();
  const p = new A.GoogleAuthProvider();
  p.setCustomParameters({ prompt: 'select_account' });
  return (await A.signInWithPopup(auth, p)).user;
}

export async function signInEmail(email, password) {
  const { A, auth } = await sdk();
  return (await A.signInWithEmailAndPassword(auth, email, password)).user;
}

export async function signUpEmail(email, password, name) {
  const { A, auth } = await sdk();
  const { user } = await A.createUserWithEmailAndPassword(auth, email, password);
  if (name) await A.updateProfile(user, { displayName: name });
  A.sendEmailVerification(user).catch(() => {});
  return user;
}

export async function resetPassword(email) {
  const { A, auth } = await sdk();
  await A.sendPasswordResetEmail(auth, email);
}

export async function signOut() {
  const { A, auth } = await sdk();
  await A.signOut(auth);
}

export async function deleteAccount() {
  const { F, db, auth } = await sdk();
  const u = auth.currentUser;
  if (!u) return;
  await F.deleteDoc(F.doc(db, 'profiles', u.uid));
  await u.delete();
}

// ---- profiles ---------------------------------------------------------------------------
export const PROFILE_FIELDS = ['name', 'email', 'photo', 'affiliation', 'position', 'country', 'dob', 'address', 'phone', 'interests', 'consent', 'provider', 'createdAt', 'updatedAt'];

export async function getProfile(uid) {
  const { F, db } = await sdk();
  const s = await F.getDoc(F.doc(db, 'profiles', uid));
  return s.exists() ? s.data() : null;
}

export async function saveProfile(user, data) {
  const { F, db } = await sdk();
  const ref = F.doc(db, 'profiles', user.uid);
  const old = await F.getDoc(ref);
  const clean = Object.fromEntries(Object.entries(data).filter(([k]) => PROFILE_FIELDS.includes(k)));
  await F.setDoc(ref, {
    ...clean,
    email: user.email,
    photo: user.photoURL || '',
    provider: user.providerData[0]?.providerId || 'password',
    updatedAt: F.serverTimestamp(),
    ...(old.exists() ? {} : { createdAt: F.serverTimestamp() }),
  }, { merge: true });
}

export async function isAdmin(uid) {
  const { F, db } = await sdk();
  try { return (await F.getDoc(F.doc(db, 'admins', uid))).exists(); } catch { return false; }
}

// ---- submissions ---------------------------------------------------------------------------
/** Store a form in the inbox. `fields` must be flat strings. */
export async function submit(type, subject, fields) {
  const { F, db, auth } = await sdk();
  await auth.authStateReady();
  const u = auth.currentUser;
  const flat = Object.fromEntries(Object.entries(fields).filter(([, v]) => v != null && v !== '').map(([k, v]) => [k, String(v).slice(0, 4000)]));
  const doc = {
    type, subject: subject.slice(0, 200), fields: flat, status: 'new', createdAt: F.serverTimestamp(), page: location.pathname.slice(0, 120),
    name: (flat.name || u?.displayName || '').slice(0, 200), email: (flat.email || u?.email || '').slice(0, 200),
  };
  if (u) doc.uid = u.uid;
  await F.addDoc(F.collection(db, 'submissions'), doc);
}

const asRow = (d) => ({ id: d.id, ...d.data(), createdAt: d.data().createdAt?.toDate?.() || null });

export async function mySubmissions(uid) {
  const { F, db } = await sdk();
  const q = F.query(F.collection(db, 'submissions'), F.where('uid', '==', uid), F.limit(50));
  return (await F.getDocs(q)).docs.map(asRow).sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0));
}

export async function allSubmissions() {
  const { F, db } = await sdk();
  const q = F.query(F.collection(db, 'submissions'), F.orderBy('createdAt', 'desc'), F.limit(500));
  return (await F.getDocs(q)).docs.map(asRow);
}

export async function updateSubmission(id, patch) {
  const { F, db } = await sdk();
  await F.updateDoc(F.doc(db, 'submissions', id), { ...patch, updatedAt: F.serverTimestamp() });
}

export async function deleteSubmission(id) {
  const { F, db } = await sdk();
  await F.deleteDoc(F.doc(db, 'submissions', id));
}

export async function allProfiles() {
  const { F, db } = await sdk();
  const q = F.query(F.collection(db, 'profiles'), F.orderBy('createdAt', 'desc'), F.limit(1000));
  return (await F.getDocs(q)).docs.map((d) => ({ uid: d.id, ...d.data(), createdAt: d.data().createdAt?.toDate?.() || null }));
}
