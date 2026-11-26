// Minimal EXIF reader: capture time and GPS position from a JPEG header.

const TAGS = { DateTime: 0x0132, DateTimeOriginal: 0x9003, ExifIFD: 0x8769, GPSIFD: 0x8825 };

export function readExif(buffer) {
  const v = new DataView(buffer);
  if (v.byteLength < 4 || v.getUint16(0) !== 0xffd8) return null;
  let off = 2;
  while (off + 4 < v.byteLength) {
    const marker = v.getUint16(off);
    const len = v.getUint16(off + 2);
    if (marker === 0xffe1 && v.getUint32(off + 4) === 0x45786966) return parseTiff(v, off + 10);
    if ((marker & 0xff00) !== 0xff00) break;
    off += 2 + len;
  }
  return null;
}

function parseTiff(v, start) {
  const le = v.getUint16(start) === 0x4949;
  const u16 = (o) => v.getUint16(start + o, le);
  const u32 = (o) => v.getUint32(start + o, le);
  const out = {};
  const ascii = (o, n) => {
    let s = '';
    for (let i = 0; i < n - 1; i++) s += String.fromCharCode(v.getUint8(start + o + i));
    return s;
  };
  const rational = (o) => u32(o) / (u32(o + 4) || 1);
  const readIFD = (ifd, fn) => {
    if (ifd <= 0 || start + ifd + 2 > v.byteLength) return;
    const count = u16(ifd);
    for (let i = 0; i < count; i++) {
      const e = ifd + 2 + i * 12;
      if (start + e + 12 > v.byteLength) return;
      fn(u16(e), u16(e + 2), u32(e + 4), e + 8);
    }
  };
  try {
    readIFD(u32(4), (tag, type, count, valOff) => {
      if (tag === TAGS.DateTime) out.DateTime = ascii(u32(valOff), count);
      if (tag === TAGS.ExifIFD) readIFD(u32(valOff), (t2, _ty, c2, vo2) => {
        if (t2 === TAGS.DateTimeOriginal) out.DateTimeOriginal = ascii(u32(vo2), c2);
      });
      if (tag === TAGS.GPSIFD) {
        const g = {};
        readIFD(u32(valOff), (t2, _ty, c2, vo2) => {
          if (t2 === 1 || t2 === 3) g[t2] = String.fromCharCode(v.getUint8(start + vo2));
          if (t2 === 2 || t2 === 4) {
            const p = u32(vo2);
            g[t2] = rational(p) + rational(p + 8) / 60 + rational(p + 16) / 3600;
          }
        });
        if (g[2] != null && g[4] != null) {
          out.lat = g[1] === 'S' ? -g[2] : g[2];
          out.lon = g[3] === 'W' ? -g[4] : g[4];
        }
      }
    });
  } catch {
    // truncated or unusual header: keep whatever was read
  }
  const raw = out.DateTimeOriginal || out.DateTime;
  if (raw) {
    const m = raw.match(/(\d{4}):(\d{2}):(\d{2}) (\d{2}):(\d{2}):(\d{2})/);
    if (m) out.time = Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4], +m[5], +m[6]) / 864e5;
  }
  return out;
}

const PATTERNS = [
  /(\d{4})[_-](\d{2})[_-](\d{2})[_-](\d{2})[_-]?(\d{2})[_-]?(\d{2})/,
  /(\d{4})(\d{2})(\d{2})[_-]?(\d{2})(\d{2})(\d{2})/,
  /(\d{4})-(\d{2})-(\d{2}) at (\d{1,2})\.(\d{2})\.(\d{2})/,
];

/** Capture time from a file name; local camera time is kept as-is. */
export function timeFromName(name) {
  for (const p of PATTERNS) {
    const m = name.match(p);
    if (!m) continue;
    const [y, mo, d, h, mi, s] = m.slice(1).map(Number);
    if (y < 1990 || y > 2100 || mo < 1 || mo > 12 || d < 1 || d > 31 || h > 23 || mi > 59) continue;
    return Date.UTC(y, mo - 1, d, h, mi, s) / 864e5;
  }
  return null;
}
