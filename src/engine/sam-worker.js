// Segment Anything 2.1 (Hiera tiny) in a worker. The image is encoded once; every
// click after that only runs the small prompt decoder, so the mask follows the
// user's include and exclude points in well under a second.

import { env, AutoProcessor, Sam2Model, RawImage } from '@huggingface/transformers';

const MODEL = 'onnx-community/sam2.1-hiera-tiny-ONNX';
env.allowLocalModels = false;
env.useBrowserCache = true;

let model = null;
let processor = null;
let device = 'wasm';
let current = null; // { key, emb, sizes, w, h }

const post = (m, transfer) => self.postMessage(m, transfer || []);

async function load(token) {
  if (model) return;
  let gpu = null;
  try { gpu = await navigator.gpu?.requestAdapter(); } catch { gpu = null; }
  const f16 = !!gpu?.features?.has('shader-f16');
  device = gpu ? 'webgpu' : 'wasm';
  const dtype = gpu
    ? { vision_encoder: f16 ? 'fp16' : 'q4', prompt_encoder_mask_decoder: f16 ? 'fp16' : 'fp32' }
    : { vision_encoder: 'q8', prompt_encoder_mask_decoder: 'fp32' };
  const files = new Map();
  const progress_callback = (p) => {
    if (p.status !== 'progress' || !p.total) return;
    files.set(p.file, [p.loaded, p.total]);
    let a = 0, b = 0;
    for (const [l, t] of files.values()) { a += l; b += t; }
    post({ type: 'progress', token, loaded: a, total: b });
  };
  processor = await AutoProcessor.from_pretrained(MODEL);
  model = await Sam2Model.from_pretrained(MODEL, { device, dtype, progress_callback });
}

self.onmessage = async (e) => {
  const msg = e.data;
  try {
    if (msg.type === 'embed') {
      await load(msg.token);
      if (current?.key !== msg.key) {
        post({ type: 'stage', token: msg.token, label: 'Encoding the frame' });
        const blob = msg.src instanceof Blob ? msg.src : await (await fetch(msg.src)).blob();
        let image = await RawImage.fromBlob(blob);
        const long = Math.max(image.width, image.height);
        if (long > 1280) image = await image.resize(Math.round((image.width / long) * 1280), Math.round((image.height / long) * 1280));
        const inputs = await processor(image);
        const emb = await model.get_image_embeddings(inputs);
        current = { key: msg.key, emb, sizes: inputs.reshaped_input_sizes, w: image.width, h: image.height };
      }
      post({ type: 'embedded', token: msg.token, device });
      return;
    }
    if (msg.type === 'decode') {
      if (!current || current.key !== msg.key) throw new Error('The frame is not encoded yet.');
      const { w, h, emb, sizes } = current;
      const pts = msg.points.map(([x, y]) => [x * w, y * h]);
      const input_points = processor.reshape_input_points([[pts]], [[h, w]], sizes);
      const input_labels = processor.image_processor.add_input_labels([[msg.labels]], input_points);
      const out = await model({ ...emb, input_points, input_labels });
      const masks = await processor.post_process_masks(out.pred_masks, [[msg.outH, msg.outW]], sizes);
      const scores = out.iou_scores.data;
      let best = 0;
      for (let i = 1; i < scores.length; i++) if (scores[i] > scores[best]) best = i;
      const n = msg.outW * msg.outH;
      const mask = new Uint8Array(masks[0].data.subarray(best * n, best * n + n));
      post({ type: 'decoded', token: msg.token, mask, score: scores[best] }, [mask.buffer]);
      return;
    }
  } catch (err) {
    post({ type: 'error', token: msg.token, error: String(err?.message || err) });
  }
};
