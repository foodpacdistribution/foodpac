// Finished stops waiting to reach the office. A delivery (signature, photo, location, the time
// it was done) is kept on the phone first and then uploaded, again and again until the server
// has it, so a customer signs once even where there's no signal. Kept in IndexedDB, so it
// survives the page being closed or reloaded; it uploads the next time the driver app is open.

import { useEffect, useSyncExternalStore } from "react";

export type OutboxItem = {
  id: string;
  stopId: string;
  /** A finished stop, or photos added to one afterwards. */
  kind: "delivered" | "failed" | "photos";
  /** Customer or order, for the driver's list. */
  name: string;
  /** When the driver confirmed (phone clock, ms). */
  doneAt: number;
  fields: [string, string][];
  files: { field: string; name: string; type: string; data: ArrayBuffer }[];
  /** Why the last try didn't go through. */
  error: string | null;
  /** The server turned it down for good: retrying won't help, the driver has to look at it. */
  rejected: boolean;
};

const DB_NAME = "dp-driver";
const STORE = "outbox";

let items: OutboxItem[] = [];
let loaded = false;
let saved = true; // false when this phone won't keep it across a reload (IndexedDB blocked).
let sending = false;
let again = false; // Asked to send while already sending: go round once more after.
const listeners = new Set<() => void>();
const sentListeners = new Set<() => void>();
const emit = () => listeners.forEach((l) => l());

function openDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, 1);
    req.onupgradeneeded = () => req.result.createObjectStore(STORE, { keyPath: "id" });
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

async function tx<T>(mode: IDBTransactionMode, fn: (s: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  const db = await openDb();
  try {
    return await new Promise<T>((resolve, reject) => {
      const t = db.transaction(STORE, mode);
      const req = fn(t.objectStore(STORE));
      t.oncomplete = () => resolve(req.result);
      t.onerror = () => reject(t.error);
      t.onabort = () => reject(t.error);
    });
  } finally {
    db.close();
  }
}

async function load() {
  if (loaded) return;
  loaded = true;
  try {
    const stored = await tx<OutboxItem[]>("readonly", (s) => s.getAll() as IDBRequest<OutboxItem[]>);
    const known = new Set(items.map((i) => i.id));
    items = [...items, ...stored.filter((i) => !known.has(i.id))].sort((a, b) => a.doneAt - b.doneAt);
    emit();
  } catch {
    saved = false;
    emit();
  }
}

async function put(item: OutboxItem) {
  // Replaced where it stands: a delivery that failed mustn't slip behind its own photos.
  items = (items.some((i) => i.id === item.id) ? items.map((i) => (i.id === item.id ? item : i)) : [...items, item]).sort((a, b) => a.doneAt - b.doneAt);
  emit();
  try {
    await tx("readwrite", (s) => s.put(item));
  } catch {
    saved = false;
    emit();
  }
}

async function remove(id: string) {
  items = items.filter((i) => i.id !== id);
  emit();
  try {
    await tx("readwrite", (s) => s.delete(id));
  } catch {
    // Already gone from the list; a leftover copy would only be re-sent and taken as done.
  }
}

const newId = () => (typeof crypto.randomUUID === "function" ? crypto.randomUUID() : `${Date.now()}-${Math.random().toString(36).slice(2)}`);

/** Vercel turns away a request over 4.5 MB before it reaches the app, so photos go up in parcels well under that. */
const MAX_UPLOAD_BYTES = 3.5 * 1024 * 1024;

/** Splits photos into uploads that each fit, keeping their order. A photo too big on its own goes alone. */
export function photoBatches<T extends { size: number }>(files: T[], max = MAX_UPLOAD_BYTES) {
  const batches: T[][] = [];
  let room = 0;
  for (const f of files) {
    if (!batches.length || f.size > room) {
      batches.push([]);
      room = max;
    }
    batches[batches.length - 1].push(f);
    room -= f.size;
  }
  return batches;
}

/** Keeps a finished stop on the phone, then starts uploading it. */
export async function addToOutbox(form: FormData, meta: { stopId: string; kind: "delivered" | "failed"; name: string }) {
  const at = Date.now();
  const fields: OutboxItem["fields"] = [];
  const files: OutboxItem["files"] = [];
  for (const [k, v] of form.entries()) {
    if (typeof v === "string") fields.push([k, v]);
    else if (v.size) files.push({ field: k, name: v.name, type: v.type, data: await v.arrayBuffer() });
  }
  fields.push(["kind", meta.kind], ["doneAt", String(at)]);
  await load();
  await put({ id: newId(), ...meta, doneAt: at, fields, files, error: null, rejected: false });
  void sendOutbox();
}

/** Keeps photos for a stop that's already finished on the phone, then starts uploading them (after the stop itself, if that's still waiting). */
export async function addPhotosToOutbox(files: File[], meta: { stopId: string; name: string }) {
  const at = Date.now();
  const batches = photoBatches(files.filter((f) => f.size));
  if (!batches.length) return;
  await load();
  for (const [i, batch] of batches.entries()) {
    const stored: OutboxItem["files"] = [];
    for (const f of batch) stored.push({ field: "photo", name: f.name, type: f.type, data: await f.arrayBuffer() });
    await put({ id: newId(), ...meta, kind: "photos", doneAt: at + i, fields: [["stopId", meta.stopId]], files: stored, error: null, rejected: false });
  }
  void sendOutbox();
}

/**
 * Uploads what's waiting, oldest first. Stops at the first one that can't get through (no signal,
 * signed out). One the server fails to save stays for the next round without holding up the other
 * stops behind it; two failures in a row look like trouble with the server itself, so it stops.
 */
export async function sendOutbox() {
  await load();
  if (sending) {
    again = true;
    return;
  }
  sending = true;
  again = false;
  let sent = 0;
  let noSignal = false;
  let failedInARow = 0;
  // Stops with something that didn't go through: photos can't go up before the delivery they belong to.
  const heldStops = new Set<string>();
  try {
    for (const item of items.filter((i) => !i.rejected)) {
      if (heldStops.has(item.stopId)) continue;
      const form = new FormData();
      for (const [k, v] of item.fields) form.append(k, v);
      for (const f of item.files) form.append(f.field, new File([f.data], f.name, { type: f.type }));
      let res: Response;
      try {
        res = await fetch(item.kind === "photos" ? "/api/driver/photos" : "/api/driver/outcome", { method: "POST", body: form, signal: AbortSignal.timeout(60_000) });
      } catch {
        await put({ ...item, error: "No signal yet" });
        noSignal = true;
        break;
      }
      const body = (await res.json().catch(() => null)) as { ok?: boolean; error?: string; retry?: boolean } | null;
      if (res.ok && body?.ok) {
        await remove(item.id);
        sent++;
        failedInARow = 0;
        continue;
      }
      // Too big to ever get through as it is, and it mustn't hold up the deliveries behind it.
      if (res.status === 413) {
        if (item.kind === "photos" && item.files.length > 1) {
          const half = Math.ceil(item.files.length / 2);
          await put({ ...item, id: newId(), doneAt: item.doneAt + 1, files: item.files.slice(half), error: null });
          await put({ ...item, files: item.files.slice(0, half), error: null });
          again = true;
        } else {
          await put({ ...item, error: "This upload is too large to send.", rejected: true });
        }
        continue;
      }
      const retry = body ? body.retry !== false : true;
      await put({ ...item, error: body?.error ?? `Upload failed (${res.status})`, rejected: !retry });
      if (!retry) {
        failedInARow = 0;
        continue;
      }
      heldStops.add(item.stopId);
      // Signed out, or the server is in trouble: the rest would fail the same way.
      if (res.status < 500 || ++failedInARow >= 2) {
        noSignal = true;
        break;
      }
    }
  } finally {
    sending = false;
    emit();
  }
  if (sent) sentListeners.forEach((l) => l());
  if (again && !noSignal) void sendOutbox();
}

/** Takes a turned-down delivery off the phone (after the driver has dealt with it another way). */
export const discardFromOutbox = (id: string) => remove(id);

/** Sends a turned-down delivery again (e.g. after the office fixed the stop). */
export async function retryFromOutbox(id: string) {
  const item = items.find((i) => i.id === id);
  if (item) await put({ ...item, rejected: false, error: null });
  void sendOutbox();
}

const subscribe = (l: () => void) => (listeners.add(l), () => listeners.delete(l));
const empty: OutboxItem[] = [];

/**
 * What's waiting on this phone. Keeps uploading while the driver app is open: now, whenever
 * the phone gets signal back or the app comes back on screen, and every 20 seconds.
 * `onSent` runs after anything went through, to refresh the route from the server.
 */
export function useOutbox(onSent?: () => void) {
  const list = useSyncExternalStore(subscribe, () => items, () => empty);
  const persistent = useSyncExternalStore(subscribe, () => saved, () => true);
  const busy = useSyncExternalStore(subscribe, () => sending, () => false);
  useEffect(() => {
    void sendOutbox();
    const kick = () => void sendOutbox();
    const onVisible = () => document.visibilityState === "visible" && kick();
    window.addEventListener("online", kick);
    document.addEventListener("visibilitychange", onVisible);
    const timer = setInterval(() => items.some((i) => !i.rejected) && kick(), 20_000);
    return () => {
      window.removeEventListener("online", kick);
      document.removeEventListener("visibilitychange", onVisible);
      clearInterval(timer);
    };
  }, []);
  useEffect(() => {
    if (!onSent) return;
    sentListeners.add(onSent);
    return () => void sentListeners.delete(onSent);
  }, [onSent]);
  // Only kept in memory on this phone: warn before the page is closed with something unsent.
  useEffect(() => {
    if (persistent || !list.length) return;
    const warn = (e: BeforeUnloadEvent) => e.preventDefault();
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [persistent, list.length]);
  return { items: list, persistent, busy };
}
