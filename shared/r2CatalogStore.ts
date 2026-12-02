import { isSuperAdminRole, type PermissionKey } from '../src/types';

export const R2_STORE_COLLECTIONS = [
  'products',
  'categories',
  'occasions',
  'showrooms',
  'hero_banners',
  'homepage_sections',
  'greetings',
  'site_settings',
  'seo_settings',
  'ai_knowledge',
  'media',
] as const;

export type R2StoreCollection = (typeof R2_STORE_COLLECTIONS)[number];

const R2_STORE_COLLECTION_SET = new Set<string>(R2_STORE_COLLECTIONS);
const R2_STORE_ID_REGEX = /^[a-zA-Z0-9_-]{1,128}$/;

export interface R2StoreCollectionEnvelope {
  version: number;
  collection: R2StoreCollection;
  updatedAt: string;
  items: Record<string, Record<string, unknown>>;
  tombstones: Record<string, string>;
}

export interface R2StoreSnapshotPayload {
  ok: true;
  updatedAt: string;
  collections: Record<R2StoreCollection, R2StoreCollectionEnvelope>;
}

export type R2StoreMutationAction = 'create' | 'update' | 'delete';

export interface R2StaffAuthorityContext {
  allowed: boolean;
  uid: string;
  email: string;
  role: string;
  status: string;
  isPrimarySuperAdmin: boolean;
  isSuperAdmin: boolean;
  permissions: string[];
  hasExplicitPermissions: boolean;
  source: 'admins' | 'rbac_roles' | 'claims' | 'none';
}

const ROLE_DEFAULT_PERMS: Record<string, PermissionKey[]> = {
  admin: [
    'dashboard_view',
    'products_view',
    'products_add',
    'products_edit',
    'products_delete',
    'categories_manage',
    'showrooms_manage',
    'banners_manage',
    'recruitment_manage',
    'reports_view',
  ],
  manager: [
    'dashboard_view',
    'products_view',
    'products_add',
    'products_edit',
    'categories_manage',
    'showrooms_manage',
    'complaints_manage',
    'recruitment_manage',
    'reports_view',
  ],
  editor: [
    'dashboard_view',
    'products_view',
    'products_add',
    'products_edit',
    'categories_manage',
    'showrooms_manage',
    'banners_manage',
    'seo_manage',
  ],
  moderator: [
    'dashboard_view',
    'complaints_manage',
    'chat_manage',
    'recruitment_manage',
    'reports_view',
  ],
  support_agent: ['dashboard_view', 'complaints_manage', 'chat_manage'],
};

const URL_FIELD_NAMES = new Set([
  'image',
  'imageUrl',
  'mobileImage',
  'logoUrl',
  'faviconUrl',
  'aboutImageUrl',
  'backgroundImage',
  'seoImage',
  'ogImage',
  'url',
  'ctaLink',
  'cta_link',
  'mapUrl',
  'officeMapUrl',
  'messengerUrl',
  'facebookUrl',
  'instagramUrl',
  'youtubeUrl',
  'whatsappUrl',
  'announcementLink',
  'images',
  'heroSlides',
]);

const ABOUT_CONTACT_SITE_SETTING_KEYS = new Set([
  'aboutHeadingEn',
  'aboutHeadingBn',
  'aboutSubtitleEn',
  'aboutSubtitleBn',
  'aboutStoryEn',
  'aboutStoryBn',
  'aboutMissionEn',
  'aboutMissionBn',
  'aboutImageUrl',
  'contactHeadingEn',
  'contactHeadingBn',
  'contactSubtitleEn',
  'contactSubtitleBn',
  'supportHoursEn',
  'supportHoursBn',
  'supportPhone',
  'secondaryPhone',
  'brandEmail',
  'brandAddressBn',
  'brandAddressEn',
  'officeMapUrl',
  'messengerUrl',
  'facebookUrl',
  'instagramUrl',
  'youtubeUrl',
  'whatsappUrl',
  'updatedAt',
  'updatedBy',
]);

export function isAllowedR2StoreCollection(name: string): name is R2StoreCollection {
  return R2_STORE_COLLECTION_SET.has(name);
}

export function validateR2StoreId(id: unknown): id is string {
  return typeof id === 'string' && R2_STORE_ID_REGEX.test(id);
}

export function buildR2StoreObjectKey(collection: R2StoreCollection): string {
  if (!isAllowedR2StoreCollection(collection)) {
    throw new Error(`Unsupported R2 store collection: ${String(collection)}`);
  }
  return `store-data/${collection}.json`;
}

export function createEmptyR2StoreEnvelope(collection: R2StoreCollection): R2StoreCollectionEnvelope {
  return {
    version: 1,
    collection,
    updatedAt: '',
    items: {},
    tombstones: {},
  };
}

export function hasStaffPermissionForR2(
  staff: Pick<R2StaffAuthorityContext, 'allowed' | 'isSuperAdmin' | 'role' | 'permissions' | 'hasExplicitPermissions'>,
  perm: PermissionKey
): boolean {
  if (!staff.allowed) return false;
  if (staff.isSuperAdmin || isSuperAdminRole(staff.role)) return true;
  if (staff.permissions.includes(perm)) return true;
  if (!staff.hasExplicitPermissions) {
    const defaults = ROLE_DEFAULT_PERMS[staff.role] || [];
    return defaults.includes(perm);
  }
  return false;
}

export function canMutateR2StoreRecord(params: {
  staff: R2StaffAuthorityContext;
  collection: R2StoreCollection;
  action: R2StoreMutationAction;
  itemId: string;
  incomingPatch?: Record<string, unknown>;
  existingItem?: Record<string, unknown>;
}): { ok: boolean; reason?: string } {
  const { staff, collection, action, itemId, incomingPatch, existingItem } = params;
  if (!staff.allowed) {
    return { ok: false, reason: 'অ্যাডমিন অনুমোদন পাওয়া যায়নি।' };
  }
  if (staff.isSuperAdmin || isSuperAdminRole(staff.role)) {
    return { ok: true };
  }

  switch (collection) {
    case 'products': {
      const reqPerm: PermissionKey =
        action === 'delete'
          ? 'products_delete'
          : action === 'create'
          ? 'products_add'
          : 'products_edit';
      return hasStaffPermissionForR2(staff, reqPerm)
        ? { ok: true }
        : { ok: false, reason: `Missing required permission: ${reqPerm}` };
    }
    case 'categories':
    case 'occasions':
      return hasStaffPermissionForR2(staff, 'categories_manage')
        ? { ok: true }
        : { ok: false, reason: 'Missing required permission: categories_manage' };
    case 'showrooms':
      return hasStaffPermissionForR2(staff, 'showrooms_manage')
        ? { ok: true }
        : { ok: false, reason: 'Missing required permission: showrooms_manage' };
    case 'hero_banners':
    case 'greetings':
    case 'media':
      if (collection === 'greetings' && itemId === 'daily' && action === 'delete') {
        return { ok: false, reason: 'Daily greeting document cannot be deleted.' };
      }
      return hasStaffPermissionForR2(staff, 'banners_manage')
        ? { ok: true }
        : { ok: false, reason: 'Missing required permission: banners_manage' };
    case 'homepage_sections':
      if (action === 'delete') {
        return { ok: false, reason: 'Homepage sections deletion requires Super Admin.' };
      }
      return hasStaffPermissionForR2(staff, 'banners_manage')
        ? { ok: true }
        : { ok: false, reason: 'Missing required permission: banners_manage' };
    case 'seo_settings':
      return hasStaffPermissionForR2(staff, 'seo_manage')
        ? { ok: true }
        : { ok: false, reason: 'Missing required permission: seo_manage' };
    case 'ai_knowledge':
      return hasStaffPermissionForR2(staff, 'banners_manage') ||
        hasStaffPermissionForR2(staff, 'chat_manage')
        ? { ok: true }
        : { ok: false, reason: 'Missing required permission: banners_manage or chat_manage' };
    case 'site_settings': {
      if (hasStaffPermissionForR2(staff, 'settings_view')) {
        return { ok: true };
      }
      if (itemId !== 'main' || action === 'delete') {
        return { ok: false, reason: 'Only Super Admin or settings_view can perform this site_settings change.' };
      }
      const changedKeys = computeChangedKeys(existingItem, incomingPatch);
      if (
        hasStaffPermissionForR2(staff, 'banners_manage') &&
        changedKeys.every((k) => k === 'heroSlides' || k === 'updatedAt' || k === 'updatedBy')
      ) {
        return { ok: true };
      }
      if (
        hasStaffPermissionForR2(staff, 'chat_manage') &&
        changedKeys.every((k) => k === 'supportOnline' || k === 'updatedAt' || k === 'updatedBy')
      ) {
        return { ok: true };
      }
      if (
        hasStaffPermissionForR2(staff, 'showrooms_manage') &&
        changedKeys.every((k) => ABOUT_CONTACT_SITE_SETTING_KEYS.has(k))
      ) {
        return { ok: true };
      }
      return { ok: false, reason: 'Missing permission for requested site_settings fields.' };
    }
  }
}

function computeChangedKeys(
  existingItem?: Record<string, unknown>,
  incomingPatch?: Record<string, unknown>
): string[] {
  if (!incomingPatch) return [];
  if (!existingItem) return Object.keys(incomingPatch);
  const changed: string[] = [];
  for (const key of Object.keys(incomingPatch)) {
    if (key === 'updatedAt' || key === 'updatedBy') {
      changed.push(key);
      continue;
    }
    const nextVal = incomingPatch[key];
    const prevVal = existingItem[key];
    if (JSON.stringify(nextVal) !== JSON.stringify(prevVal)) {
      changed.push(key);
    }
  }
  return changed;
}

export function isUnsafeR2StoreUrl(raw: string): boolean {
  const trimmed = raw.trim();
  if (!trimmed) return false;
  const lower = trimmed.toLowerCase();
  if (
    lower.startsWith('javascript:') ||
    lower.startsWith('vbscript:') ||
    lower.startsWith('data:') ||
    lower.startsWith('blob:')
  ) {
    return true;
  }
  if (
    lower.includes('.r2.dev') ||
    lower.includes('.r2.cloudflarestorage.com')
  ) {
    return true;
  }
  return false;
}

function normalizeJsonValue(value: unknown, keyPath: string, depth: number, fallbackIso: string): unknown {
  if (depth > 8) {
    throw new Error(`Nested object depth limit exceeded at ${keyPath}`);
  }
  if (value === null || value === undefined) {
    return undefined;
  }
  if (typeof value === 'string') {
    const trimmed = value.trim();
    const lower = trimmed.toLowerCase();
    if (
      lower.startsWith('javascript:') ||
      lower.startsWith('vbscript:') ||
      lower.startsWith('data:text/html')
    ) {
      throw new Error(`Unsafe protocol rejected in field "${keyPath}"`);
    }
    if (URL_FIELD_NAMES.has(keyPath) && isUnsafeR2StoreUrl(trimmed)) {
      throw new Error(`Disallowed or unsafe URL rejected in field "${keyPath}"`);
    }
    if (trimmed.length > 500_000) {
      throw new Error(`Field "${keyPath}" exceeds maximum allowed length`);
    }
    return value;
  }
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) {
      throw new Error(`Invalid non-finite number in field "${keyPath}"`);
    }
    return value;
  }
  if (typeof value === 'boolean') {
    return value;
  }
  if (value instanceof Date) {
    return Number.isNaN(value.getTime()) ? fallbackIso : value.toISOString();
  }
  if (Array.isArray(value)) {
    if (value.length > 500) {
      throw new Error(`Array "${keyPath}" exceeds maximum item limit`);
    }
    const normalized: unknown[] = [];
    for (const entry of value) {
      const cleanEntry = normalizeJsonValue(entry, keyPath, depth + 1, fallbackIso);
      if (cleanEntry !== undefined) {
        normalized.push(cleanEntry);
      }
    }
    return normalized;
  }
  if (typeof value === 'object') {
    const obj = value as Record<string, unknown>;
    if (typeof obj.toDate === 'function') {
      try {
        const dt = (obj.toDate as () => Date)();
        return dt instanceof Date && !Number.isNaN(dt.getTime()) ? dt.toISOString() : fallbackIso;
      } catch {
        return fallbackIso;
      }
    }
    const secRaw = obj.seconds ?? obj._seconds;
    const nanoRaw = obj.nanoseconds ?? obj._nanoseconds;
    if (typeof secRaw === 'number' && Number.isFinite(secRaw)) {
      const ms = secRaw * 1000 + (typeof nanoRaw === 'number' ? Math.floor(nanoRaw / 1_000_000) : 0);
      const dt = new Date(ms);
      return Number.isNaN(dt.getTime()) ? fallbackIso : dt.toISOString();
    }
    if (obj._methodName === 'serverTimestamp' || obj.type === 'serverTimestamp') {
      return fallbackIso;
    }
    if (obj._methodName === 'deleteField') {
      return undefined;
    }

    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(obj)) {
      if (k === '__proto__' || k === 'constructor' || k === 'prototype') continue;
      const clean = normalizeJsonValue(v, k, depth + 1, fallbackIso);
      if (clean !== undefined) {
        out[k] = clean;
      }
    }
    return out;
  }
  throw new Error(`Unsupported value type in field "${keyPath}"`);
}

export function sanitizeR2StoreItem(
  collection: R2StoreCollection,
  rawId: unknown,
  rawData: unknown,
  options?: {
    actorEmail?: string;
    nowIso?: string;
    existingItem?: Record<string, unknown>;
    isMergeMissing?: boolean;
  }
): Record<string, unknown> {
  if (!isAllowedR2StoreCollection(collection)) {
    throw new Error(`Collection "${String(collection)}" cannot be stored in R2.`);
  }
  if (!validateR2StoreId(rawId)) {
    throw new Error(`Invalid record id "${String(rawId)}".`);
  }
  if (!rawData || typeof rawData !== 'object' || Array.isArray(rawData)) {
    throw new Error(`Record payload for "${rawId}" must be a JSON object.`);
  }

  const nowIso = options?.nowIso || new Date().toISOString();
  const normalized = normalizeJsonValue(rawData, 'root', 0, nowIso) as Record<string, unknown>;
  const existing = options?.existingItem;

  const merged: Record<string, unknown> = {
    ...(existing && !options?.isMergeMissing ? existing : {}),
    ...normalized,
    id: rawId,
  };

  if (existing && typeof existing.createdAt === 'string' && existing.createdAt) {
    merged.createdAt = existing.createdAt;
  } else if (typeof merged.createdAt !== 'string' || !merged.createdAt) {
    merged.createdAt = nowIso;
  }

  if (existing && typeof existing.createdBy === 'string' && existing.createdBy) {
    merged.createdBy = existing.createdBy;
  } else if (
    !merged.createdBy &&
    options?.actorEmail &&
    collection === 'products'
  ) {
    merged.createdBy = options.actorEmail;
  }

  if (!options?.isMergeMissing || typeof merged.updatedAt !== 'string' || !merged.updatedAt) {
    merged.updatedAt = nowIso;
  }

  if (options?.actorEmail && collection === 'products' && !options?.isMergeMissing) {
    merged.updatedBy = options.actorEmail;
  }

  const serializedSize = JSON.stringify(merged).length;
  if (serializedSize > 250_000) {
    throw new Error(`Record "${rawId}" exceeds maximum item payload size (250KB).`);
  }

  return merged;
}

export function parseR2StoreEnvelope(
  collection: R2StoreCollection,
  rawJson: string | null | undefined
): R2StoreCollectionEnvelope {
  if (!rawJson) {
    return createEmptyR2StoreEnvelope(collection);
  }
  try {
    const parsed = JSON.parse(rawJson) as Partial<R2StoreCollectionEnvelope>;
    const items: Record<string, Record<string, unknown>> = {};
    if (parsed.items && typeof parsed.items === 'object' && !Array.isArray(parsed.items)) {
      for (const [id, item] of Object.entries(parsed.items)) {
        if (validateR2StoreId(id) && item && typeof item === 'object' && !Array.isArray(item)) {
          items[id] = item as Record<string, unknown>;
        }
      }
    }
    const tombstones: Record<string, string> = {};
    if (parsed.tombstones && typeof parsed.tombstones === 'object' && !Array.isArray(parsed.tombstones)) {
      for (const [id, deletedAt] of Object.entries(parsed.tombstones)) {
        if (validateR2StoreId(id) && typeof deletedAt === 'string' && deletedAt.length <= 64) {
          tombstones[id] = deletedAt;
        }
      }
    }
    return {
      version: typeof parsed.version === 'number' && Number.isFinite(parsed.version) ? parsed.version : 1,
      collection,
      updatedAt: typeof parsed.updatedAt === 'string' ? parsed.updatedAt : '',
      items,
      tombstones,
    };
  } catch {
    return createEmptyR2StoreEnvelope(collection);
  }
}

export function applyUpsertToR2Envelope(
  envelope: R2StoreCollectionEnvelope,
  incomingItems: Array<{ id: string; data: Record<string, unknown> }>,
  options?: { actorEmail?: string; nowIso?: string }
): R2StoreCollectionEnvelope {
  const nowIso = options?.nowIso || new Date().toISOString();
  const nextItems: Record<string, Record<string, unknown>> = { ...envelope.items };
  const nextTombstones: Record<string, string> = { ...envelope.tombstones };

  for (const entry of incomingItems) {
    const clean = sanitizeR2StoreItem(envelope.collection, entry.id, entry.data, {
      actorEmail: options?.actorEmail,
      nowIso,
      existingItem: nextItems[entry.id],
    });
    nextItems[entry.id] = clean;
    delete nextTombstones[entry.id];
  }

  return {
    version: envelope.version + 1,
    collection: envelope.collection,
    updatedAt: nowIso,
    items: nextItems,
    tombstones: nextTombstones,
  };
}

export function applyPatchToR2Envelope(
  envelope: R2StoreCollectionEnvelope,
  id: string,
  patchData: Record<string, unknown>,
  options?: { actorEmail?: string; nowIso?: string }
): R2StoreCollectionEnvelope {
  if (!validateR2StoreId(id)) {
    throw new Error(`Invalid record id "${id}".`);
  }
  const existing = envelope.items[id];
  if (!existing) {
    throw new Error(`Record "${id}" does not exist in R2 "${envelope.collection}".`);
  }
  const nowIso = options?.nowIso || new Date().toISOString();
  const clean = sanitizeR2StoreItem(envelope.collection, id, patchData, {
    actorEmail: options?.actorEmail,
    nowIso,
    existingItem: existing,
  });

  const nextTombstones = { ...envelope.tombstones };
  delete nextTombstones[id];

  return {
    version: envelope.version + 1,
    collection: envelope.collection,
    updatedAt: nowIso,
    items: {
      ...envelope.items,
      [id]: clean,
    },
    tombstones: nextTombstones,
  };
}

export function applyDeleteToR2Envelope(
  envelope: R2StoreCollectionEnvelope,
  id: string,
  nowIso = new Date().toISOString()
): R2StoreCollectionEnvelope {
  if (!validateR2StoreId(id)) {
    throw new Error(`Invalid record id "${id}".`);
  }
  const nextItems = { ...envelope.items };
  delete nextItems[id];
  return {
    version: envelope.version + 1,
    collection: envelope.collection,
    updatedAt: nowIso,
    items: nextItems,
    tombstones: {
      ...envelope.tombstones,
      [id]: nowIso,
    },
  };
}

export function applyMergeMissingToR2Envelope(
  envelope: R2StoreCollectionEnvelope,
  incomingItems: Array<{ id: string; data: Record<string, unknown> }>,
  options?: { actorEmail?: string; nowIso?: string }
): { envelope: R2StoreCollectionEnvelope; addedCount: number } {
  const nowIso = options?.nowIso || new Date().toISOString();
  const nextItems = { ...envelope.items };
  let addedCount = 0;

  for (const entry of incomingItems) {
    if (!validateR2StoreId(entry.id)) continue;
    if (entry.id in nextItems) continue;
    if (entry.id in envelope.tombstones) continue;

    const clean = sanitizeR2StoreItem(envelope.collection, entry.id, entry.data, {
      actorEmail: options?.actorEmail,
      nowIso,
      isMergeMissing: true,
    });
    nextItems[entry.id] = clean;
    addedCount++;
  }

  if (addedCount === 0 && envelope.updatedAt) {
    return { envelope, addedCount: 0 };
  }

  return {
    envelope: {
      version: addedCount > 0 ? envelope.version + 1 : envelope.version,
      collection: envelope.collection,
      updatedAt: envelope.updatedAt || nowIso,
      items: nextItems,
      tombstones: { ...envelope.tombstones },
    },
    addedCount,
  };
}

export function timestampToMillis(value: unknown): number {
  if (!value) return 0;
  if (typeof value === 'string') {
    const ms = Date.parse(value);
    return Number.isNaN(ms) ? 0 : ms;
  }
  if (typeof value === 'number' && Number.isFinite(value)) {
    return value;
  }
  if (value instanceof Date) {
    return Number.isNaN(value.getTime()) ? 0 : value.getTime();
  }
  if (typeof value === 'object') {
    const obj = value as Record<string, unknown>;
    if (typeof obj.toMillis === 'function') {
      try {
        return Number((obj.toMillis as () => number)()) || 0;
      } catch {
        return 0;
      }
    }
    const sec = obj.seconds ?? obj._seconds;
    if (typeof sec === 'number' && Number.isFinite(sec)) {
      const nano = typeof obj.nanoseconds === 'number' ? obj.nanoseconds : typeof obj._nanoseconds === 'number' ? obj._nanoseconds : 0;
      return sec * 1000 + Math.floor(nano / 1_000_000);
    }
  }
  return 0;
}
