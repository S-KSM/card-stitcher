// ONNX (silueta) enhance: the model finds the card in the photo, then the classical
// backend straightens and crops it. ORT inference runs via env.wasm.proxy (its own
// worker), so the main thread only does light canvas work and the corner fit.
//
// The mask only ever places corners. The model separates an object from what is around
// it; asked about a page that is already cropped, it takes the paper for background,
// and fading what it rejects erases the handwriting.
import type { PageAsset } from '../../types/card';
import { getBlob } from '../db';
import { classicalBackend } from './classical';
import { quadArea } from './geometry';
import { quadFromMask } from './mask-quad';
import type { EnhanceBackend, EnhanceMeta, EnhanceOptions, EnhanceResult } from './types';

const MODEL_ID = 'silueta';
// scripts/vendor.mjs writes these. The model is in pieces because Cloudflare
// Pages refuses files over 25 MiB.
const MODEL_SHA256 = '75da6c8d2f8096ec743d071951be73b4a8bc7b3e51d9a6625d63644f90ffeedb';
const MODEL_PARTS = [0, 1].map((i) => `/models/silueta-75da6c8d.onnx.part${i}`);
const ORT_PATH = '/vendor/onnxruntime-web-1.20.0/';
const INPUT_SIZE = 320;

interface OrtTensor {
  data: Float32Array;
}
interface OrtInferenceSession {
  inputNames: string[];
  outputNames: string[];
  run(feeds: Record<string, OrtTensor>): Promise<Record<string, OrtTensor>>;
}
interface OrtRuntime {
  env: {
    wasm: {
      wasmPaths: string;
      proxy?: boolean;
      numThreads?: number;
      simd?: boolean;
    };
  };
  Tensor: new (type: string, data: Float32Array, dims: number[]) => OrtTensor;
  InferenceSession: {
    create(
      buffer: ArrayBuffer,
      options: { executionProviders: string[] },
    ): Promise<OrtInferenceSession>;
  };
}

// Both keep a success only. A kept failure would answer every later try without
// fetching again.
let ortPromise: Promise<OrtRuntime> | null = null;
let sessionPromise: Promise<OrtInferenceSession> | null = null;
let ortFailures = 0;

// ORT remembers a failed start for as long as its module lives, so the next try has
// to import it from another address.
function dropOrt(): void {
  ortPromise = null;
  ortFailures += 1;
}

async function loadOrt(): Promise<OrtRuntime> {
  if (!ortPromise) {
    ortPromise = (async () => {
      // A full URL, because the dev server rejects importing a public/ file by path.
      const base = new URL(ORT_PATH, location.origin).href;
      // ORT starts its worker from this same URL, and a worker takes its policy from
      // its own cached response: the stamp is what delivers a changed _headers to it.
      const retry = ortFailures ? `&retry=${ortFailures}` : '';
      const url = `${base}ort.mjs?h=${__HEADERS_STAMP__}${retry}`;
      const mod = (await import(/* @vite-ignore */ url)) as unknown as OrtRuntime;
      mod.env.wasm.wasmPaths = base;
      mod.env.wasm.proxy = true;
      mod.env.wasm.numThreads = 1;
      mod.env.wasm.simd = true;
      return mod;
    })();
    ortPromise.catch(dropOrt);
  }
  return ortPromise;
}

async function fetchModelBuffer(): Promise<ArrayBuffer> {
  const parts = await Promise.all(
    MODEL_PARTS.map(async (url) => {
      // Past the browser cache: a damaged copy there must not come back.
      const resp = await fetch(url, { cache: 'reload' });
      if (!resp.ok) throw new Error(`Model fetch failed: ${resp.status}`);
      return resp.arrayBuffer();
    }),
  );
  const buf = await new Blob(parts).arrayBuffer();
  const digest = await crypto.subtle.digest('SHA-256', buf);
  const hex = Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, '0')).join('');
  if (hex !== MODEL_SHA256) {
    // The service worker would otherwise answer with these same bytes for good.
    const cache = await caches.open(__ENHANCE_CACHE__);
    await Promise.all(MODEL_PARTS.map((url) => cache.delete(url)));
    throw new Error('Model download is damaged. Try again.');
  }
  return buf;
}

async function getSession(): Promise<OrtInferenceSession> {
  if (!sessionPromise) {
    sessionPromise = (async () => {
      const ort = await loadOrt();
      const buffer = await fetchModelBuffer();
      const providers: string[] = [];
      if ('gpu' in navigator) providers.push('webgpu');
      providers.push('wasm');
      try {
        return await ort.InferenceSession.create(buffer, { executionProviders: providers });
      } catch (e) {
        dropOrt();
        throw e;
      }
    })();
    sessionPromise.catch(() => {
      sessionPromise = null;
    });
  }
  return sessionPromise;
}

function preprocessForSilueta(rgba: ImageData): Float32Array {
  const size = INPUT_SIZE;
  const out = new Float32Array(3 * size * size);
  const mean = [0.485, 0.456, 0.406];
  const std = [0.229, 0.224, 0.225];
  for (let y = 0; y < size; y += 1) {
    for (let x = 0; x < size; x += 1) {
      const i = (y * size + x) * 4;
      const r = rgba.data[i] / 255;
      const g = rgba.data[i + 1] / 255;
      const b = rgba.data[i + 2] / 255;
      const idx = y * size + x;
      out[idx] = (r - mean[0]) / std[0];
      out[size * size + idx] = (g - mean[1]) / std[1];
      out[2 * size * size + idx] = (b - mean[2]) / std[2];
    }
  }
  return out;
}

async function detectQuad(source: PageAsset) {
  const blob = await getBlob(source.blobKey);
  if (!blob) throw new Error('Source blob missing');
  const bitmap = await createImageBitmap(blob, { imageOrientation: 'from-image' });
  const frameSize = { width: bitmap.width, height: bitmap.height };
  const canvas = document.createElement('canvas');
  canvas.width = INPUT_SIZE;
  canvas.height = INPUT_SIZE;
  const ctx = canvas.getContext('2d')!;
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(bitmap, 0, 0, INPUT_SIZE, INPUT_SIZE);
  bitmap.close?.();
  const small = ctx.getImageData(0, 0, INPUT_SIZE, INPUT_SIZE);

  const session = await getSession();
  const ort = await loadOrt();
  const tensor = new ort.Tensor('float32', preprocessForSilueta(small), [
    1,
    3,
    INPUT_SIZE,
    INPUT_SIZE,
  ]);
  const output = await session.run({ [session.inputNames[0]]: tensor });
  const mask = output[session.outputNames[0]].data;
  const quad = quadFromMask(mask, small.data, INPUT_SIZE, frameSize);
  // On a card that fills the photo the model outlines the drawing instead, and there
  // the card's own edges are what classical detection is good at.
  if (!quad) return classicalBackend.detectQuad(source);
  return { quad, coveragePct: quadArea(quad) / (frameSize.width * frameSize.height), frameSize };
}

async function runPipeline(source: PageAsset, opts: EnhanceOptions): Promise<EnhanceResult> {
  const t0 = performance.now();
  const quadOverride = opts.quadOverride ?? (await detectQuad(source)).quad ?? undefined;
  const result = await classicalBackend.enhance(source, { ...opts, quadOverride });
  const meta: EnhanceMeta = {
    ...result.meta,
    backend: 'onnx',
    quadAuto: !opts.quadOverride,
    modelId: opts.quadOverride ? undefined : MODEL_ID,
    tookMs: performance.now() - t0,
  };
  const page = result.success ? { ...result.page, enhanceMeta: meta } : result.page;
  return { ...result, page, meta };
}

export const onnxBackend: EnhanceBackend = {
  id: 'onnx',
  label: 'Better quality (on-device ML)',
  enhance: runPipeline,
  detectQuad,
};
