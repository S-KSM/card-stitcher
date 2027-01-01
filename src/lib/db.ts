import { get, set, del, keys } from 'idb-keyval';
import type { Card, PageAsset } from '../types/card';
import { revokeBlobUrl } from './imageUtils';

const CARD_PREFIX = 'card:';
const BLOB_PREFIX = 'blob:';

// Every picture a page can point at: the one shown, plus both sides of an enhance.
export function pageBlobKeys(page: PageAsset): string[] {
  return [page.blobKey, page.originalBlobKey, page.enhancedBlobKey].filter(
    (k): k is string => !!k,
  );
}

function cardBlobKeys(card: Card | undefined): Set<string> {
  return new Set(Object.values(card?.pages ?? {}).flatMap(pageBlobKeys));
}

export async function saveCard(card: Card): Promise<void> {
  const before = cardBlobKeys(await loadCard(card.id));
  await set(CARD_PREFIX + card.id, card);
  // Only after the write: a failed save must leave the old card's pictures in place.
  const kept = cardBlobKeys(card);
  for (const key of before) if (!kept.has(key)) await delBlob(key);
}

// For pictures dropped from the card being edited: the ones its saved copy
// still shows stay until that removal is saved.
export async function delUnsavedBlobs(cardId: string, blobKeys: string[]): Promise<void> {
  const saved = cardBlobKeys(await loadCard(cardId));
  for (const key of blobKeys) if (!saved.has(key)) await delBlob(key);
}

export async function loadCard(id: string): Promise<Card | undefined> {
  return (await get<Card>(CARD_PREFIX + id)) ?? undefined;
}

export async function deleteCard(id: string): Promise<void> {
  const card = await loadCard(id);
  for (const key of cardBlobKeys(card)) await delBlob(key);
  await del(CARD_PREFIX + id);
}

export async function listCards(): Promise<Card[]> {
  const allKeys = await keys();
  const cardKeys = allKeys.filter(
    (k): k is string => typeof k === 'string' && k.startsWith(CARD_PREFIX),
  );
  const cards = await Promise.all(cardKeys.map((k) => get<Card>(k)));
  return cards
    .filter((c): c is Card => !!c)
    .sort((a, b) => b.updatedAt - a.updatedAt);
}

// Safari's engine refuses to store Blobs in a private window but takes their
// bytes, so a picture refused as a Blob is stored as this instead.
interface BlobBytes {
  bytes: ArrayBuffer;
  type: string;
}

export class PhotoNotStoredError extends Error {
  constructor(cause: unknown) {
    super("This browser couldn't store the photo. Its storage may be full.", { cause });
    this.name = 'PhotoNotStoredError';
  }
}

export async function putBlob(key: string, blob: Blob): Promise<void> {
  // A picture written during the start-up sweep has no card yet and would be swept.
  await photoStoreReady;
  try {
    await set(BLOB_PREFIX + key, blob);
  } catch {
    const stored: BlobBytes = { bytes: await blob.arrayBuffer(), type: blob.type };
    try {
      await set(BLOB_PREFIX + key, stored);
    } catch (err) {
      // Wrapped because the browser's own error can be null.
      throw new PhotoNotStoredError(err);
    }
  }
}

export async function getBlob(key: string): Promise<Blob | undefined> {
  const stored = await get<Blob | BlobBytes>(BLOB_PREFIX + key);
  if (!stored || stored instanceof Blob) return stored ?? undefined;
  return new Blob([stored.bytes], { type: stored.type });
}

export async function delBlob(key: string): Promise<void> {
  revokeBlobUrl(key);
  await del(BLOB_PREFIX + key);
}

async function sweepOrphanBlobs(): Promise<void> {
  const referenced = new Set((await listCards()).flatMap((c) => [...cardBlobKeys(c)]));
  for (const k of await keys()) {
    if (typeof k !== 'string' || !k.startsWith(BLOB_PREFIX)) continue;
    if (!referenced.has(k.slice(BLOB_PREFIX.length))) await del(k);
  }
}

const PHOTO_LOCK = 'cs-photos';

// Another open tab may hold pictures of a card it has not saved yet, which look
// like orphans from here. Each tab keeps a shared lock for as long as it lives,
// so the sweep runs only when the exclusive lock is free. Without the Web Locks
// API there is no way to tell, and nothing is swept.
async function openPhotoStore(): Promise<void> {
  if (!navigator.locks) return;
  await navigator.locks.request(PHOTO_LOCK, { ifAvailable: true }, async (lock) => {
    if (lock) await sweepOrphanBlobs();
  });
  await new Promise<void>((held, failed) => {
    navigator.locks
      .request(PHOTO_LOCK, { mode: 'shared' }, () => {
        held();
        return new Promise<never>(() => {});
      })
      .catch(failed);
  });
}

const photoStoreReady: Promise<void> = openPhotoStore().catch((err) => {
  console.error('Could not clear unused photos', err);
});

// A browser told to block a site's data refuses IndexedDB and localStorage together.
// Only localStorage says so at once: reading the property throws.
export function siteDataBlocked(): boolean {
  try {
    return !window.localStorage;
  } catch {
    return true;
  }
}

export async function requestPersistence(): Promise<boolean> {
  if (navigator.storage?.persist) {
    try {
      return await navigator.storage.persist();
    } catch {
      return false;
    }
  }
  return false;
}
