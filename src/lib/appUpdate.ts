import { useEffect, useState } from 'react';
import { useLocation } from 'react-router-dom';
import { useEditorStore } from '../store/useEditorStore';

// Listened for at module load so a takeover during start-up is not missed.
// A page's first controller is the first install, not an update.
let controlled = !!navigator.serviceWorker?.controller;
let updated = false;
let notify: (() => void) | null = null;
navigator.serviceWorker?.addEventListener('controllerchange', () => {
  if (controlled) {
    updated = true;
    notify?.();
  }
  controlled = true;
});

// Caches of the outside hosts earlier releases loaded code and the model from.
for (const name of ['opencv-cdn-v1', 'ort-runtime-v1', 'enhance-models-v1', 'cs-enhance-models-v1']) {
  globalThis.caches?.delete(name).catch(() => false);
}

// Reloads once after a new version takes over. The editor holds unsaved changes
// and running AI calls in memory, so it waits until the user has left it.
export function useReloadOnUpdate(): void {
  const { pathname } = useLocation();
  const dirty = useEditorStore((s) => s.dirty);
  const [pending, setPending] = useState(updated);

  useEffect(() => {
    notify = () => setPending(true);
    if (updated) setPending(true);
    return () => {
      notify = null;
    };
  }, []);

  useEffect(() => {
    if (pending && !dirty && !pathname.startsWith('/edit/')) window.location.reload();
  }, [pending, dirty, pathname]);
}
