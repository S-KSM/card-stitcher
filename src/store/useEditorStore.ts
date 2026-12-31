import { create } from 'zustand';
import type { Card, CardMetadata, PageAsset } from '../types/card';
import { DEFAULT_METADATA, MAX_PAGES } from '../types/card';
import {
  putBlob,
  saveCard,
  loadCard,
  getBlob,
  delUnsavedBlobs,
  delBlob,
  pageBlobKeys,
  PhotoNotStoredError,
} from '../lib/db';
import { blobUrl, processImageFile, uid } from '../lib/imageUtils';
import type { EnhanceResult } from '../lib/enhance/types';

export interface AddFilesResult {
  notStored: number;
  notOpened: number;
}

interface EditorState {
  cardId: string | null;
  createdAt: number;
  pageOrder: string[];
  pages: Record<string, PageAsset>;
  pageUrls: Record<string, string>;
  metadata: CardMetadata;
  dirty: boolean;
  initNew: () => void;
  hydrate: (cardId: string) => Promise<boolean>;
  addFiles: (files: File[]) => Promise<AddFilesResult>;
  removePage: (id: string) => void;
  reorder: (newOrder: string[]) => void;
  updateMetadata: (patch: Partial<CardMetadata>) => void;
  canAdd: () => number;
  persist: () => Promise<string>;
  applyEnhance: (pageId: string, result: EnhanceResult) => Promise<void>;
  toggleEnhanced: (pageId: string) => Promise<void>;
  discardEnhanced: (pageId: string) => Promise<void>;
}

export const useEditorStore = create<EditorState>((set, get) => ({
  cardId: null,
  createdAt: 0,
  pageOrder: [],
  pages: {},
  pageUrls: {},
  metadata: { ...DEFAULT_METADATA },
  dirty: false,

  initNew: () =>
    set({
      cardId: uid(),
      createdAt: Date.now(),
      pageOrder: [],
      pages: {},
      pageUrls: {},
      metadata: { ...DEFAULT_METADATA },
      dirty: false,
    }),

  hydrate: async (cardId: string) => {
    const card = await loadCard(cardId);
    if (!card) return false;
    const urls: Record<string, string> = {};
    for (const pid of card.pageOrder) {
      const p = card.pages[pid];
      if (p) {
        const blob = await getBlob(p.blobKey);
        if (blob) urls[pid] = blobUrl(p.blobKey, blob);
      }
    }
    set({
      cardId: card.id,
      createdAt: card.createdAt,
      pageOrder: card.pageOrder,
      pages: card.pages,
      pageUrls: urls,
      metadata: { ...DEFAULT_METADATA, ...card.metadata },
      dirty: false,
    });
    return true;
  },

  canAdd: () => MAX_PAGES - get().pageOrder.length,

  addFiles: async (files: File[]) => {
    const slotsLeft = get().canAdd();
    const toAdd = files.slice(0, Math.max(0, slotsLeft));
    const result: AddFilesResult = { notStored: 0, notOpened: 0 };
    for (const file of toAdd) {
      try {
        const processed = await processImageFile(file);
        const id = uid();
        const blobKey = id;
        await putBlob(blobKey, processed.blob);
        const page: PageAsset = {
          id,
          blobKey,
          width: processed.width,
          height: processed.height,
          mime: processed.mime,
        };
        const url = blobUrl(blobKey, processed.blob);
        set((s) => ({
          pageOrder: [...s.pageOrder, id],
          pages: { ...s.pages, [id]: page },
          pageUrls: { ...s.pageUrls, [id]: url },
          dirty: true,
        }));
      } catch (err) {
        console.error('Failed to add image', err);
        if (err instanceof PhotoNotStoredError) result.notStored += 1;
        else result.notOpened += 1;
      }
    }
    return result;
  },

  removePage: (id: string) => {
    const { cardId, pages: current } = get();
    const removed = current[id];
    if (cardId && removed) {
      delUnsavedBlobs(cardId, pageBlobKeys(removed)).catch((err) =>
        console.error('Failed to delete removed photo', err),
      );
    }
    set((s) => {
      const { [id]: _removed, ...pages } = s.pages;
      const { [id]: _url, ...pageUrls } = s.pageUrls;
      void _removed;
      void _url;
      return {
        pageOrder: s.pageOrder.filter((p) => p !== id),
        pages,
        pageUrls,
        dirty: true,
      };
    });
  },

  reorder: (newOrder: string[]) =>
    set({ pageOrder: newOrder, dirty: true }),

  updateMetadata: (patch) =>
    set((s) => ({ metadata: { ...s.metadata, ...patch }, dirty: true })),

  persist: async () => {
    const state = get();
    if (!state.cardId) throw new Error('No cardId');
    const card: Card = {
      id: state.cardId,
      createdAt: state.createdAt || Date.now(),
      updatedAt: Date.now(),
      pageOrder: state.pageOrder,
      pages: state.pages,
      metadata: state.metadata,
      coverBlobKey: state.pageOrder[0]
        ? state.pages[state.pageOrder[0]]?.blobKey
        : undefined,
    };
    await saveCard(card);
    set({ dirty: false });
    return card.id;
  },

  applyEnhance: async (pageId, result) => {
    if (!result.success) return;
    const enhancedKey = result.page.enhancedBlobKey!;
    const enhancedBlob = await getBlob(enhancedKey);
    // Read after the await, so the page cannot go away between this check and set().
    const state = get();
    const prev = state.pages[pageId];
    if (!prev) {
      // The page was removed, or another card opened, while it was being enhanced.
      // Only the new picture is unused: the source may still be a saved card's photo.
      await delBlob(enhancedKey);
      return;
    }
    const nextUrl = enhancedBlob ? blobUrl(enhancedKey, enhancedBlob) : state.pageUrls[pageId];
    const nextPage: PageAsset = {
      ...prev,
      blobKey: enhancedKey,
      width: result.page.width,
      height: result.page.height,
      mime: result.page.mime,
      originalBlobKey: prev.originalBlobKey ?? prev.blobKey,
      enhancedBlobKey: enhancedKey,
      useEnhanced: true,
      enhanceMeta: result.meta,
    };
    set((s) => ({
      pages: { ...s.pages, [pageId]: nextPage },
      pageUrls: { ...s.pageUrls, [pageId]: nextUrl },
      dirty: true,
    }));
  },

  toggleEnhanced: async (pageId) => {
    const state = get();
    const page = state.pages[pageId];
    if (!page || !page.originalBlobKey || !page.enhancedBlobKey) return;
    const useEnhanced = !page.useEnhanced;
    const activeKey = useEnhanced ? page.enhancedBlobKey : page.originalBlobKey;
    const activeBlob = await getBlob(activeKey);
    const url = activeBlob ? blobUrl(activeKey, activeBlob) : state.pageUrls[pageId];
    set((s) => ({
      pages: {
        ...s.pages,
        [pageId]: { ...page, blobKey: activeKey, useEnhanced },
      },
      pageUrls: { ...s.pageUrls, [pageId]: url },
      dirty: true,
    }));
  },

  discardEnhanced: async (pageId) => {
    const state = get();
    const page = state.pages[pageId];
    if (!page) return;
    const enhancedKey = page.enhancedBlobKey;
    const origKey = page.originalBlobKey;
    if (!enhancedKey || !origKey) return;
    if (state.cardId) await delUnsavedBlobs(state.cardId, [enhancedKey]);
    const origBlob = await getBlob(origKey);
    const url = origBlob ? blobUrl(origKey, origBlob) : state.pageUrls[pageId];
    const { enhanceMeta: _m, enhancedBlobKey: _e, useEnhanced: _u, ...base } = page;
    void _m;
    void _e;
    void _u;
    set((s) => ({
      pages: {
        ...s.pages,
        [pageId]: { ...base, blobKey: origKey, originalBlobKey: undefined },
      },
      pageUrls: { ...s.pageUrls, [pageId]: url },
      dirty: true,
    }));
  },
}));
