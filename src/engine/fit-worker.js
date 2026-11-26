import { analyze } from './analyze.js';

self.onmessage = (e) => {
  const { token, points, options } = e.data;
  try {
    const result = analyze(points, options, (p) => self.postMessage({ type: 'progress', token, progress: p }));
    self.postMessage({ type: 'result', token, result });
  } catch (err) {
    self.postMessage({ type: 'error', token, error: String(err?.message || err) });
  }
};
