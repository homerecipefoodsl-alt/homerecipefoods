import { auth } from './firebase';
import {
  type R2StoreCollection,
  type R2StoreCollectionEnvelope,
  type R2StoreSnapshotPayload,
} from '../../shared/r2CatalogStore';

export class R2StoreError extends Error {
  code: string;
  status: number;

  constructor(code: string, message: string, status = 500) {
    super(message);
    this.name = 'R2StoreError';
    this.code = code;
    this.status = status;
  }
}

export function serializeValueForR2(value: unknown, nowIso: string, depth = 0): unknown {
  if (depth > 8) return undefined;
  if (value === null || value === undefined) return undefined;
  if (
    typeof value === 'string' ||
    typeof value === 'number' ||
    typeof value === 'boolean'
  ) {
    return value;
  }
  if (value instanceof Date) {
    return Number.isNaN(value.getTime()) ? nowIso : value.toISOString();
  }
  if (Array.isArray(value)) {
    return value
      .map((item) => serializeValueForR2(item, nowIso, depth + 1))
      .filter((item) => item !== undefined);
  }
  if (typeof value === 'object') {
    const obj = value as Record<string, unknown>;
    if (typeof obj.toDate === 'function') {
      try {
        const dt = (obj.toDate as () => Date)();
        return dt instanceof Date && !Number.isNaN(dt.getTime()) ? dt.toISOString() : nowIso;
      } catch {
        return nowIso;
      }
    }
    const secRaw = obj.seconds ?? obj._seconds;
    const nanoRaw = obj.nanoseconds ?? obj._nanoseconds;
    if (typeof secRaw === 'number' && Number.isFinite(secRaw)) {
      const ms = secRaw * 1000 + (typeof nanoRaw === 'number' ? Math.floor(nanoRaw / 1_000_000) : 0);
      const dt = new Date(ms);
      return Number.isNaN(dt.getTime()) ? nowIso : dt.toISOString();
    }
    if (obj._methodName === 'serverTimestamp' || obj.type === 'serverTimestamp') {
      return nowIso;
    }
    if (obj._methodName === 'deleteField') {
      return undefined;
    }
    const ctorName = obj.constructor?.name;
    if (ctorName && ctorName !== 'Object' && typeof obj.toJSON !== 'function') {
      // Handle Firebase FieldValue sentinels (e.g. serverTimestamp / deleteField minified classes)
      const str = String((obj as { _methodName?: unknown })._methodName || '');
      if (str.includes('delete')) return undefined;
      if (str.includes('serverTimestamp')) return nowIso;
    }

    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(obj)) {
      if (k === '__proto__' || k === 'constructor' || k === 'prototype') continue;
      const serialized = serializeValueForR2(v, nowIso, depth + 1);
      if (serialized !== undefined) {
        out[k] = serialized;
      }
    }
    return out;
  }
  return undefined;
}

export function serializeRecordForR2(
  record: Record<string, unknown>,
  nowIso = new Date().toISOString()
): Record<string, unknown> {
  return (serializeValueForR2(record, nowIso, 0) as Record<string, unknown>) || {};
}

async function tryGetFirebaseIdToken(forceRefresh = false): Promise<string | null> {
  const user = auth?.currentUser;
  if (!user) return null;
  if (!user.emailVerified) {
    throw new R2StoreError(
      'auth/email-unverified',
      'সংরক্ষণের আগে ইমেইল ভেরিফিকেশন সম্পন্ন করুন।',
      403
    );
  }
  return user.getIdToken(forceRefresh);
}

async function r2AuthorizedFetch<T>(
  url: string,
  init: { method: 'POST' | 'PATCH' | 'DELETE'; body?: unknown }
): Promise<T> {
  const send = async (token: string | null) => {
    const headers: Record<string, string> = {};
    if (token) {
      headers.Authorization = `Bearer ${token}`;
    }
    if (init.body !== undefined) {
      headers['Content-Type'] = 'application/json';
    }
    return fetch(url, {
      method: init.method,
      credentials: 'include',
      headers,
      body: init.body !== undefined ? JSON.stringify(init.body) : undefined,
      cache: 'no-store',
    });
  };

  let token = await tryGetFirebaseIdToken(false);
  let resp = await send(token);
  if (resp.status === 401 && auth?.currentUser) {
    token = await tryGetFirebaseIdToken(true);
    resp = await send(token);
  }

  let data: Record<string, unknown> = {};
  try {
    data = (await resp.json()) as Record<string, unknown>;
  } catch {
    // non-JSON fallback
  }

  if (!resp.ok || data.ok === false) {
    const code = typeof data.code === 'string' ? data.code : `HTTP_${resp.status}`;
    const msg =
      typeof data.message === 'string'
        ? data.message
        : `Cloudflare R2 / D1 সংরক্ষণ ব্যর্থ হয়েছে (${resp.status})।`;
    throw new R2StoreError(code, msg, resp.status);
  }

  return data as T;
}

export async function fetchR2StoreSnapshot(): Promise<R2StoreSnapshotPayload | null> {
  try {
    const resp = await fetch('/api/store/snapshot', {
      method: 'GET',
      cache: 'no-store',
    });
    if (!resp.ok) return null;
    const data = (await resp.json()) as Partial<R2StoreSnapshotPayload>;
    if (!data?.ok || !data.collections) return null;
    return data as R2StoreSnapshotPayload;
  } catch {
    return null;
  }
}

export interface R2StoreMutationResponse {
  ok: true;
  storageProvider: string;
  collection: R2StoreCollection;
  version: number;
  updatedAt: string;
  envelope: R2StoreCollectionEnvelope;
}

export async function r2UpsertStoreItems(
  collection: R2StoreCollection,
  items: Record<string, unknown> | Array<Record<string, unknown>>
): Promise<R2StoreMutationResponse> {
  const nowIso = new Date().toISOString();
  const normalizedList = (Array.isArray(items) ? items : [items]).map((item) =>
    serializeRecordForR2(item, nowIso)
  );
  return r2AuthorizedFetch<R2StoreMutationResponse>(
    `/api/admin/store/${encodeURIComponent(collection)}/upsert`,
    {
      method: 'POST',
      body: normalizedList.length === 1 ? { item: normalizedList[0] } : { items: normalizedList },
    }
  );
}

export async function r2PatchStoreItem(
  collection: R2StoreCollection,
  id: string,
  patch: Record<string, unknown>
): Promise<R2StoreMutationResponse> {
  const nowIso = new Date().toISOString();
  const cleanPatch = serializeRecordForR2(patch, nowIso);
  return r2AuthorizedFetch<R2StoreMutationResponse>(
    `/api/admin/store/${encodeURIComponent(collection)}/${encodeURIComponent(id)}`,
    {
      method: 'PATCH',
      body: cleanPatch,
    }
  );
}

export async function r2DeleteStoreItem(
  collection: R2StoreCollection,
  id: string
): Promise<R2StoreMutationResponse> {
  return r2AuthorizedFetch<R2StoreMutationResponse>(
    `/api/admin/store/${encodeURIComponent(collection)}/${encodeURIComponent(id)}`,
    { method: 'DELETE' }
  );
}

export async function r2SyncMissingStoreData(
  collections: Partial<Record<R2StoreCollection, Array<Record<string, unknown>>>>
): Promise<{
  ok: true;
  syncedCounts: Partial<Record<R2StoreCollection, number>>;
  collections: Partial<Record<R2StoreCollection, R2StoreCollectionEnvelope>>;
}> {
  const nowIso = new Date().toISOString();
  const cleanCollections: Record<string, Array<Record<string, unknown>>> = {};
  for (const [col, items] of Object.entries(collections)) {
    if (Array.isArray(items) && items.length > 0) {
      cleanCollections[col] = items.map((item) => serializeRecordForR2(item, nowIso));
    }
  }
  return r2AuthorizedFetch('/api/admin/store/sync', {
    method: 'POST',
    body: { collections: cleanCollections },
  });
}

export async function tryFirestoreMirror(
  context: string,
  fn: () => Promise<unknown>
): Promise<boolean> {
  try {
    await fn();
    return true;
  } catch (err) {
    console.warn(`[HRF R2 Primary · Firestore Mirror Skipped] ${context}:`, err);
    return false;
  }
}
