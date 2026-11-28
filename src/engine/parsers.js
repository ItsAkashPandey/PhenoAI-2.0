// Readers for the tabular files people actually have: PhenoCam summary CSVs,
// PhenoAI exports, Campbell TOA5 logger files, AmeriFlux / FLUXNET tables and
// any CSV with a date column.

import { dayNumber } from './series.js';

export function splitCSV(text) {
  const lines = text.replace(/\r/g, '').split('\n');
  const sample = lines.find((l) => l && !l.startsWith('#')) || '';
  const delim = [',', ';', '\t'].map((d) => [d, sample.split(d).length]).sort((a, b) => b[1] - a[1])[0][0];
  const rows = [];
  const comments = [];
  for (const line of lines) {
    if (!line.trim()) continue;
    if (line.startsWith('#')) { comments.push(line.replace(/^#\s?/, '')); continue; }
    const cells = [];
    let cur = '';
    let q = false;
    for (let i = 0; i < line.length; i++) {
      const c = line[i];
      if (c === '"') { if (q && line[i + 1] === '"') { cur += '"'; i++; } else q = !q; }
      else if (c === delim && !q) { cells.push(cur); cur = ''; }
      else cur += c;
    }
    cells.push(cur);
    rows.push(cells.map((s) => s.trim()));
  }
  return { rows, comments, delim };
}

const MISSING = new Set(['', 'NA', 'NaN', 'nan', 'null', '-9999', '-9999.0', '-9999.00', '-6999', 'None']);
const num = (s) => (MISSING.has(s) ? NaN : Number(s));

function parseStamp(s) {
  if (!s) return NaN;
  if (/^\d{12}$/.test(s)) return Date.UTC(+s.slice(0, 4), +s.slice(4, 6) - 1, +s.slice(6, 8), +s.slice(8, 10), +s.slice(10, 12)) / 864e5;
  if (/^\d{8}$/.test(s)) return Date.UTC(+s.slice(0, 4), +s.slice(4, 6) - 1, +s.slice(6, 8)) / 864e5;
  if (/^\d{4}-\d{2}-\d{2}/.test(s)) return dayNumber(s.replace(' ', 'T'));
  const m = s.match(/^(\d{1,2})[/.-](\d{1,2})[/.-](\d{4})(?:\s+(\d{1,2}):(\d{2}))?/);
  if (m) return Date.UTC(+m[3], +m[2] - 1, +m[1], +(m[4] || 0), +(m[5] || 0)) / 864e5;
  const t = Date.parse(s);
  return Number.isFinite(t) ? t / 864e5 : NaN;
}

function table(header, body, timeCol, extra = {}) {
  const ti = header.indexOf(timeCol);
  const t = body.map((r) => parseStamp(r[ti]));
  const columns = [];
  const data = {};
  header.forEach((h, i) => {
    if (i === ti) return;
    const vals = body.map((r) => num(r[i]));
    const finite = vals.filter(Number.isFinite).length;
    if (finite >= Math.max(3, body.length * 0.05)) { columns.push(h); data[h] = vals; }
  });
  return { t, columns, data, ...extra };
}

export function parseTable(text, name = '') {
  const head = text.slice(0, 400);
  if (head.startsWith('"TOA5"') || head.startsWith('TOA5')) {
    const { rows } = splitCSV(text);
    const meta = rows[0];
    const header = rows[1];
    const units = rows[2];
    const body = rows.slice(4);
    const r = table(header, body, 'TIMESTAMP', { kind: 'Campbell TOA5 logger', station: meta[1], logger: meta[2] });
    r.units = Object.fromEntries(header.map((h, i) => [h, units[i]]));
    return r;
  }
  const { rows, comments } = splitCSV(text);
  if (!rows.length) throw new Error('The file has no rows.');
  const header = rows[0].map((h) => h.replace(/^\uFEFF/, ''));
  const body = rows.slice(1).filter((r) => r.length >= header.length - 1);
  const lower = header.map((h) => h.toLowerCase());

  if (comments.some((c) => /summary product timeseries/i.test(c)) && lower.includes('date')) {
    const meta = {};
    for (const c of comments) {
      const m = c.match(/^([A-Za-z ]+):\s*(.+)$/);
      if (m) meta[m[1].trim().toLowerCase()] = m[2].trim();
    }
    return table(header, body, header[lower.indexOf('date')], { kind: 'PhenoCam summary', meta, preferred: 'gcc_90' });
  }
  if (lower.includes('timestamp_start')) {
    const flux = table(header, body, header[lower.indexOf('timestamp_start')], { kind: 'AmeriFlux / FLUXNET (half-hourly)' });
    flux.preferred = ['GPP_NT_VUT_REF', 'GPP_PI', 'GPP_DT_VUT_REF', 'NEE_VUT_REF', 'NEE_PI', 'FC', 'LE'].find((c) => flux.columns.includes(c));
    return flux;
  }
  if (lower[0] === 'timestamp' && /^\d{8}$/.test(body[0]?.[0] || '')) {
    const flux = table(header, body, header[0], { kind: 'FLUXNET (daily)' });
    flux.preferred = ['GPP_NT_VUT_REF', 'GPP_DT_VUT_REF', 'NEE_VUT_REF', 'LE_F_MDS'].find((c) => flux.columns.includes(c));
    return flux;
  }
  const timeIdx = lower.findIndex((h) => /^(date|datetime|timestamp|time|date_time|day)$/.test(h)) >= 0
    ? lower.findIndex((h) => /^(date|datetime|timestamp|time|date_time|day)$/.test(h))
    : lower.findIndex((h) => /date|time/.test(h));
  if (timeIdx < 0) throw new Error(`No date column found in ${name || 'the file'}. Add a column named "date".`);
  const r = table(header, body, header[timeIdx], { kind: 'Table' });
  r.preferred = r.columns.find((c) => /^gcc(_90)?$/i.test(c)) || r.columns.find((c) => /gcc/i.test(c)) || r.columns[0];
  return r;
}

/** Daily means of one column (sums for precipitation-like columns). */
export function dailyColumn(tbl, column, how = /rain|precip|_tot$|^p$/i.test(column) ? 'sum' : 'mean') {
  const vals = tbl.data[column];
  const bins = new Map();
  tbl.t.forEach((t, i) => {
    const v = vals[i];
    if (!Number.isFinite(t) || !Number.isFinite(v)) return;
    const d = Math.floor(t);
    if (!bins.has(d)) bins.set(d, []);
    bins.get(d).push(v);
  });
  return [...bins.entries()].sort((a, b) => a[0] - b[0]).map(([d, a]) => ({
    t: d,
    v: how === 'sum' ? a.reduce((s, x) => s + x, 0) : a.reduce((s, x) => s + x, 0) / a.length,
    n: a.length,
  }));
}
