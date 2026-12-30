// One of a few helpers of the image worker: reads the frames it is handed and passes them back.

import { readFrame } from './decode.js';

self.onmessage = async (e) => {
  const { run, item, width } = e.data;
  try {
    const frame = await readFrame(item, width);
    self.postMessage({ run, id: item.id, frame }, [frame.rgb.buffer, ...(frame.ndvi ? [frame.ndvi.buffer] : [])]);
  } catch (err) {
    self.postMessage({ run, id: item.id, error: String(err?.message || err) });
  }
};
