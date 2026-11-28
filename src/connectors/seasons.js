// Date windows for processing a station archive: one crop season for cropland cameras,
// one calendar year for forest cameras. Crop windows follow the north Indian calendar
// and leave room for the bare-soil base before sowing and after harvest:
//   kharif rice: transplanted June–July, harvested October–November -> 1 Jun to 15 Nov
//   rabi wheat:  sown November, harvested March–April               -> 16 Nov to 15 May

const CROP_WINDOWS = {
  rice: (y) => ({ label: `Rice, kharif ${y}`, months: 'Jun to Nov', from: `${y}-06-01`, to: `${y}-11-15` }),
  wheat: (y) => ({ label: `Wheat, rabi ${y}–${String(y + 1).slice(2)}`, months: 'Nov to May', from: `${y}-11-16`, to: `${y + 1}-05-15` }),
};

const day = (s) => `${s.slice(0, 4)}-${s.slice(5, 7)}-${s.slice(8, 10)}`;

/**
 * Windows for one camera of the archive index, newest first, clipped to the images that
 * exist. `station` is the entry from stations.json (kind, crops).
 * Returns [{label, months, from, to, partial}].
 */
export function archiveWindows(camera, station, max = 4) {
  const first = day(camera.first), last = day(camera.last);
  const y0 = +first.slice(0, 4) - 1, y1 = +last.slice(0, 4);
  const out = [];
  for (let y = y1; y >= y0; y--) {
    const wins = station?.kind === 'cropland'
      ? (station.crops || ['rice', 'wheat']).map((c) => CROP_WINDOWS[c]?.(y)).filter(Boolean).reverse()
      : [{ label: `Year ${y}`, months: 'Jan to Dec', from: `${y}-01-01`, to: `${y}-12-31` }];
    for (const w of wins) {
      if (w.to < first || w.from > last) continue;
      const from = w.from < first ? first : w.from, to = w.to > last ? last : w.to;
      // skip slivers: less than a quarter of the window has images
      if ((Date.parse(to) - Date.parse(from)) / (Date.parse(w.to) - Date.parse(w.from)) < 0.25) continue;
      out.push({ ...w, from, to, partial: from !== w.from || to !== w.to });
    }
  }
  return out.sort((a, b) => (a.from < b.from ? 1 : -1)).slice(0, max);
}
