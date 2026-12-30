// One small IndexedDB database shared by pages and workers. It keeps decoded frames, answers
// from slow data services, fitted results and Studio sessions, so nothing is worked out twice.
// Every call fails softly: without storage (private mode, quota) the site just recomputes.

const DB = 'phenoai';
const STORES = ['frames', 'data', 'sessions'];
let opening = null;

function open() {
  opening ||= new Promise((resolve, reject) => {
    const rq = indexedDB.open(DB, 1);
    rq.onupgradeneeded = () => {
      for (const s of STORES) if (!rq.result.objectStoreNames.contains(s)) rq.result.createObjectStore(s, { keyPath: 'k' }).createIndex('at', 'at');
    };
    rq.onsuccess = () => {
      const db = rq.result;
      db.onversionchange = () => { db.close(); opening = null; };
      db.onclose = () => { opening = null; };
      resolve(db);
    };
    rq.onerror = () => reject(rq.error);
    rq.onblocked = () => reject(new Error('Storage is busy.'));
  });
  opening.catch(() => { opening = null; });
  return opening;
}

const done = (rq) => new Promise((resolve, reject) => { rq.onsuccess = () => resolve(rq.result); rq.onerror = () => reject(rq.error); });

/** The saved value, or null when it is missing, unreadable or older than `maxAge` ms. */
export async function load(store, k, maxAge = Infinity) {
  try {
    const rec = await done((await open()).transaction(store).objectStore(store).get(k));
    return rec && Date.now() - rec.at <= maxAge ? rec.v : null;
  } catch { return null; }
}

export async function save(store, k, v) {
  try {
    const tx = (await open()).transaction(store, 'readwrite');
    tx.objectStore(store).put({ k, at: Date.now(), v });
    await new Promise((resolve, reject) => { tx.oncomplete = resolve; tx.onerror = tx.onabort = () => reject(tx.error); });
    return true;
  } catch { return false; }
}

export async function remove(store, k) {
  try { await done((await open()).transaction(store, 'readwrite').objectStore(store).delete(k)); } catch { /* nothing to remove */ }
}

/** All records of a store, newest first: [{k, at, v}]. For small stores only. */
export async function all(store) {
  try {
    const list = await done((await open()).transaction(store).objectStore(store).getAll());
    return list.sort((a, b) => b.at - a.at);
  } catch { return []; }
}

/** Keep the newest `max` records of a store. */
export async function trim(store, max) {
  try {
    const os = (await open()).transaction(store, 'readwrite').objectStore(store);
    let extra = (await done(os.count())) - max;
    if (extra <= 0) return;
    const rq = os.index('at').openCursor();
    rq.onsuccess = () => { const c = rq.result; if (c && extra-- > 0) { c.delete(); c.continue(); } };
  } catch { /* leave it */ }
}

export async function wipe() {
  try {
    const tx = (await open()).transaction(STORES, 'readwrite');
    for (const s of STORES) tx.objectStore(s).clear();
    await new Promise((resolve, reject) => { tx.oncomplete = resolve; tx.onerror = () => reject(tx.error); });
    return true;
  } catch { return false; }
}
