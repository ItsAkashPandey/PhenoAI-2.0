// Tables for download. One description of a table (columns with a key, a label and a type) is
// written as a formatted .xlsx sheet or as plain CSV. The .xlsx writer is a small zip with
// inline strings (deflated where the browser can), which opens in Excel, LibreOffice and Google Sheets.

const enc = new TextEncoder();

const CRC = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();
const crc32 = (buf) => {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) c = CRC[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
};

const deflate = typeof CompressionStream === 'function'
  ? async (data) => new Uint8Array(await new Response(new Blob([data]).stream().pipeThrough(new CompressionStream('deflate-raw'))).arrayBuffer())
  : null;

async function zip(files) {
  const parts = [];
  const central = [];
  let offset = 0;
  for (const [name, text] of files) {
    const raw = enc.encode(text);
    const nameB = enc.encode(name);
    const crc = crc32(raw);
    const data = deflate ? await deflate(raw) : raw;
    const method = deflate ? 8 : 0;
    const local = new DataView(new ArrayBuffer(30));
    local.setUint32(0, 0x04034b50, true); local.setUint16(4, 20, true); local.setUint16(8, method, true);
    local.setUint32(14, crc, true); local.setUint32(18, data.length, true); local.setUint32(22, raw.length, true);
    local.setUint16(26, nameB.length, true);
    parts.push(new Uint8Array(local.buffer), nameB, data);
    const cen = new DataView(new ArrayBuffer(46));
    cen.setUint32(0, 0x02014b50, true); cen.setUint16(4, 20, true); cen.setUint16(6, 20, true); cen.setUint16(10, method, true);
    cen.setUint32(16, crc, true); cen.setUint32(20, data.length, true); cen.setUint32(24, raw.length, true);
    cen.setUint16(28, nameB.length, true); cen.setUint32(42, offset, true);
    central.push(new Uint8Array(cen.buffer), nameB);
    offset += 30 + nameB.length + data.length;
  }
  const size = central.reduce((s, p) => s + p.length, 0);
  const end = new DataView(new ArrayBuffer(22));
  end.setUint32(0, 0x06054b50, true); end.setUint16(8, files.length, true); end.setUint16(10, files.length, true);
  end.setUint32(12, size, true); end.setUint32(16, offset, true);
  return new Blob([...parts, ...central, new Uint8Array(end.buffer)], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' });
}

const x = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]).replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, '');
const col = (i) => { let s = ''; i++; while (i) { const m = (i - 1) % 26; s = String.fromCharCode(65 + m) + s; i = Math.floor((i - 1) / 26); } return s; };

// Column types. Dates are day numbers since 1970 (UTC); Excel counts from 30 Dec 1899.
const TYPES = {
  text: { width: 14 },
  int: { fmt: '#,##0', width: 9 },
  num1: { fmt: '0.0', digits: 1, width: 9 },
  num2: { fmt: '0.00', digits: 2, width: 9 },
  num3: { fmt: '0.000', digits: 3, width: 9 },
  num4: { fmt: '0.0000', digits: 4, width: 10 },
  num5: { fmt: '0.00000', digits: 5, width: 11 },
  date: { fmt: 'yyyy-mm-dd', width: 12 },
  time: { fmt: 'yyyy-mm-dd hh:mm', width: 17 },
};
const NAMES = Object.keys(TYPES);
const isDate = (t) => t === 'date' || t === 'time';
const serial = (v, type) => (v == null || !isDate(type) ? v : type === 'date' ? Math.floor(v) + 25569 : +(v + 25569).toFixed(6));
const STYLE = { head: 1, title: 2, section: 3, wrap: 4, first: 5 };
const styleOf = (type) => (type && type !== 'text' ? STYLE.first + NAMES.indexOf(type) : 0);

/**
 * A table for download. columns: [{ key, label, type, get }]; `get` defaults to the record's
 * `key`. Columns without a single value are left out.
 */
export function table(name, records, columns) {
  const read = (c, r) => { const v = c.get ? c.get(r) : r[c.key]; return typeof v === 'number' && !Number.isFinite(v) ? null : v ?? null; };
  const cols = columns.filter((c) => c.always || records.some((r) => { const v = read(c, r); return v != null && v !== ''; }));
  return { name, columns: cols, rows: records.map((r) => cols.map((c) => read(c, r))) };
}

function cell(ref, v, style) {
  const s = style ? ` s="${style}"` : '';
  if (v == null || v === '') return style ? `<c r="${ref}"${s}/>` : '';
  if (typeof v === 'number') return `<c r="${ref}"${s}><v>${v}</v></c>`;
  return `<c r="${ref}"${s} t="inlineStr"><is><t xml:space="preserve">${x(v)}</t></is></c>`;
}
const sheetXml = (body, { cols, view = '', tail = '' }) => `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetViews><sheetView workbookViewId="0"${view}</sheetView></sheetViews><cols>${cols.map((w, i) => `<col min="${i + 1}" max="${i + 1}" width="${w}" customWidth="1"/>`).join('')}</cols><sheetData>${body}</sheetData>${tail}</worksheet>`;

function tableSheet({ columns, rows }) {
  const styles = columns.map((c) => styleOf(c.type));
  const head = columns.map((c, i) => cell(`${col(i)}1`, c.label || c.key, STYLE.head)).join('');
  const body = rows.map((r, ri) => `<row r="${ri + 2}">${r.map((v, i) => cell(`${col(i)}${ri + 2}`, serial(v, columns[i].type), v == null || v === '' ? 0 : styles[i])).join('')}</row>`).join('');
  const cols = columns.map((c, i) => {
    const type = TYPES[c.type || 'text'];
    const longest = c.type && c.type !== 'text' ? type.width : rows.slice(0, 200).reduce((m, r) => Math.max(m, String(r[i] ?? '').length + 2), 8);
    // the header may wrap over two lines
    const words = Math.max(...String(c.label || c.key).split(' ').map((w) => w.length)) + 3;
    return Math.min(48, Math.max(longest, words));
  });
  const last = `${col(columns.length - 1)}${rows.length + 1}`;
  const lines = Math.max(1, ...columns.map((c, i) => {
    let n = 1, used = 0;
    for (const w of String(c.label || c.key).split(' ')) { if (used && used + 1 + w.length > cols[i] - 2) { n++; used = w.length; } else used += (used ? 1 : 0) + w.length; }
    return n;
  }));
  return sheetXml(`<row r="1" ht="${lines * 15 + 6}" customHeight="1">${head}</row>${body}`, {
    cols,
    view: '><pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/>',
    tail: rows.length ? `<autoFilter ref="A1:${last}"/>` : '',
  });
}

/** A two-column sheet of facts: groups [[heading, [[label, value], ...]], ...]. */
function factSheet({ title, groups }) {
  const rows = [[cell('A1', title, STYLE.title)]];
  for (const [heading, facts] of groups) {
    rows.push([]);
    rows.push([cell(`A${rows.length + 1}`, heading, STYLE.section)]);
    for (const [k, v, type] of facts) {
      if (v == null || v === '') continue;
      const n = rows.length + 1;
      rows.push([cell(`A${n}`, k), cell(`B${n}`, serial(v, type), isDate(type) ? styleOf(type) : STYLE.wrap)]);
    }
  }
  return sheetXml(rows.map((r, i) => `<row r="${i + 1}">${r.join('')}</row>`).join(''), { cols: [34, 72], view: ' showGridLines="0">' });
}

const STYLES = (() => {
  const formats = NAMES.filter((n) => TYPES[n].fmt);
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><numFmts count="${formats.length}">${formats.map((n, i) => `<numFmt numFmtId="${164 + i}" formatCode="${x(TYPES[n].fmt)}"/>`).join('')}</numFmts>`
    + '<fonts count="4"><font><sz val="11"/><name val="Calibri"/></font><font><b/><sz val="11"/><name val="Calibri"/></font><font><b/><sz val="15"/><name val="Calibri"/></font><font><b/><sz val="11"/><color rgb="FF0F6B3A"/><name val="Calibri"/></font></fonts>'
    + '<fills count="3"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill><fill><patternFill patternType="solid"><fgColor rgb="FFE7F1EA"/><bgColor indexed="64"/></patternFill></fill></fills>'
    + '<borders count="2"><border><left/><right/><top/><bottom/><diagonal/></border><border><left/><right/><top/><bottom style="thin"><color rgb="FF9DB8A6"/></bottom><diagonal/></border></borders>'
    + '<cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>'
    + `<cellXfs count="${STYLE.first + NAMES.length}"><xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/>`
    + '<xf numFmtId="0" fontId="1" fillId="2" borderId="1" xfId="0" applyFont="1" applyFill="1" applyBorder="1" applyAlignment="1"><alignment vertical="center" wrapText="1"/></xf>'
    + '<xf numFmtId="0" fontId="2" fillId="0" borderId="0" xfId="0" applyFont="1"/><xf numFmtId="0" fontId="3" fillId="0" borderId="0" xfId="0" applyFont="1"/>'
    + '<xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0" applyAlignment="1"><alignment horizontal="left" vertical="top" wrapText="1"/></xf>'
    + `${NAMES.map((n) => `<xf numFmtId="${TYPES[n].fmt ? 164 + formats.indexOf(n) : 0}" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1" applyAlignment="1"><alignment horizontal="${isDate(n) ? 'left' : 'right'}"/></xf>`).join('')}</cellXfs>`
    + '<cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles></styleSheet>';
})();

/** sheets: tables from table(), or fact sheets { name, title, groups }. */
export function workbook(sheets) {
  const filters = sheets.map((s, i) => (s.groups || !s.rows.length ? '' : `<definedName name="_xlnm._FilterDatabase" localSheetId="${i}" hidden="1">'${x(s.name.replace(/'/g, "''"))}'!$A$1:$${col(s.columns.length - 1)}$${s.rows.length + 1}</definedName>`)).join('');
  return zip([
    ['[Content_Types].xml', `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>${sheets.map((_, i) => `<Override PartName="/xl/worksheets/sheet${i + 1}.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>`).join('')}</Types>`],
    ['_rels/.rels', '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>'],
    ['xl/workbook.xml', `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets>${sheets.map((s, i) => `<sheet name="${x(s.name.slice(0, 31))}" sheetId="${i + 1}" r:id="rId${i + 1}"/>`).join('')}</sheets>${filters ? `<definedNames>${filters}</definedNames>` : ''}</workbook>`],
    ['xl/_rels/workbook.xml.rels', `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${sheets.map((_, i) => `<Relationship Id="rId${i + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet${i + 1}.xml"/>`).join('')}<Relationship Id="rId${sheets.length + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/></Relationships>`],
    ['xl/styles.xml', STYLES],
    ...sheets.map((s, i) => [`xl/worksheets/sheet${i + 1}.xml`, s.groups ? factSheet(s) : tableSheet(s)]),
  ]);
}

/** Plain CSV with the column keys as header and ISO dates; the byte order mark keeps Excel on UTF-8. */
export function toCSV({ columns, rows }) {
  const text = (v, type) => {
    if (v == null) return '';
    if (type === 'date') return new Date(Math.floor(v) * 864e5).toISOString().slice(0, 10);
    if (type === 'time') return new Date(Math.round(v * 1440) * 6e4).toISOString().slice(0, 16).replace('T', ' ');
    if (typeof v === 'number') return String(+v.toFixed(Math.max(6, TYPES[type]?.digits || 0)));
    return /[",\r\n]/.test(v) ? `"${String(v).replace(/"/g, '""')}"` : String(v);
  };
  return `\ufeff${[columns.map((c) => text(c.key)), ...rows.map((r) => r.map((v, i) => text(v, columns[i].type)))].map((r) => r.join(',')).join('\r\n')}\r\n`;
}

/** A readable file name: letters of any script, digits, dots and dashes. */
export const fileName = (s) => s.normalize('NFKC').replace(/[^\p{L}\p{N}.-]+/gu, '-').replace(/-{2,}/g, '-').replace(/^[-.]+|[-.]+$/g, '').slice(0, 80) || 'phenoai';

export function download(blobOrText, name, type = 'text/csv;charset=utf-8') {
  const blob = blobOrText instanceof Blob ? blobOrText : new Blob([blobOrText], { type });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = name;
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 60000);
}
