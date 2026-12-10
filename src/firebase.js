/*
  PakAgriShare: Firebase connection (Firestore + Email/Password Authentication)
  ---------------------------------------------------------------------------
  Project: agri-share-70fb1 (Spark plan)

  Before the first deploy, in the Firebase console:
  1. Authentication > Sign-in method > enable "Email/Password".
     Optional: enable "Phone" too. Firebase only sends SMS codes on the Blaze
     (pay as you go) plan; on Spark the app shows a clear message and the
     farmer can use email instead.
  2. Firestore Database > Create database (asia-south1 is closest to Pakistan).
     This project uses the database ID "default" (see FIRESTORE_DATABASE_ID below).
  3. Firestore Database > pick the "default" database in the database dropdown >
     Rules: paste the contents of firestore.rules and Publish
     (or run: firebase deploy --only firestore:rules, which uses firebase.json).
  4. Authentication > Settings > Authorized domains: add your Vercel domain,
     for example agri-share.vercel.app (localhost is already allowed).

  Collections used by the app:
    machinery_listings   one document per machine listing
    indrive_requests     one document per live (InDrive mode) request
    bookings             one document per booking
    mandi_crops          one document per Agri-Market crop post
    admin_settings       "pilot": diesel rate and active provinces (admins write)
                         "security": admin password hash (founder writes, admins read)
                         "team": authorised team admin emails (founder writes)
    users                one profile per signed-up member (document id = auth uid)
    pending_demand_requests  farmer requests saved when no owner was available (zero-supply fallback)

  The web config below is not a secret: it only identifies the project.
  Security comes from the Firestore rules in firestore.rules.

  If Firebase is unreachable, the rules refuse a request, or Email/Password
  sign-in is not enabled yet, the app keeps working on localStorage.
*/
/* PERFORMANCE: the Firebase SDK (~260 KiB) is NOT imported up front. It is downloaded on first use,
   after the page has painted and the browser is idle, so the hero renders without waiting for it.
   Every function below keeps the same signature as before; listeners return an unsubscribe right
   away and attach once the SDK has loaded. */
let sdk = null;          // { app, fs, au } once loaded
let sdkPromise = null;
const idle = () => new Promise((resolve) => {
  if (typeof window === "undefined") return resolve();
  const go = () => resolve();
  const start = () => (window.requestIdleCallback ? window.requestIdleCallback(go, { timeout: 2000 }) : setTimeout(go, 600));
  if (document.readyState === "complete") start(); else window.addEventListener("load", start, { once: true });
});
function loadSdk() {
  if (!FIREBASE_ENABLED) return Promise.resolve(null);
  if (!sdkPromise) {
    sdkPromise = idle()
      .then(() => Promise.all([import("firebase/app"), import("firebase/firestore"), import("firebase/auth")]))
      .then(([app, fs, au]) => { sdk = { app, fs, au }; return sdk; })
      .catch((e) => { console.warn("[PakAgriShare] Firebase SDK could not load. Using localStorage only.", e); sdkPromise = null; return null; });
  }
  return sdkPromise;
}
// Start fetching early for actions the user triggers (sign in, etc.) without waiting for idle time
export function preloadFirebase() { return loadSdk(); }

export const firebaseConfig = {
  apiKey: "AIzaSyC32Nbbi1UDyFF8bul3OXfHIa9Oq5-WeuE",
  authDomain: "agri-share-70fb1.firebaseapp.com",
  projectId: "agri-share-70fb1",
  storageBucket: "agri-share-70fb1.firebasestorage.app",
  messagingSenderId: "317433822064",
  appId: "1:317433822064:web:a37f284d7ad39b9ffa2db5",
  measurementId: "G-LNDFZ67DQ0",
};

// Set to false to run the app on localStorage only (no cloud at all).
export const FIREBASE_ENABLED = true;

// Firestore database ID. This project's database was created with the ID "default"
// (a named database), NOT the built-in "(default)" one. Using the wrong ID means every
// listener waits forever and the app shows "Offline". Change this if you recreate the database.
export const FIRESTORE_DATABASE_ID = "default";

export const COL = {
  listings: "machinery_listings",
  requests: "indrive_requests",
  bookings: "bookings",
  mandi: "mandi_crops",
  settings: "admin_settings",
  users: "users",
  demand: "pending_demand_requests",
  leads: "unmatched_farmer_leads",
  contacts: "listing_contacts",
  reqContacts: "request_contacts",
  bookingContacts: "booking_contacts",
  demandContacts: "demand_contacts",
  cropContacts: "crop_contacts",
  cropMedia: "crop_media",
  cropOffers: "crop_offers",
  landListings: "land_listings",
  landRequests: "land_requests",
  landBookings: "land_bookings",
  landContacts: "land_contacts",
  landReqContacts: "land_request_contacts",
  prefs: "user_prefs", // per-member private settings (e.g. the Clear -> History archive)
  appSettings: "app_settings", // public app-wide settings: fuel_rates, company_payment (founder writes)
  commissionReceipts: "commission_receipts", // one per deal ("booking_<id>" / "land_<id>"): receipt photo, founder verifies
  bookingProofs: "booking_proofs", // photo / video work proofs for a machinery booking (farmer, owner, founder only)
  landProofs: "land_proofs", // photo / video handover proofs for a land lease (tenant, owner, founder only)
  agriWallets: "agri_wallets", // prepaid Agri-Wallet per member: { uid, balance, txns[] } (founder credits, member's deals debit)
  walletTopups: "wallet_topups", // top-up requests with receipt; founder verifies and credits the wallet
};

let app = null, auth = null;
// The Firestore instance for database "default" (FIRESTORE_DATABASE_ID). Exported as a live binding:
// it is set once the SDK has loaded (see init) and is equivalent to getFirestore(app, "default") plus the offline cache.
export let db = null;

async function init() {
  if (app) return true;
  const m = await loadSdk();
  if (!m) return false;
  if (app) return true;
  try {
    const { initializeApp, getApps } = m.app;
    const { initializeFirestore, getFirestore, persistentLocalCache, persistentMultipleTabManager, memoryLocalCache } = m.fs;
    app = getApps().length ? getApps()[0] : initializeApp(firebaseConfig);
    try {
      // Offline cache shared by all open tabs, so the app still loads data without network
      db = initializeFirestore(app, { ignoreUndefinedProperties: true, experimentalAutoDetectLongPolling: true, localCache: persistentLocalCache({ tabManager: persistentMultipleTabManager() }) }, FIRESTORE_DATABASE_ID);
    } catch (e) {
      try { db = initializeFirestore(app, { ignoreUndefinedProperties: true, experimentalAutoDetectLongPolling: true, localCache: memoryLocalCache() }, FIRESTORE_DATABASE_ID); } catch (e2) { db = getFirestore(app, FIRESTORE_DATABASE_ID); }
    }
    auth = m.au.getAuth(app);
    console.info(`[PakAgriShare] Firestore connected: project ${firebaseConfig.projectId}, database "${FIRESTORE_DATABASE_ID}"`);
    return true;
  } catch (e) {
    console.warn("[PakAgriShare] Firebase could not start. Using localStorage only.", e);
    app = null; db = null; auth = null;
    return false;
  }
}

export async function cloudAvailable() {
  return FIREBASE_ENABLED && init();
}
const unavailable = (msg = "Firebase unavailable", code = "unavailable") => Object.assign(new Error(msg), { code });

// Firestore rejects undefined, functions and NaN; a JSON round trip removes them.
const clean = (data) => JSON.parse(JSON.stringify(data));
const safeId = (id) => String(id).replace(/\//g, "_");

// Subscribe once the SDK is ready; the returned function works before and after that.
function lazySubscribe(subscribe, onError) {
  let unsub = null, cancelled = false;
  cloudAvailable().then((ok) => {
    if (cancelled) return;
    if (!ok) { if (onError) onError({ code: "unavailable" }); return; }
    try { unsub = subscribe(); } catch (e) { if (onError) onError(e); }
  });
  return () => { cancelled = true; if (unsub) { try { unsub(); } catch (e) { /* ignore */ } } };
}

/* Live listener on a collection.
   onData(list, { fromCache }) gets every document as { id, ...fields }.
   queries (optional): [[field, op, value], ...]. Each entry is its own query and the results are merged
   by id. Firestore rules are not filters, so a reader who may only see some documents (for example
   approved listings + their own) must ask for exactly those; an unfiltered query would be refused. */
export function watchCollection(name, onData, onError, queries) {
  return lazySubscribe(() => {
    const { onSnapshot, collection, query, where } = sdk.fs;
    const handle = (label) => (err) => { logFs("listen", label, err); if (onError) onError(err); };
    if (!queries || !queries.length) {
      return onSnapshot(
        collection(db, name),
        { includeMetadataChanges: true },
        (snap) => onData(snap.docs.map((d) => ({ ...d.data(), id: d.id })), { fromCache: snap.metadata.fromCache }),
        handle(name)
      );
    }
    const parts = queries.map(() => null), cached = queries.map(() => true), stamp = queries.map(() => 0);
    let tick = 0;
    const emit = () => {
      if (parts.some((x) => x === null)) return; // wait until every query has answered once
      // a document can match several queries (an owner's own approved listing); the query that answered most
      // recently has the freshest copy, so it wins. (A fixed order let a stale copy overwrite a fresh one, which
      // made the app see its own write "undone", write again, and loop.)
      const byId = new Map();
      parts.map((list, i) => [list, stamp[i]]).sort((x, y) => x[1] - y[1]).forEach(([list]) => list.forEach((d) => byId.set(d.id, d)));
      onData([...byId.values()], { fromCache: cached.some(Boolean) });
    };
    const unsubs = queries.map(([field, op, value], i) => onSnapshot(
      query(collection(db, name), where(field, op, value)),
      { includeMetadataChanges: true },
      (snap) => { parts[i] = snap.docs.map((d) => ({ ...d.data(), id: d.id })); cached[i] = snap.metadata.fromCache; stamp[i] = ++tick; emit(); },
      handle(`${name} where ${field} ${op} ${value}`)
    ));
    return () => unsubs.forEach((u) => { try { u(); } catch (e) { /* ignore */ } });
  }, onError);
}

export function watchDoc(name, id, onData, onError) {
  return lazySubscribe(() => {
    const { onSnapshot, doc } = sdk.fs;
    return onSnapshot(
      doc(db, name, safeId(id)),
      { includeMetadataChanges: true },
      (snap) => onData(snap.exists() ? snap.data() : null, { fromCache: snap.metadata.fromCache }),
      (err) => { logFs("listen", `${name}/${id}`, err); if (onError) onError(err); }
    );
  }, onError);
}

// One clean console line per Firestore failure: operation, path, database and error code
function logFs(op, path, e) {
  console.warn(`[PakAgriShare] Firestore ${op} ${FIRESTORE_DATABASE_ID}/${path} failed: ${(e && e.code) || "error"}${e && e.message ? " · " + e.message : ""}`);
}

export async function writeDoc(name, id, data) {
  if (!(await cloudAvailable())) throw unavailable();
  const { id: _drop, ...rest } = data || {};
  const { setDoc, doc } = sdk.fs;
  try { await setDoc(doc(db, name, safeId(id)), clean(rest)); }
  catch (e) { logFs("write", `${name}/${id}`, e); throw e; }
}

export async function removeDoc(name, id) {
  if (!(await cloudAvailable())) throw unavailable();
  const { deleteDoc, doc } = sdk.fs;
  try { await deleteDoc(doc(db, name, safeId(id))); }
  catch (e) { logFs("delete", `${name}/${id}`, e); throw e; }
}

export async function readDoc(name, id) {
  if (!(await cloudAvailable())) return null;
  const { getDoc, doc } = sdk.fs;
  try {
    const snap = await getDoc(doc(db, name, safeId(id)));
    return snap.exists() ? snap.data() : null;
  } catch (e) { logFs("read", `${name}/${id}`, e); throw e; }
}

/* Agri-Wallet: one atomic change to agri_wallets/{uid}.
   delta > 0 credits (founder only, per the rules), delta < 0 debits (the member, never below zero).
   txn = { id, kind, ref, note } is added to the newest-first ledger (kept to 50 entries).
   Resolves to the new balance; rejects with code "insufficient" if a debit would go below zero
   and "duplicate" if a txn with the same id is already in the ledger. */
export async function walletApply(uid, delta, txn) {
  if (!(await cloudAvailable())) throw unavailable();
  const { runTransaction, doc } = sdk.fs;
  const ref = doc(db, COL.agriWallets, safeId(uid));
  try {
    return await runTransaction(db, async (tx) => {
      const snap = await tx.get(ref);
      const cur = snap.exists() ? snap.data() : { uid, balance: 0, txns: [] };
      const txns = Array.isArray(cur.txns) ? cur.txns : [];
      if (txn && txn.id && txns.some((x) => x.id === txn.id)) { const e = new Error("duplicate"); e.code = "duplicate"; throw e; }
      const balance = Math.round((Number(cur.balance) || 0) + delta);
      if (balance < 0) { const e = new Error("insufficient"); e.code = "insufficient"; throw e; }
      const now = Date.now();
      const next = { uid, balance, updatedAt: now, txns: [{ ...(txn || {}), amount: Math.round(delta), at: now, balance }, ...txns].slice(0, 50) };
      tx.set(ref, clean(next));
      return balance;
    });
  } catch (e) {
    if (e && (e.code === "insufficient" || e.code === "duplicate")) throw e;
    logFs("wallet", `${COL.agriWallets}/${uid}`, e); throw e;
  }
}

/* ---------------- Authentication (Email/Password) ---------------- */
export function watchAuth(cb) {
  let unsub = null, cancelled = false;
  cloudAvailable().then((ok) => {
    if (cancelled) return;
    if (!ok) { cb(null); return; }
    try { unsub = sdk.au.onAuthStateChanged(auth, cb, () => cb(null)); } catch (e) { cb(null); }
  });
  return () => { cancelled = true; if (unsub) { try { unsub(); } catch (e) { /* ignore */ } } };
}

export async function fbSignUp(email, password, displayName) {
  if (!(await cloudAvailable())) throw unavailable();
  const cred = await sdk.au.createUserWithEmailAndPassword(auth, email, password);
  // not awaited: the name is also kept in the users profile, so sign-up never waits on it
  sdk.au.updateProfile(cred.user, { displayName }).catch(() => {});
  return cred.user;
}

export async function fbSignIn(email, password) {
  if (!(await cloudAvailable())) throw unavailable();
  const cred = await sdk.au.signInWithEmailAndPassword(auth, email, password);
  return cred.user;
}

export async function fbResetPassword(email) {
  if (!(await cloudAvailable())) throw unavailable();
  await sdk.au.sendPasswordResetEmail(auth, email);
}

/* Email verification: admin access requires a verified email (rules check email_verified) */
export async function fbSendVerification() {
  if (!(await cloudAvailable()) || !auth.currentUser) throw unavailable("Not signed in", "unauthenticated");
  await sdk.au.sendEmailVerification(auth.currentUser);
}
// Reload the signed-in user and refresh the ID token so new claims (email_verified) reach the rules
export async function fbRefreshUser() {
  if (!(await cloudAvailable()) || !auth.currentUser) return null;
  await auth.currentUser.reload();
  await auth.currentUser.getIdToken(true);
  return auth.currentUser;
}

export async function fbSignOut() {
  if (!(await cloudAvailable())) return;
  try { await sdk.au.signOut(auth); } catch (e) { /* already signed out */ }
}

/* Sign-out wipe: shut Firestore down and delete its offline cache (IndexedDB), which otherwise keeps
   the previous user's private documents (bookings, requests, crop posts) on this device. */
export async function fbWipeLocalCache() {
  if (!sdk || !db) return;
  try {
    await sdk.fs.terminate(db);
    await sdk.fs.clearIndexedDbPersistence(db);
  } catch (e) { console.warn("[PakAgriShare] Could not clear the Firestore offline cache:", e && (e.code || e.message)); }
}

/* ---------------- Phone OTP ----------------
   fbStartPhone("+923001234567", "recaptcha-box") sends the SMS code and returns a
   confirmation; fbConfirmPhone(confirmation, "123456") signs the user in.
   An invisible reCAPTCHA runs in the element with the given id. */
let verifier = null;
export async function fbStartPhone(phoneE164, containerId) {
  if (!(await cloudAvailable())) throw unavailable();
  try {
    if (verifier) { try { verifier.clear(); } catch (e) { /* ignore */ } verifier = null; }
    verifier = new sdk.au.RecaptchaVerifier(auth, containerId, { size: "invisible" });
    return await sdk.au.signInWithPhoneNumber(auth, phoneE164, verifier);
  } catch (e) {
    if (verifier) { try { verifier.clear(); } catch (e2) { /* ignore */ } verifier = null; }
    throw e;
  }
}

export async function fbConfirmPhone(confirmation, code) {
  const cred = await confirmation.confirm(code);
  return cred.user;
}
