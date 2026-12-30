import { prepare, fitSeason } from './analyze.js';

self.onmessage = (e) => {
  const { id, points, options, part, seed } = e.data;
  try {
    self.postMessage({ id, result: part ? fitSeason(part, options, seed) : prepare(points, options) });
  } catch (err) {
    self.postMessage({ id, error: String(err?.message || err) });
  }
};
