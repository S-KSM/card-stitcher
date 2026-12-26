// Puts the enhancers' code and model under public/, so the site serves them
// itself. Runs before `dev` and `build`; nothing it writes is committed.
import { createHash } from 'node:crypto';
import { copyFile, mkdir, readFile, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';

const root = new URL('../', import.meta.url);

const OPENCV = {
  url: 'https://docs.opencv.org/4.10.0/opencv.js',
  sha256: 'e9aa95159522347410aba2321a72b19a71764de737b29030a341439ab60ea724',
};
// src/lib/enhance/onnx.ts names the same digest and piece count.
const MODEL = {
  url: 'https://github.com/danielgatis/rembg/releases/download/v0.0.0/silueta.onnx',
  sha256: '75da6c8d2f8096ec743d071951be73b4a8bc7b3e51d9a6625d63644f90ffeedb',
  parts: 2,
};
const ORT_FILES = ['ort.mjs', 'ort-wasm-simd-threaded.mjs', 'ort-wasm-simd-threaded.wasm'];

const sha256 = (bytes) => createHash('sha256').update(bytes).digest('hex');
const readIfThere = (url) => readFile(url).catch(() => null);

async function download({ url, sha256: expected }) {
  console.log(`vendor: downloading ${url}`);
  const resp = await fetch(url);
  if (!resp.ok) throw new Error(`vendor: ${url} answered ${resp.status}`);
  const bytes = Buffer.from(await resp.arrayBuffer());
  const actual = sha256(bytes);
  if (actual !== expected) throw new Error(`vendor: ${url} has digest ${actual}, expected ${expected}`);
  return bytes;
}

async function vendorOpenCv() {
  const dir = new URL('public/vendor/opencv-4.10.0/', root);
  const file = new URL('opencv.js', dir);
  const have = await readIfThere(file);
  if (have && sha256(have) === OPENCV.sha256) return;
  await mkdir(dir, { recursive: true });
  await writeFile(file, await download(OPENCV));
}

async function vendorOrt() {
  const from = new URL('node_modules/onnxruntime-web/', root);
  const { version } = JSON.parse(await readFile(new URL('package.json', from), 'utf8'));
  // The directory name is in the URL the app loads, and the service worker keeps the
  // files once fetched, so a new version needs a new directory name.
  if (version !== '1.20.0') throw new Error(`vendor: onnxruntime-web is ${version}, expected 1.20.0`);
  const dir = new URL(`public/vendor/onnxruntime-web-${version}/`, root);
  await mkdir(dir, { recursive: true });
  for (const name of ORT_FILES) await copyFile(new URL(`dist/${name}`, from), new URL(name, dir));
}

async function vendorModel() {
  const dir = new URL('public/models/', root);
  const files = Array.from(
    { length: MODEL.parts },
    (_, i) => new URL(`silueta-${MODEL.sha256.slice(0, 8)}.onnx.part${i}`, dir),
  );
  const have = await Promise.all(files.map(readIfThere));
  if (have.every(Boolean) && sha256(Buffer.concat(have)) === MODEL.sha256) return;
  const bytes = await download(MODEL);
  const size = Math.ceil(bytes.length / MODEL.parts);
  await mkdir(dir, { recursive: true });
  await Promise.all(files.map((file, i) => writeFile(file, bytes.subarray(i * size, (i + 1) * size))));
}

await Promise.all([vendorOpenCv(), vendorOrt(), vendorModel()]);
console.log(`vendor: ready in ${fileURLToPath(new URL('public/', root))}`);
