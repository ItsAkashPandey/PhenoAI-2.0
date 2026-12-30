// Runs the analysis on a few workers, one season each, and remembers every result, so going
// back to earlier settings or opening a project again never fits the same data twice.

import { load, save, trim } from '../lib/store.js';

const VERSION = 8; // raise when the engine changes, so saved results are fitted afresh
const SIZE = Math.max(1, Math.min(4, (navigator.hardwareConcurrency || 4) - 2));
const workers = [];
const waiting = new Map(); // id -> {resolve, reject}
let queue = [];
let seq = 0;
let latest = 0;
const recent = new Map();

function spawn() {
  const w = new Worker(new URL('../engine/fit-worker.js', import.meta.url), { type: 'module' });
  const slot = { w, id: 0 };
  w.onmessage = (e) => settle(slot, e.data.error ? new Error(e.data.error) : null, e.data.result);
  w.onerror = (e) => { e.preventDefault(); settle(slot, new Error(e.message || 'The fitting worker stopped.')); };
  workers.push(slot);
  return slot;
}
function settle(slot, error, result) {
  const p = waiting.get(slot.id);
  waiting.delete(slot.id);
  slot.id = 0;
  if (error) p?.reject(error); else p?.resolve(result);
  next();
}
function next() {
  while (queue.length) {
    const slot = workers.find((s) => !s.id) || (workers.length < SIZE ? spawn() : null);
    if (!slot) return;
    const job = queue.shift();
    slot.id = job.msg.id;
    slot.w.postMessage(job.msg);
  }
}
function send(msg) {
  const id = ++seq;
  return new Promise((resolve, reject) => {
    waiting.set(id, { resolve, reject });
    queue.push({ msg: { ...msg, id } });
    next();
  });
}

/** Short fingerprint of a series and its options (two 32-bit FNV hashes and the length). */
export function fitKey(points, options) {
  const text = JSON.stringify([VERSION, options, points.map((p) => [+p.t.toFixed(3), +p.v.toPrecision(7)])]);
  let a = 0x811c9dc5, b = 0x9747b28c;
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i);
    a = Math.imul(a ^ c, 0x01000193);
    b = Math.imul(b ^ c, 0x5bd1e995) + i;
  }
  return `fit|${(a >>> 0).toString(36)}${(b >>> 0).toString(36)}|${text.length}`;
}

function keep(key, result) {
  recent.delete(key);
  recent.set(key, result);
  if (recent.size > 12) recent.delete(recent.keys().next().value);
}

/** Resolves to the analysis, or to null when a newer request replaced this one. */
export async function runAnalysis(points, options, onProgress) {
  const mine = ++latest;
  const key = fitKey(points, options);
  const hit = recent.get(key) || await load('data', key);
  if (mine !== latest) return null;
  if (hit) { keep(key, hit); return structuredClone(hit); }
  for (const j of queue) { waiting.get(j.msg.id)?.resolve(null); waiting.delete(j.msg.id); }
  queue = [];
  const prep = await send({ points, options });
  if (mine !== latest || !prep) return null;
  const { parts, ...rest } = prep;
  let done = 0;
  const seasons = await Promise.all(parts.map((part, i) => send({ part, options: rest.options, seed: 11 + i }).then((r) => { if (mine === latest) onProgress?.(++done / parts.length); return r; })));
  if (mine !== latest) return null;
  const result = { ...rest, seasons: seasons.filter(Boolean) };
  keep(key, result);
  save('data', key, result).then(() => trim('data', 400));
  return structuredClone(result);
}
