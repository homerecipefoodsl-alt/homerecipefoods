import { isSuperAdminRole, type PermissionKey, type StaffRole } from '../src/types';
import {
  createEmptyR2StoreEnvelope,
  type R2StaffAuthorityContext,
  type R2StoreCollection,
  type R2StoreCollectionEnvelope,
} from './r2CatalogStore';

export interface D1Meta {
  changes?: number;
  duration?: number;
  last_row_id?: number;
  rows_read?: number;
  rows_written?: number;
}

export interface D1ResultLike<T = Record<string, unknown>> {
  results?: T[];
  success: boolean;
  meta?: D1Meta;
}

export interface D1PreparedStatementLike {
  bind(...values: unknown[]): D1PreparedStatementLike;
  first<T = Record<string, unknown>>(colName?: string): Promise<T | null>;
  all<T = Record<string, unknown>>(): Promise<D1ResultLike<T>>;
  run(): Promise<D1ResultLike>;
}

export interface D1DatabaseLike {
  prepare(query: string): D1PreparedStatementLike;
  batch<T = Record<string, unknown>>(
    statements: D1PreparedStatementLike[]
  ): Promise<D1ResultLike<T>[]>;
}

export const SESSION_COOKIE_NAME = 'hrf_session';
export const SESSION_TTL_SECONDS = 60 * 60 * 24 * 7; // 7 days
export const PBKDF2_DEFAULT_ITERATIONS = 100_000;

export const VALID_STAFF_ROLES: readonly StaffRole[] = [
  'primary_super_admin',
  'super_admin',
  'admin',
  'manager',
  'editor',
  'moderator',
  'support_agent',
];

const VALID_ROLE_SET = new Set<string>(VALID_STAFF_ROLES);

export const ROLE_DEFAULT_PERMS: Record<string, PermissionKey[]> = {
  primary_super_admin: [
    'dashboard_view',
    'products_view',
    'products_add',
    'products_edit',
    'products_delete',
    'categories_manage',
    'showrooms_manage',
    'banners_manage',
    'complaints_manage',
    'chat_manage',
    'recruitment_manage',
    'reports_view',
    'seo_manage',
    'settings_view',
    'manager_manage',
    'admin_manage',
  ],
  super_admin: [
    'dashboard_view',
    'products_view',
    'products_add',
    'products_edit',
    'products_delete',
    'categories_manage',
    'showrooms_manage',
    'banners_manage',
    'complaints_manage',
    'chat_manage',
    'recruitment_manage',
    'reports_view',
    'seo_manage',
    'settings_view',
    'manager_manage',
    'admin_manage',
  ],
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

const SAFE_ID_REGEX = /^[a-zA-Z0-9_-]{1,128}$/;

export function isValidD1RecordId(id: unknown): id is string {
  return typeof id === 'string' && SAFE_ID_REGEX.test(id.trim());
}

function safeJsonParse<T>(raw: unknown, fallback: T): T {
  if (typeof raw !== 'string' || !raw.trim()) return fallback;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

function asBool(val: unknown, fallback = false): boolean {
  if (typeof val === 'boolean') return val;
  if (typeof val === 'number') return val !== 0;
  if (typeof val === 'string') return val === '1' || val.toLowerCase() === 'true';
  return fallback;
}

function toHex(bytes: Uint8Array): string {
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
}

function fromHex(hex: string): Uint8Array {
  const clean = hex.trim();
  if (!clean || clean.length % 2 !== 0 || !/^[0-9a-f]+$/i.test(clean)) {
    return new Uint8Array(0);
  }
  const out = new Uint8Array(clean.length / 2);
  for (let i = 0; i < out.length; i++) {
    out[i] = Number.parseInt(clean.slice(i * 2, i * 2 + 2), 16);
  }
  return out;
}

function base64UrlEncodeBytes(bytes: Uint8Array): string {
  let bin = '';
  for (let i = 0; i < bytes.length; i++) {
    bin += String.fromCharCode(bytes[i]);
  }
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
}

function base64UrlDecodeBytes(input: string): Uint8Array {
  const pad = '='.repeat((4 - (input.length % 4)) % 4);
  const b64 = (input + pad).replace(/-/g, '+').replace(/_/g, '/');
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) {
    out[i] = bin.charCodeAt(i);
  }
  return out;
}

function constantTimeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) {
    diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  }
  return diff === 0;
}

export async function sha256HexString(value: string): Promise<string> {
  const bytes = new TextEncoder().encode(value);
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  const digest = await globalThis.crypto.subtle.digest('SHA-256', copy.buffer);
  return toHex(new Uint8Array(digest));
}

export async function hashPasswordPbkdf2(
  password: string,
  saltHex?: string,
  iterations = PBKDF2_DEFAULT_ITERATIONS
): Promise<{ hash: string; salt: string; iterations: number }> {
  const saltBytes =
    saltHex && saltHex.trim()
      ? fromHex(saltHex)
      : globalThis.crypto.getRandomValues(new Uint8Array(16));
  const actualSaltHex = toHex(saltBytes);
  const pwBytes = new TextEncoder().encode(password);
  const pwCopy = new Uint8Array(pwBytes.byteLength);
  pwCopy.set(pwBytes);
  const pwKey = await globalThis.crypto.subtle.importKey(
    'raw',
    pwCopy.buffer,
    { name: 'PBKDF2' },
    false,
    ['deriveBits']
  );
  const saltCopy = new Uint8Array(saltBytes.byteLength);
  saltCopy.set(saltBytes);
  const derived = await globalThis.crypto.subtle.deriveBits(
    {
      name: 'PBKDF2',
      salt: saltCopy.buffer,
      iterations,
      hash: 'SHA-256',
    },
    pwKey,
    256
  );
  return {
    hash: toHex(new Uint8Array(derived)),
    salt: actualSaltHex,
    iterations,
  };
}

export async function verifyPasswordPbkdf2(
  password: string,
  storedHash: string,
  storedSalt: string,
  iterations = PBKDF2_DEFAULT_ITERATIONS
): Promise<boolean> {
  if (!password || !storedHash || !storedSalt) return false;
  const derived = await hashPasswordPbkdf2(password, storedSalt, iterations || PBKDF2_DEFAULT_ITERATIONS);
  return constantTimeEqual(derived.hash, storedHash.trim().toLowerCase());
}

export interface SignedSessionPayload {
  sid: string;
  uid: string;
  email: string;
  role: string;
  exp: number;
}

async function importHmacKey(secret: string): Promise<CryptoKey> {
  const raw = new TextEncoder().encode(secret);
  const copy = new Uint8Array(raw.byteLength);
  copy.set(raw);
  return globalThis.crypto.subtle.importKey(
    'raw',
    copy.buffer,
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign', 'verify']
  );
}

export async function createSignedSessionToken(
  payload: SignedSessionPayload,
  secret: string
): Promise<string> {
  const payloadStr = JSON.stringify(payload);
  const payloadB64 = base64UrlEncodeBytes(new TextEncoder().encode(payloadStr));
  const key = await importHmacKey(secret);
  const msg = new TextEncoder().encode(payloadB64);
  const msgCopy = new Uint8Array(msg.byteLength);
  msgCopy.set(msg);
  const sig = await globalThis.crypto.subtle.sign('HMAC', key, msgCopy.buffer);
  const sigB64 = base64UrlEncodeBytes(new Uint8Array(sig));
  return `${payloadB64}.${sigB64}`;
}

export async function verifySignedSessionToken(
  token: string,
  secret: string
): Promise<SignedSessionPayload | null> {
  if (!token || !secret) return null;
  const parts = token.split('.');
  if (parts.length !== 2) return null;
  const [payloadB64, sigB64] = parts;
  if (!payloadB64 || !sigB64) return null;

  try {
    const key = await importHmacKey(secret);
    const msg = new TextEncoder().encode(payloadB64);
    const msgCopy = new Uint8Array(msg.byteLength);
    msgCopy.set(msg);
    const expectedSig = await globalThis.crypto.subtle.sign('HMAC', key, msgCopy.buffer);
    const expectedSigB64 = base64UrlEncodeBytes(new Uint8Array(expectedSig));
    if (!constantTimeEqual(sigB64, expectedSigB64)) {
      return null;
    }
    const decoded = JSON.parse(
      new TextDecoder().decode(base64UrlDecodeBytes(payloadB64))
    ) as Partial<SignedSessionPayload>;
    if (
      !decoded.sid ||
      !decoded.uid ||
      !decoded.email ||
      typeof decoded.exp !== 'number' ||
      decoded.exp <= Math.floor(Date.now() / 1000)
    ) {
      return null;
    }
    return {
      sid: String(decoded.sid),
      uid: String(decoded.uid),
      email: String(decoded.email).trim().toLowerCase(),
      role: String(decoded.role || 'customer'),
      exp: decoded.exp,
    };
  } catch {
    return null;
  }
}

export function parseCookieHeader(cookieHeader: string | null | undefined): Record<string, string> {
  const out: Record<string, string> = {};
  if (!cookieHeader) return out;
  for (const part of cookieHeader.split(';')) {
    const idx = part.indexOf('=');
    if (idx <= 0) continue;
    const k = part.slice(0, idx).trim();
    const v = part.slice(idx + 1).trim();
    if (k) {
      try {
        out[k] = decodeURIComponent(v);
      } catch {
        out[k] = v;
      }
    }
  }
  return out;
}

export function buildSessionCookieHeader(token: string, isHttps = true): string {
  const securePart = isHttps ? '; Secure' : '';
  return `${SESSION_COOKIE_NAME}=${encodeURIComponent(
    token
  )}; Path=/; HttpOnly${securePart}; SameSite=Lax; Max-Age=${SESSION_TTL_SECONDS}`;
}

export function buildLogoutCookieHeader(isHttps = true): string {
  const securePart = isHttps ? '; Secure' : '';
  return `${SESSION_COOKIE_NAME}=; Path=/; HttpOnly${securePart}; SameSite=Lax; Max-Age=0`;
}

export function hasD1Permission(
  staff: Pick<R2StaffAuthorityContext, 'allowed' | 'isSuperAdmin' | 'role' | 'permissions' | 'hasExplicitPermissions'>,
  perm: PermissionKey
): boolean {
  if (!staff.allowed) return false;
  if (staff.isSuperAdmin || isSuperAdminRole(staff.role)) return true;
  if (staff.permissions.includes(perm)) return true;
  if (!staff.hasExplicitPermissions) {
    return (ROLE_DEFAULT_PERMS[staff.role] || []).includes(perm);
  }
  return false;
}

export interface D1AdminIdentity extends R2StaffAuthorityContext {
  displayName: string;
  username: string;
  canManageManagers: boolean;
  passwordConfigured: boolean;
}

export async function getActiveStaffFromD1(
  db: D1DatabaseLike,
  lookup: { uid?: string; email?: string; username?: string }
): Promise<D1AdminIdentity | null> {
  const cleanEmail = (lookup.email || '').trim().toLowerCase();
  const cleanUid = (lookup.uid || '').trim();
  const cleanUsername = (lookup.username || '').trim().toLowerCase();

  let adminRow: Record<string, unknown> | null = null;
  if (cleanUid) {
    adminRow = await db
      .prepare(
        'SELECT uid, email, username, display_name, role, permissions_json, active, is_active, status, password_hash FROM admins WHERE uid = ? LIMIT 1'
      )
      .bind(cleanUid)
      .first();
  }
  if (!adminRow && cleanEmail) {
    adminRow = await db
      .prepare(
        'SELECT uid, email, username, display_name, role, permissions_json, active, is_active, status, password_hash FROM admins WHERE lower(email) = ? LIMIT 1'
      )
      .bind(cleanEmail)
      .first();
  }
  if (!adminRow && cleanUsername) {
    adminRow = await db
      .prepare(
        'SELECT uid, email, username, display_name, role, permissions_json, active, is_active, status, password_hash FROM admins WHERE lower(username) = ? LIMIT 1'
      )
      .bind(cleanUsername)
      .first();
  }

  const effectiveEmail =
    typeof adminRow?.email === 'string' && adminRow.email.trim()
      ? adminRow.email.trim().toLowerCase()
      : cleanEmail;

  let rbacRow: Record<string, unknown> | null = null;
  if (effectiveEmail) {
    rbacRow = await db
      .prepare(
        'SELECT email, uid, username, display_name, role, permissions_json, status FROM rbac_roles WHERE lower(email) = ? LIMIT 1'
      )
      .bind(effectiveEmail)
      .first();
  }

  if (!adminRow && !rbacRow) return null;

  const adminDisabled =
    adminRow &&
    (!asBool(adminRow.active, true) ||
      !asBool(adminRow.is_active, true) ||
      ['disabled', 'suspended', 'inactive', 'revoked'].includes(
        String(adminRow.status || '').trim().toLowerCase()
      ));
  const rbacDisabled =
    rbacRow &&
    ['disabled', 'suspended', 'inactive', 'revoked'].includes(
      String(rbacRow.status || '').trim().toLowerCase()
    );

  if (adminDisabled || rbacDisabled) {
    return null;
  }

  const role = String(adminRow?.role || rbacRow?.role || '').trim().toLowerCase();
  if (!VALID_ROLE_SET.has(role)) return null;

  const adminPerms = safeJsonParse<string[]>(adminRow?.permissions_json, []);
  const rbacPerms = safeJsonParse<string[]>(rbacRow?.permissions_json, []);
  const hasExplicitPermissions =
    (Array.isArray(adminPerms) && adminPerms.length > 0) ||
    (Array.isArray(rbacPerms) && rbacPerms.length > 0);
  const permissions = Array.from(new Set([...(adminPerms || []), ...(rbacPerms || [])]));
  const isSuper = isSuperAdminRole(role);

  return {
    allowed: true,
    uid: String(adminRow?.uid || rbacRow?.uid || cleanUid || effectiveEmail),
    email: effectiveEmail,
    username: String(adminRow?.username || rbacRow?.username || ''),
    displayName: String(adminRow?.display_name || rbacRow?.display_name || effectiveEmail),
    role,
    status: 'active',
    isPrimarySuperAdmin: isSuper && effectiveEmail === 'homerecipefoods.l@gmail.com',
    isSuperAdmin: isSuper,
    canManageManagers: isSuper || permissions.includes('manager_manage'),
    permissions,
    hasExplicitPermissions,
    source: adminRow ? 'admins' : 'rbac_roles',
    passwordConfigured: Boolean(
      typeof adminRow?.password_hash === 'string' && adminRow.password_hash.trim()
    ),
  };
}

export async function loginAdminWithPasswordD1(params: {
  db: D1DatabaseLike;
  identifier: string;
  password: string;
  sessionSecret: string;
}): Promise<
  | { ok: true; token: string; identity: D1AdminIdentity; expiresAt: string }
  | { ok: false; status: number; code: string; message: string }
> {
  const idLower = params.identifier.trim().toLowerCase();
  if (!idLower || !params.password) {
    return {
      ok: false,
      status: 400,
      code: 'VALIDATION_ERROR',
      message: 'Email or username and password are required.',
    };
  }

  const row = await params.db
    .prepare(
      'SELECT uid, email, username, role, active, is_active, status, password_hash, password_salt, password_iterations FROM admins WHERE lower(email) = ? OR lower(username) = ? LIMIT 1'
    )
    .bind(idLower, idLower)
    .first();

  if (!row) {
    return {
      ok: false,
      status: 401,
      code: 'INVALID_CREDENTIALS',
      message: 'Invalid email/username or password.',
    };
  }

  const active =
    asBool(row.active, true) &&
    asBool(row.is_active, true) &&
    String(row.status || 'active').trim().toLowerCase() === 'active';
  if (!active) {
    return {
      ok: false,
      status: 403,
      code: 'ACCOUNT_DISABLED',
      message: 'This administrator account is currently disabled.',
    };
  }

  const storedHash = String(row.password_hash || '');
  const storedSalt = String(row.password_salt || '');
  const storedIterations = Number(row.password_iterations || PBKDF2_DEFAULT_ITERATIONS);

  if (!storedHash || !storedSalt) {
    return {
      ok: false,
      status: 409,
      code: 'PASSWORD_ENROLLMENT_REQUIRED',
      message:
        'Password sign-in has not been enrolled for this migrated account yet. Sign in with Firebase Auth first or set a password via Super Admin.',
    };
  }

  const valid = await verifyPasswordPbkdf2(
    params.password,
    storedHash,
    storedSalt,
    storedIterations
  );
  if (!valid) {
    return {
      ok: false,
      status: 401,
      code: 'INVALID_CREDENTIALS',
      message: 'Invalid email/username or password.',
    };
  }

  const identity = await getActiveStaffFromD1(params.db, {
    uid: String(row.uid || ''),
    email: String(row.email || ''),
  });
  if (!identity) {
    return {
      ok: false,
      status: 403,
      code: 'PERMISSION_DENIED',
      message: 'Active administrator privileges were not found.',
    };
  }

  const session = await createAdminSessionD1({
    db: params.db,
    identity,
    sessionSecret: params.sessionSecret,
  });

  const nowIso = new Date().toISOString();
  await params.db
    .prepare('UPDATE admins SET last_login_at = ?, updated_at = ? WHERE uid = ?')
    .bind(nowIso, nowIso, identity.uid)
    .run()
    .catch(() => undefined);

  return {
    ok: true,
    token: session.token,
    expiresAt: session.expiresAt,
    identity,
  };
}

export async function createAdminSessionD1(params: {
  db: D1DatabaseLike;
  identity: D1AdminIdentity;
  sessionSecret: string;
}): Promise<{ sessionId: string; token: string; expiresAt: string }> {
  const randBytes = globalThis.crypto.getRandomValues(new Uint8Array(18));
  const sessionId = `sess_${toHex(randBytes)}`;
  const nowSec = Math.floor(Date.now() / 1000);
  const expSec = nowSec + SESSION_TTL_SECONDS;
  const nowIso = new Date(nowSec * 1000).toISOString();
  const expiresAt = new Date(expSec * 1000).toISOString();

  const token = await createSignedSessionToken(
    {
      sid: sessionId,
      uid: params.identity.uid,
      email: params.identity.email,
      role: params.identity.role,
      exp: expSec,
    },
    params.sessionSecret
  );
  const tokenHash = await sha256HexString(token);

  await params.db
    .prepare(
      'INSERT INTO admin_sessions (id, uid, email, role, token_hash, expires_at, created_at, revoked_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)'
    )
    .bind(
      sessionId,
      params.identity.uid,
      params.identity.email,
      params.identity.role,
      tokenHash,
      expiresAt,
      nowIso,
      ''
    )
    .run();

  return { sessionId, token, expiresAt };
}

export async function authenticateSessionCookieD1(params: {
  db: D1DatabaseLike;
  cookieHeader: string | null | undefined;
  sessionSecret: string;
}): Promise<{ identity: D1AdminIdentity; sessionId: string } | null> {
  if (!params.sessionSecret) return null;
  const cookies = parseCookieHeader(params.cookieHeader);
  const rawToken = cookies[SESSION_COOKIE_NAME];
  if (!rawToken) return null;

  const parsed = await verifySignedSessionToken(rawToken, params.sessionSecret);
  if (!parsed) return null;

  const tokenHash = await sha256HexString(rawToken);
  const sessionRow = await params.db
    .prepare(
      'SELECT id, uid, email, expires_at, revoked_at FROM admin_sessions WHERE id = ? AND token_hash = ? LIMIT 1'
    )
    .bind(parsed.sid, tokenHash)
    .first();

  if (!sessionRow) return null;
  if (typeof sessionRow.revoked_at === 'string' && sessionRow.revoked_at.trim() !== '') {
    return null;
  }
  const expMs = Date.parse(String(sessionRow.expires_at || ''));
  if (Number.isNaN(expMs) || expMs <= Date.now()) {
    return null;
  }

  const identity = await getActiveStaffFromD1(params.db, {
    uid: parsed.uid,
    email: parsed.email,
  });
  if (!identity) return null;

  return { identity, sessionId: parsed.sid };
}

export async function revokeAdminSessionD1(params: {
  db: D1DatabaseLike;
  cookieHeader: string | null | undefined;
  sessionSecret: string;
}): Promise<boolean> {
  const cookies = parseCookieHeader(params.cookieHeader);
  const rawToken = cookies[SESSION_COOKIE_NAME];
  if (!rawToken || !params.sessionSecret) return false;
  const parsed = await verifySignedSessionToken(rawToken, params.sessionSecret);
  if (!parsed) return false;
  const nowIso = new Date().toISOString();
  await params.db
    .prepare('UPDATE admin_sessions SET revoked_at = ? WHERE id = ?')
    .bind(nowIso, parsed.sid)
    .run();
  return true;
}

export async function setAdminPasswordD1(params: {
  db: D1DatabaseLike;
  targetUidOrEmail: string;
  newPassword: string;
}): Promise<{ ok: boolean; message?: string }> {
  if (params.newPassword.length < 8 || params.newPassword.length > 128) {
    return { ok: false, message: 'Password must be between 8 and 128 characters.' };
  }
  const key = params.targetUidOrEmail.trim();
  const { hash, salt, iterations } = await hashPasswordPbkdf2(params.newPassword);
  const nowIso = new Date().toISOString();
  const res = await params.db
    .prepare(
      'UPDATE admins SET password_hash = ?, password_salt = ?, password_iterations = ?, updated_at = ? WHERE uid = ? OR lower(email) = ?'
    )
    .bind(hash, salt, iterations, nowIso, key, key.toLowerCase())
    .run();
  if ((res.meta?.changes ?? 0) === 0) {
    return { ok: false, message: 'Administrator record not found in D1.' };
  }
  return { ok: true };
}

export function rowToProductRecord(row: Record<string, unknown>): Record<string, unknown> {
  const extra = safeJsonParse<Record<string, unknown>>(row.extra_json, {});
  const images = safeJsonParse<string[]>(row.images_json, []);
  const ingredients = safeJsonParse<string[]>(row.ingredients_json, []);
  const sizes = safeJsonParse<string[]>(row.sizes_json, []);
  const occasions = safeJsonParse<string[]>(row.occasions_json, []);
  const showrooms = safeJsonParse<string[]>(row.showrooms_json, []);
  const imageUrl = String(row.image_url || images[0] || '');

  return {
    ...extra,
    id: String(row.id),
    name: String(row.name || extra.name || ''),
    nameBn: String(row.name_bn || row.name || extra.nameBn || ''),
    nameEn: String(row.name_en || extra.nameEn || ''),
    name_bn: String(row.name_bn || row.name || ''),
    name_en: String(row.name_en || ''),
    slug: String(row.slug || row.id),
    category: String(row.category_slug || extra.category || ''),
    categorySlug: String(row.category_slug || ''),
    categoryId: String(row.category_id || row.category_slug || ''),
    categoryName: String(row.category_name || ''),
    categoryNameEn: String(row.category_name_en || ''),
    productType: String(row.product_type || extra.productType || 'Signature Item'),
    price: Number(row.price ?? 0),
    ...(row.old_price !== null && row.old_price !== undefined ? { old_price: Number(row.old_price) } : {}),
    discount: String(row.discount || ''),
    price_label: String(row.price_label || ''),
    priceUnit: String(row.price_unit || row.unit || 'Piece'),
    unit: String(row.unit || row.price_unit || 'Piece'),
    shortDescription: String(row.short_description || ''),
    shortDescriptionEn: String(row.short_description_en || ''),
    short_description_bn: String(row.short_description || ''),
    short_description_en: String(row.short_description_en || ''),
    description: String(row.description || ''),
    descriptionEn: String(row.description_en || ''),
    description_bn: String(row.description || ''),
    description_en: String(row.description_en || ''),
    image: imageUrl,
    imageUrl,
    imageKey: String(row.image_key || ''),
    imageAlt: String(row.image_alt || ''),
    images,
    ingredients,
    sizes,
    weight: String(row.weight || ''),
    occasions,
    showrooms,
    availability: String(row.availability || 'In Showroom'),
    importantNotes: String(row.important_notes || ''),
    featured: asBool(row.featured, false),
    popular: asBool(row.popular, false),
    visible: asBool(row.visible, true),
    active: asBool(row.active, true),
    isActive: asBool(row.is_active, true),
    deleted: asBool(row.deleted, false),
    display_order: Number(row.display_order ?? 0),
    status: String(row.status || 'published'),
    masterKey: String(row.master_key || ''),
    ...(row.rating !== null && row.rating !== undefined ? { rating: Number(row.rating) } : {}),
    ...(row.stock !== null && row.stock !== undefined ? { stock: Number(row.stock) } : {}),
    sku: String(row.sku || ''),
    createdBy: String(row.created_by || ''),
    updatedBy: String(row.updated_by || ''),
    createdAt: String(row.created_at || ''),
    updatedAt: String(row.updated_at || ''),
  };
}

export async function queryProductsD1(
  db: D1DatabaseLike,
  options?: { includeHidden?: boolean; category?: string; search?: string; limit?: number; offset?: number }
): Promise<Record<string, unknown>[]> {
  const conditions: string[] = [];
  const params: unknown[] = [];

  if (!options?.includeHidden) {
    conditions.push('deleted = 0 AND visible = 1 AND active = 1');
  }
  if (options?.category && options.category !== 'all') {
    conditions.push('category_slug = ?');
    params.push(options.category.trim().toLowerCase());
  }
  if (options?.search && options.search.trim()) {
    const q = `%${options.search.trim().toLowerCase()}%`;
    conditions.push(
      '(lower(name_en) LIKE ? OR lower(name_bn) LIKE ? OR lower(name) LIKE ? OR lower(slug) LIKE ?)'
    );
    params.push(q, q, q, q);
  }

  const whereClause = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';
  const limit = Math.min(1000, Math.max(1, options?.limit ?? 500));
  const offset = Math.max(0, options?.offset ?? 0);

  const sql = `SELECT id, name, name_bn, name_en, slug, category_id, category_slug, category_name, category_name_en, product_type, price, old_price, discount, price_label, price_unit, unit, short_description, short_description_en, description, description_en, image_url, image_key, image_alt, images_json, ingredients_json, sizes_json, weight, occasions_json, showrooms_json, availability, important_notes, featured, popular, visible, active, is_active, deleted, display_order, status, master_key, rating, stock, sku, extra_json, created_by, updated_by, created_at, updated_at FROM products ${whereClause} ORDER BY display_order ASC, name_en ASC LIMIT ? OFFSET ?`;

  const res = await db.prepare(sql).bind(...params, limit, offset).all();
  return (res.results || []).map(rowToProductRecord);
}

export async function getProductByIdD1(
  db: D1DatabaseLike,
  id: string
): Promise<Record<string, unknown> | null> {
  if (!isValidD1RecordId(id)) return null;
  const row = await db
    .prepare(
      'SELECT id, name, name_bn, name_en, slug, category_id, category_slug, category_name, category_name_en, product_type, price, old_price, discount, price_label, price_unit, unit, short_description, short_description_en, description, description_en, image_url, image_key, image_alt, images_json, ingredients_json, sizes_json, weight, occasions_json, showrooms_json, availability, important_notes, featured, popular, visible, active, is_active, deleted, display_order, status, master_key, rating, stock, sku, extra_json, created_by, updated_by, created_at, updated_at FROM products WHERE id = ? OR slug = ? LIMIT 1'
    )
    .bind(id, id)
    .first();
  return row ? rowToProductRecord(row) : null;
}

export async function upsertProductD1(
  db: D1DatabaseLike,
  id: string,
  data: Record<string, unknown>,
  actorEmail = ''
): Promise<Record<string, unknown>> {
  if (!isValidD1RecordId(id)) {
    throw new Error(`Invalid product ID "${id}".`);
  }
  const existing = await getProductByIdD1(db, id);
  const merged: Record<string, unknown> = { ...(existing || {}), ...data, id };
  const nowIso = new Date().toISOString();

  const imgs = Array.isArray(merged.images)
    ? (merged.images as unknown[]).filter((u): u is string => typeof u === 'string' && u.trim().length > 0)
    : [];
  const primaryImage = String(merged.imageUrl || merged.image || imgs[0] || '');
  const slug = String(merged.slug || id).trim().toLowerCase() || id.toLowerCase();

  await db
    .prepare(
      `INSERT INTO products (id, name, name_bn, name_en, slug, category_id, category_slug, category_name, category_name_en, product_type, price, old_price, discount, price_label, price_unit, unit, short_description, short_description_en, description, description_en, image_url, image_key, image_alt, images_json, ingredients_json, sizes_json, weight, occasions_json, showrooms_json, availability, important_notes, featured, popular, visible, active, is_active, deleted, display_order, status, master_key, rating, stock, sku, extra_json, created_by, updated_by, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(id) DO UPDATE SET
         name=excluded.name, name_bn=excluded.name_bn, name_en=excluded.name_en, slug=excluded.slug,
         category_id=excluded.category_id, category_slug=excluded.category_slug,
         category_name=excluded.category_name, category_name_en=excluded.category_name_en,
         product_type=excluded.product_type, price=excluded.price, old_price=excluded.old_price,
         discount=excluded.discount, price_label=excluded.price_label, price_unit=excluded.price_unit,
         unit=excluded.unit, short_description=excluded.short_description,
         short_description_en=excluded.short_description_en, description=excluded.description,
         description_en=excluded.description_en, image_url=excluded.image_url, image_key=excluded.image_key,
         image_alt=excluded.image_alt, images_json=excluded.images_json,
         ingredients_json=excluded.ingredients_json, sizes_json=excluded.sizes_json,
         weight=excluded.weight, occasions_json=excluded.occasions_json,
         showrooms_json=excluded.showrooms_json, availability=excluded.availability,
         important_notes=excluded.important_notes, featured=excluded.featured,
         popular=excluded.popular, visible=excluded.visible, active=excluded.active,
         is_active=excluded.is_active, deleted=excluded.deleted,
         display_order=excluded.display_order, status=excluded.status,
         master_key=excluded.master_key, rating=excluded.rating, stock=excluded.stock,
         sku=excluded.sku, extra_json=excluded.extra_json, updated_by=excluded.updated_by,
         updated_at=excluded.updated_at`
    )
    .bind(
      id,
      String(merged.name || merged.nameBn || merged.nameEn || id),
      String(merged.nameBn || merged.name_bn || merged.name || ''),
      String(merged.nameEn || merged.name_en || merged.name || id),
      slug,
      String(merged.categoryId || merged.categorySlug || merged.category || ''),
      String(merged.categorySlug || merged.category || 'uncategorized').trim().toLowerCase(),
      String(merged.categoryName || ''),
      String(merged.categoryNameEn || ''),
      String(merged.productType || ''),
      Number(merged.price ?? 0) || 0,
      typeof merged.old_price === 'number' && Number.isFinite(merged.old_price) ? merged.old_price : null,
      String(merged.discount || ''),
      String(merged.price_label || ''),
      String(merged.priceUnit || merged.unit || 'Piece'),
      String(merged.unit || merged.priceUnit || 'Piece'),
      String(merged.shortDescription || merged.short_description_bn || ''),
      String(merged.shortDescriptionEn || merged.short_description_en || ''),
      String(merged.description || merged.description_bn || ''),
      String(merged.descriptionEn || merged.description_en || ''),
      primaryImage,
      String(merged.imageKey || ''),
      String(merged.imageAlt || merged.nameEn || merged.name || ''),
      JSON.stringify(imgs),
      JSON.stringify(Array.isArray(merged.ingredients) ? merged.ingredients : []),
      JSON.stringify(Array.isArray(merged.sizes) ? merged.sizes : []),
      String(merged.weight || ''),
      JSON.stringify(Array.isArray(merged.occasions) ? merged.occasions : []),
      JSON.stringify(Array.isArray(merged.showrooms) ? merged.showrooms : []),
      String(merged.availability || 'In Showroom'),
      String(merged.importantNotes || ''),
      asBool(merged.featured, false) ? 1 : 0,
      asBool(merged.popular, false) ? 1 : 0,
      asBool(merged.visible, true) ? 1 : 0,
      asBool(merged.active, true) ? 1 : 0,
      asBool(merged.isActive, true) ? 1 : 0,
      asBool(merged.deleted, false) ? 1 : 0,
      Math.trunc(Number(merged.display_order ?? 0) || 0),
      String(merged.status || 'published'),
      String(merged.masterKey || ''),
      typeof merged.rating === 'number' && Number.isFinite(merged.rating) ? merged.rating : null,
      typeof merged.stock === 'number' && Number.isFinite(merged.stock) ? Math.trunc(merged.stock) : null,
      String(merged.sku || ''),
      JSON.stringify(merged),
      String(merged.createdBy || actorEmail || ''),
      actorEmail || String(merged.updatedBy || ''),
      String(merged.createdAt || existing?.createdAt || nowIso),
      nowIso
    )
    .run();

  return (await getProductByIdD1(db, id)) || merged;
}

export async function deleteProductD1(db: D1DatabaseLike, id: string): Promise<boolean> {
  if (!isValidD1RecordId(id)) return false;
  const res = await db.prepare('DELETE FROM products WHERE id = ?').bind(id).run();
  return (res.meta?.changes ?? 0) > 0;
}

export function rowToCategoryRecord(row: Record<string, unknown>): Record<string, unknown> {
  const extra = safeJsonParse<Record<string, unknown>>(row.extra_json, {});
  return {
    ...extra,
    id: String(row.id),
    name: String(row.name || ''),
    nameEn: String(row.name_en || ''),
    name_bn: String(row.name || ''),
    name_en: String(row.name_en || ''),
    slug: String(row.slug || row.id),
    icon: String(row.icon || ''),
    image: String(row.image_url || ''),
    imageUrl: String(row.image_url || ''),
    imageKey: String(row.image_key || ''),
    description: String(row.description || ''),
    descriptionEn: String(row.description_en || ''),
    order: Number(row.display_order ?? 0),
    visible: asBool(row.visible, true),
    active: asBool(row.active, true),
    deleted: asBool(row.deleted, false),
    archivedAt: String(row.archived_at || ''),
    seoTitle: String(row.seo_title || ''),
    seoDescription: String(row.seo_description || ''),
    createdAt: String(row.created_at || ''),
    updatedAt: String(row.updated_at || ''),
  };
}

export async function queryCategoriesD1(
  db: D1DatabaseLike,
  includeHidden = false
): Promise<Record<string, unknown>[]> {
  const whereClause = includeHidden ? '' : 'WHERE deleted = 0 AND visible = 1 AND active = 1';
  const res = await db
    .prepare(
      `SELECT id, name, name_en, slug, icon, image_url, image_key, description, description_en, display_order, visible, active, deleted, archived_at, seo_title, seo_description, extra_json, created_at, updated_at FROM categories ${whereClause} ORDER BY display_order ASC, name_en ASC`
    )
    .all();
  return (res.results || []).map(rowToCategoryRecord);
}

export async function upsertCategoryD1(
  db: D1DatabaseLike,
  id: string,
  data: Record<string, unknown>
): Promise<void> {
  if (!isValidD1RecordId(id)) throw new Error('Invalid category ID');
  const nowIso = new Date().toISOString();
  const slug = String(data.slug || id).trim().toLowerCase() || id.toLowerCase();
  await db
    .prepare(
      `INSERT INTO categories (id, name, name_en, slug, icon, image_url, image_key, description, description_en, display_order, visible, active, deleted, archived_at, seo_title, seo_description, extra_json, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(id) DO UPDATE SET
         name=excluded.name, name_en=excluded.name_en, slug=excluded.slug, icon=excluded.icon,
         image_url=excluded.image_url, image_key=excluded.image_key, description=excluded.description,
         description_en=excluded.description_en, display_order=excluded.display_order,
         visible=excluded.visible, active=excluded.active, deleted=excluded.deleted,
         archived_at=excluded.archived_at, seo_title=excluded.seo_title,
         seo_description=excluded.seo_description, extra_json=excluded.extra_json,
         updated_at=excluded.updated_at`
    )
    .bind(
      id,
      String(data.name || data.name_bn || id),
      String(data.nameEn || data.name_en || data.name || id),
      slug,
      String(data.icon || ''),
      String(data.image || data.imageUrl || ''),
      String(data.imageKey || ''),
      String(data.description || data.description_bn || ''),
      String(data.descriptionEn || data.description_en || ''),
      Math.trunc(Number(data.order ?? data.display_order ?? 0) || 0),
      asBool(data.visible, true) ? 1 : 0,
      asBool(data.active, true) ? 1 : 0,
      asBool(data.deleted, false) ? 1 : 0,
      String(data.archivedAt || ''),
      String(data.seoTitle || ''),
      String(data.seoDescription || ''),
      JSON.stringify({ ...data, id }),
      String(data.createdAt || nowIso),
      nowIso
    )
    .run();
}

export async function deleteCategoryD1(db: D1DatabaseLike, id: string): Promise<boolean> {
  if (!isValidD1RecordId(id)) return false;
  const res = await db.prepare('DELETE FROM categories WHERE id = ?').bind(id).run();
  return (res.meta?.changes ?? 0) > 0;
}

export function rowToOutletRecord(row: Record<string, unknown>): Record<string, unknown> {
  const extra = safeJsonParse<Record<string, unknown>>(row.extra_json, {});
  const images = safeJsonParse<string[]>(row.images_json, []);
  const availableCategories = safeJsonParse<string[]>(row.available_categories_json, []);
  const availableProducts = safeJsonParse<string[]>(row.available_products_json, []);
  return {
    ...extra,
    id: String(row.id),
    name: String(row.name || ''),
    nameEn: String(row.name_en || ''),
    name_bn: String(row.name || ''),
    name_en: String(row.name_en || ''),
    area: String(row.area || ''),
    areaEn: String(row.area_en || ''),
    address: String(row.address || ''),
    addressEn: String(row.address_en || ''),
    description: String(row.description || ''),
    descriptionEn: String(row.description_en || ''),
    phone: String(row.phone || ''),
    alternate_phone: String(row.alternate_phone || ''),
    email: String(row.email || ''),
    openingHours: String(row.opening_hours || ''),
    openingHoursEn: String(row.opening_hours_en || ''),
    opening_time: String(row.opening_time || ''),
    closing_time: String(row.closing_time || ''),
    weekly_holiday: String(row.weekly_holiday || ''),
    region: String(row.region || ''),
    orderLineEn: String(row.order_line_en || ''),
    orderLineBn: String(row.order_line_bn || ''),
    mapUrl: String(row.map_url || ''),
    lat: Number(row.lat ?? 0),
    lng: Number(row.lng ?? 0),
    imageUrl: String(row.image_url || images[0] || ''),
    imageKey: String(row.image_key || ''),
    images,
    available_categories: availableCategories,
    available_products: availableProducts,
    isMain: asBool(row.is_main, false),
    active: asBool(row.active, true),
    visible: asBool(row.visible, true),
    deleted: asBool(row.deleted, false),
    display_order: Number(row.display_order ?? 0),
    archivedAt: String(row.archived_at || ''),
    seoTitle: String(row.seo_title || ''),
    seoDescription: String(row.seo_description || ''),
    createdAt: String(row.created_at || ''),
    updatedAt: String(row.updated_at || ''),
  };
}

export async function queryOutletsD1(
  db: D1DatabaseLike,
  includeHidden = false
): Promise<Record<string, unknown>[]> {
  const whereClause = includeHidden ? '' : 'WHERE deleted = 0 AND visible = 1 AND active = 1';
  const res = await db
    .prepare(
      `SELECT id, name, name_en, area, area_en, address, address_en, description, description_en, phone, alternate_phone, email, opening_hours, opening_hours_en, opening_time, closing_time, weekly_holiday, region, order_line_en, order_line_bn, map_url, lat, lng, image_url, image_key, images_json, available_categories_json, available_products_json, is_main, active, visible, deleted, display_order, archived_at, seo_title, seo_description, extra_json, created_at, updated_at FROM outlets ${whereClause} ORDER BY is_main DESC, display_order ASC, name ASC`
    )
    .all();
  return (res.results || []).map(rowToOutletRecord);
}

export async function upsertOutletD1(
  db: D1DatabaseLike,
  id: string,
  data: Record<string, unknown>
): Promise<void> {
  if (!isValidD1RecordId(id)) throw new Error('Invalid outlet ID');
  const nowIso = new Date().toISOString();
  const imgs = Array.isArray(data.images)
    ? (data.images as unknown[]).filter((u): u is string => typeof u === 'string' && u.trim().length > 0)
    : [];
  const primaryImg = String(data.imageUrl || data.image || imgs[0] || '');
  await db
    .prepare(
      `INSERT INTO outlets (id, name, name_en, area, area_en, address, address_en, description, description_en, phone, alternate_phone, email, opening_hours, opening_hours_en, opening_time, closing_time, weekly_holiday, region, order_line_en, order_line_bn, map_url, lat, lng, image_url, image_key, images_json, available_categories_json, available_products_json, is_main, active, visible, deleted, display_order, archived_at, seo_title, seo_description, extra_json, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(id) DO UPDATE SET
         name=excluded.name, name_en=excluded.name_en, area=excluded.area, area_en=excluded.area_en,
         address=excluded.address, address_en=excluded.address_en, description=excluded.description,
         description_en=excluded.description_en, phone=excluded.phone, alternate_phone=excluded.alternate_phone,
         email=excluded.email, opening_hours=excluded.opening_hours, opening_hours_en=excluded.opening_hours_en,
         opening_time=excluded.opening_time, closing_time=excluded.closing_time,
         weekly_holiday=excluded.weekly_holiday, region=excluded.region,
         order_line_en=excluded.order_line_en, order_line_bn=excluded.order_line_bn,
         map_url=excluded.map_url, lat=excluded.lat, lng=excluded.lng,
         image_url=excluded.image_url, image_key=excluded.image_key, images_json=excluded.images_json,
         available_categories_json=excluded.available_categories_json,
         available_products_json=excluded.available_products_json, is_main=excluded.is_main,
         active=excluded.active, visible=excluded.visible, deleted=excluded.deleted,
         display_order=excluded.display_order, archived_at=excluded.archived_at,
         seo_title=excluded.seo_title, seo_description=excluded.seo_description,
         extra_json=excluded.extra_json, updated_at=excluded.updated_at`
    )
    .bind(
      id,
      String(data.name || data.name_bn || id),
      String(data.nameEn || data.name_en || ''),
      String(data.area || ''),
      String(data.areaEn || ''),
      String(data.address || data.address_bn || ''),
      String(data.addressEn || data.address_en || ''),
      String(data.description || data.description_bn || ''),
      String(data.descriptionEn || data.description_en || ''),
      String(data.phone || ''),
      String(data.alternate_phone || ''),
      String(data.email || ''),
      String(data.openingHours || ''),
      String(data.openingHoursEn || ''),
      String(data.opening_time || ''),
      String(data.closing_time || ''),
      String(data.weekly_holiday || ''),
      String(data.region || ''),
      String(data.orderLineEn || ''),
      String(data.orderLineBn || ''),
      String(data.mapUrl || ''),
      Number(data.lat ?? 0) || 0,
      Number(data.lng ?? 0) || 0,
      primaryImg,
      String(data.imageKey || ''),
      JSON.stringify(imgs),
      JSON.stringify(Array.isArray(data.available_categories) ? data.available_categories : []),
      JSON.stringify(Array.isArray(data.available_products) ? data.available_products : []),
      asBool(data.isMain, false) ? 1 : 0,
      asBool(data.active, true) ? 1 : 0,
      asBool(data.visible, true) ? 1 : 0,
      asBool(data.deleted, false) ? 1 : 0,
      Math.trunc(Number(data.display_order ?? 0) || 0),
      String(data.archivedAt || ''),
      String(data.seoTitle || ''),
      String(data.seoDescription || ''),
      JSON.stringify({ ...data, id }),
      String(data.createdAt || nowIso),
      nowIso
    )
    .run();
}

export async function deleteOutletD1(db: D1DatabaseLike, id: string): Promise<boolean> {
  if (!isValidD1RecordId(id)) return false;
  const res = await db.prepare('DELETE FROM outlets WHERE id = ?').bind(id).run();
  return (res.meta?.changes ?? 0) > 0;
}

export async function queryAdminsD1(db: D1DatabaseLike): Promise<Record<string, unknown>[]> {
  // Never select password_hash, password_salt, or reset_token_hash
  const res = await db
    .prepare(
      'SELECT uid, email, username, name, display_name, phone, manager_id, manager_title, role, permissions_json, active, is_active, status, CASE WHEN length(trim(password_hash)) > 0 THEN 1 ELSE 0 END AS password_configured, created_by, created_at, updated_at, last_login_at FROM admins ORDER BY created_at ASC'
    )
    .all();

  const mapped = (res.results || []).map((row) => {
    const uid = String(row.uid || '');
    const email = String(row.email || '').trim().toLowerCase();
    const displayName = String(row.display_name || row.name || email);
    const managerId = String(row.manager_id || '');
    const managerTitle = String(row.manager_title || '');
    const permissions = safeJsonParse<string[]>(row.permissions_json, []);
    const createdBy = String(row.created_by || '');
    const createdAt = String(row.created_at || '');
    const updatedAt = String(row.updated_at || '');
    const lastLoginAt = String(row.last_login_at || '');
    return {
      id: email || uid,
      uid,
      email,
      username: String(row.username || ''),
      name: String(row.name || displayName),
      displayName,
      display_name: displayName,
      phone: String(row.phone || ''),
      managerId,
      manager_id: managerId,
      managerTitle,
      manager_title: managerTitle,
      role: String(row.role || 'admin'),
      permissions,
      active: asBool(row.active, true),
      isActive: asBool(row.is_active, true),
      status: String(row.status || 'active'),
      passwordConfigured: asBool(row.password_configured, false),
      createdBy,
      created_by: createdBy,
      addedByEmail: createdBy,
      createdAt,
      created_at: createdAt,
      updatedAt,
      updated_at: updatedAt,
      lastLoginAt,
      last_login_at: lastLoginAt,
    };
  });

  // Merge any legacy rbac_roles rows that do not yet have a corresponding admins row
  const seenEmails = new Set(mapped.map((m) => String(m.email).toLowerCase()).filter(Boolean));
  const rbacRes = await db
    .prepare(
      'SELECT email, uid, username, name, display_name, phone, manager_id, manager_title, role, permissions_json, status, added_by_email, created_by, created_at, updated_at, last_login_at FROM rbac_roles ORDER BY created_at ASC'
    )
    .all()
    .catch(() => ({ results: [] as Record<string, unknown>[] }));

  for (const row of rbacRes.results || []) {
    const email = String(row.email || '').trim().toLowerCase();
    if (!email || seenEmails.has(email)) continue;
    seenEmails.add(email);
    const uid = String(row.uid || email);
    const displayName = String(row.display_name || row.name || email);
    const managerId = String(row.manager_id || '');
    const managerTitle = String(row.manager_title || '');
    const createdBy = String(row.created_by || row.added_by_email || '');
    const status = String(row.status || 'active');
    const isActive = status === 'active';
    mapped.push({
      id: email,
      uid,
      email,
      username: String(row.username || ''),
      name: String(row.name || displayName),
      displayName,
      display_name: displayName,
      phone: String(row.phone || ''),
      managerId,
      manager_id: managerId,
      managerTitle,
      manager_title: managerTitle,
      role: String(row.role || 'admin'),
      permissions: safeJsonParse<string[]>(row.permissions_json, []),
      active: isActive,
      isActive,
      status,
      passwordConfigured: false,
      createdBy,
      created_by: createdBy,
      addedByEmail: String(row.added_by_email || createdBy),
      createdAt: String(row.created_at || ''),
      created_at: String(row.created_at || ''),
      updatedAt: String(row.updated_at || ''),
      updated_at: String(row.updated_at || ''),
      lastLoginAt: String(row.last_login_at || ''),
      last_login_at: String(row.last_login_at || ''),
    });
  }

  return mapped;
}

export async function adminIdentityExistsD1(
  db: D1DatabaseLike,
  params: { email?: string; username?: string; managerId?: string; excludeUid?: string; excludeEmail?: string }
): Promise<{ emailExists: boolean; usernameExists: boolean; managerIdExists: boolean }> {
  const cleanEmail = (params.email || '').trim().toLowerCase();
  const cleanUsername = (params.username || '').trim().toLowerCase();
  const cleanManagerId = (params.managerId || '').trim().toUpperCase();
  const excludeUid = (params.excludeUid || '').trim();
  const excludeEmail = (params.excludeEmail || '').trim().toLowerCase();

  let emailExists = false;
  if (cleanEmail) {
    const row = await db
      .prepare('SELECT uid, email FROM admins WHERE lower(email) = ? LIMIT 1')
      .bind(cleanEmail)
      .first();
    if (row && String(row.uid || '') !== excludeUid && String(row.email || '').toLowerCase() !== excludeEmail) {
      emailExists = true;
    } else if (!row) {
      const rbacRow = await db
        .prepare('SELECT uid, email FROM rbac_roles WHERE lower(email) = ? LIMIT 1')
        .bind(cleanEmail)
        .first();
      if (
        rbacRow &&
        String(rbacRow.uid || '') !== excludeUid &&
        String(rbacRow.email || '').toLowerCase() !== excludeEmail
      ) {
        emailExists = true;
      }
    }
  }

  let usernameExists = false;
  if (cleanUsername) {
    const uRow = await db
      .prepare('SELECT username, email FROM admin_usernames WHERE lower(username) = ? LIMIT 1')
      .bind(cleanUsername)
      .first();
    if (uRow && String(uRow.email || '').trim().toLowerCase() !== excludeEmail && String(uRow.email || '').trim().toLowerCase() !== cleanEmail) {
      usernameExists = true;
    } else {
      const aRow = await db
        .prepare('SELECT uid, email FROM admins WHERE lower(username) = ? LIMIT 1')
        .bind(cleanUsername)
        .first();
      if (
        aRow &&
        String(aRow.uid || '') !== excludeUid &&
        String(aRow.email || '').trim().toLowerCase() !== excludeEmail
      ) {
        usernameExists = true;
      }
    }
  }

  let managerIdExists = false;
  if (cleanManagerId) {
    const mRow = await db
      .prepare('SELECT uid, email FROM admins WHERE upper(manager_id) = ? LIMIT 1')
      .bind(cleanManagerId)
      .first();
    if (
      mRow &&
      String(mRow.uid || '') !== excludeUid &&
      String(mRow.email || '').trim().toLowerCase() !== excludeEmail
    ) {
      managerIdExists = true;
    }
  }

  return { emailExists, usernameExists, managerIdExists };
}

export async function upsertAdminWithRbacD1(params: {
  db: D1DatabaseLike;
  uid: string;
  email: string;
  username?: string;
  name?: string;
  displayName: string;
  phone?: string;
  managerId?: string;
  managerTitle?: string;
  role: StaffRole;
  permissions: string[];
  status: 'active' | 'suspended' | 'disabled';
  creatorEmail: string;
}): Promise<void> {
  const emailLower = params.email.trim().toLowerCase();
  const usernameLower = (params.username || '').trim().toLowerCase();
  const isActiveInt = params.status === 'active' ? 1 : 0;
  const nowIso = new Date().toISOString();
  const permsJson = JSON.stringify(params.permissions);

  // Resolve canonical UID if an existing record for this email already exists with a different UID
  const existingByEmail = await params.db
    .prepare('SELECT uid FROM admins WHERE lower(email) = ? LIMIT 1')
    .bind(emailLower)
    .first()
    .catch(() => null);
  const existingUidForEmail =
    typeof existingByEmail?.uid === 'string' && existingByEmail.uid.trim()
      ? existingByEmail.uid.trim()
      : '';
  const targetUid = existingUidForEmail || params.uid.trim() || `adm_${Date.now()}`;

  const stmts: D1PreparedStatementLike[] = [
    params.db
      .prepare('DELETE FROM admin_usernames WHERE lower(email) = ? AND lower(username) != ?')
      .bind(emailLower, usernameLower),
    params.db
      .prepare(
        `INSERT INTO admins (uid, email, username, name, display_name, phone, manager_id, manager_title, role, permissions_json, active, is_active, status, created_by, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(uid) DO UPDATE SET
           email=excluded.email, username=excluded.username, name=excluded.name,
           display_name=excluded.display_name, phone=excluded.phone, manager_id=excluded.manager_id,
           manager_title=excluded.manager_title, role=excluded.role, permissions_json=excluded.permissions_json,
           active=excluded.active, is_active=excluded.is_active, status=excluded.status, updated_at=excluded.updated_at`
      )
      .bind(
        targetUid,
        emailLower,
        usernameLower,
        params.name || params.displayName,
        params.displayName,
        params.phone || '',
        params.managerId || '',
        params.managerTitle || '',
        params.role,
        permsJson,
        isActiveInt,
        isActiveInt,
        params.status,
        params.creatorEmail,
        nowIso,
        nowIso
      ),
    params.db
      .prepare(
        `INSERT INTO rbac_roles (email, uid, username, name, display_name, phone, manager_id, manager_title, role, permissions_json, status, added_by_email, created_by, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(email) DO UPDATE SET
           uid=excluded.uid, username=excluded.username, name=excluded.name, display_name=excluded.display_name,
           phone=excluded.phone, manager_id=excluded.manager_id, manager_title=excluded.manager_title,
           role=excluded.role, permissions_json=excluded.permissions_json, status=excluded.status, updated_at=excluded.updated_at`
      )
      .bind(
        emailLower,
        targetUid,
        usernameLower,
        params.name || params.displayName,
        params.displayName,
        params.phone || '',
        params.managerId || '',
        params.managerTitle || '',
        params.role,
        permsJson,
        params.status,
        params.creatorEmail,
        params.creatorEmail,
        nowIso,
        nowIso
      ),
  ];

  if (usernameLower) {
    stmts.push(
      params.db
        .prepare(
          `INSERT INTO admin_usernames (username, email, active, updated_at)
           VALUES (?, ?, ?, ?)
           ON CONFLICT(username) DO UPDATE SET email=excluded.email, active=excluded.active, updated_at=excluded.updated_at`
        )
        .bind(usernameLower, emailLower, isActiveInt, nowIso)
    );
  }

  await params.db.batch(stmts);
}

export async function updateAdminStatusD1(params: {
  db: D1DatabaseLike;
  uidOrEmail: string;
  status: 'active' | 'suspended' | 'disabled';
}): Promise<boolean> {
  const key = params.uidOrEmail.trim();
  const isActiveInt = params.status === 'active' ? 1 : 0;
  const nowIso = new Date().toISOString();
  const row = await params.db
    .prepare('SELECT uid, email FROM admins WHERE uid = ? OR lower(email) = ? LIMIT 1')
    .bind(key, key.toLowerCase())
    .first();
  const res = await params.db
    .prepare(
      'UPDATE admins SET active = ?, is_active = ?, status = ?, updated_at = ? WHERE uid = ? OR lower(email) = ?'
    )
    .bind(isActiveInt, isActiveInt, params.status, nowIso, key, key.toLowerCase())
    .run();
  await params.db
    .prepare('UPDATE rbac_roles SET status = ?, updated_at = ? WHERE uid = ? OR lower(email) = ?')
    .bind(params.status, nowIso, key, key.toLowerCase())
    .run();
  const targetEmail = String(row?.email || (key.includes('@') ? key : '')).trim().toLowerCase();
  if (targetEmail) {
    await params.db
      .prepare('UPDATE admin_usernames SET active = ?, updated_at = ? WHERE lower(email) = ?')
      .bind(isActiveInt, nowIso, targetEmail)
      .run()
      .catch(() => undefined);
  }
  if (isActiveInt === 0) {
    await params.db
      .prepare('UPDATE admin_sessions SET revoked_at = ? WHERE uid = ? OR lower(email) = ?')
      .bind(nowIso, String(row?.uid || key), targetEmail || key.toLowerCase())
      .run()
      .catch(() => undefined);
  }
  return (res.meta?.changes ?? 0) > 0 || Boolean(targetEmail);
}

export async function deleteAdminD1(params: {
  db: D1DatabaseLike;
  uidOrEmail: string;
}): Promise<{ deleted: boolean; uid: string; email: string }> {
  const key = params.uidOrEmail.trim();
  const keyLower = key.toLowerCase();
  if (!key) return { deleted: false, uid: '', email: '' };

  const adminRow = await params.db
    .prepare('SELECT uid, email, username FROM admins WHERE uid = ? OR lower(email) = ? LIMIT 1')
    .bind(key, keyLower)
    .first();
  const rbacRow = await params.db
    .prepare('SELECT uid, email, username FROM rbac_roles WHERE uid = ? OR lower(email) = ? LIMIT 1')
    .bind(key, keyLower)
    .first();

  const targetUid = String(adminRow?.uid || rbacRow?.uid || (key.includes('@') ? '' : key)).trim();
  const targetEmail = String(adminRow?.email || rbacRow?.email || (key.includes('@') ? keyLower : '')).trim().toLowerCase();
  const targetUsername = String(adminRow?.username || rbacRow?.username || '').trim().toLowerCase();

  if (targetEmail === 'homerecipefoods.l@gmail.com' || targetUsername === 'mahmud') {
    return { deleted: false, uid: targetUid, email: targetEmail };
  }
  if (!adminRow && !rbacRow) {
    return { deleted: false, uid: targetUid, email: targetEmail };
  }

  const stmts: D1PreparedStatementLike[] = [];
  if (targetUid) {
    stmts.push(params.db.prepare('DELETE FROM admins WHERE uid = ?').bind(targetUid));
    stmts.push(params.db.prepare('DELETE FROM admin_sessions WHERE uid = ?').bind(targetUid));
  }
  if (targetEmail) {
    stmts.push(params.db.prepare('DELETE FROM admins WHERE lower(email) = ?').bind(targetEmail));
    stmts.push(params.db.prepare('DELETE FROM rbac_roles WHERE lower(email) = ?').bind(targetEmail));
    stmts.push(params.db.prepare('DELETE FROM admin_usernames WHERE lower(email) = ?').bind(targetEmail));
    stmts.push(params.db.prepare('DELETE FROM admin_sessions WHERE lower(email) = ?').bind(targetEmail));
  }
  if (targetUsername) {
    stmts.push(params.db.prepare('DELETE FROM admin_usernames WHERE lower(username) = ?').bind(targetUsername));
  }

  await params.db.batch(stmts);
  return { deleted: true, uid: targetUid, email: targetEmail };
}

export async function queryAiKnowledgeD1(db: D1DatabaseLike): Promise<Record<string, unknown>[]> {
  const res = await db
    .prepare(
      'SELECT id, title, category, question_bn, question_en, answer_bn, answer_en, active, visible, display_order, extra_json, created_at, updated_at FROM ai_knowledge WHERE active = 1 AND visible = 1 ORDER BY display_order ASC'
    )
    .all();
  return (res.results || []).map((row) => ({
    ...safeJsonParse<Record<string, unknown>>(row.extra_json, {}),
    id: String(row.id),
    title: String(row.title || ''),
    category: String(row.category || 'General'),
    question_bn: String(row.question_bn || ''),
    question_en: String(row.question_en || ''),
    answer_bn: String(row.answer_bn || ''),
    answer_en: String(row.answer_en || ''),
    active: asBool(row.active, true),
    visible: asBool(row.visible, true),
    order: Number(row.display_order ?? 0),
  }));
}

export async function getSiteSettingsD1(db: D1DatabaseLike): Promise<Record<string, unknown> | null> {
  const row = await db
    .prepare(
      'SELECT id, brand_name, tagline, support_online, support_phone, brand_email, messenger_url, facebook_url, instagram_url, youtube_url, whatsapp_url, hero_slides_json, settings_json, updated_at FROM site_settings WHERE id = ? LIMIT 1'
    )
    .bind('main')
    .first();
  if (!row) return null;
  const settingsJson = safeJsonParse<Record<string, unknown>>(row.settings_json, {});
  return {
    ...settingsJson,
    id: String(row.id),
    brandName: String(row.brand_name || settingsJson.brandName || 'Home Recipe Foods'),
    tagline: String(row.tagline || settingsJson.tagline || ''),
    supportOnline: asBool(row.support_online, true),
    supportPhone: String(row.support_phone || settingsJson.supportPhone || ''),
    brandEmail: String(row.brand_email || settingsJson.brandEmail || ''),
    messengerUrl: String(row.messenger_url || settingsJson.messengerUrl || ''),
    facebookUrl: String(row.facebook_url || settingsJson.facebookUrl || ''),
    instagramUrl: String(row.instagram_url || settingsJson.instagramUrl || ''),
    youtubeUrl: String(row.youtube_url || settingsJson.youtubeUrl || ''),
    whatsappUrl: String(row.whatsapp_url || settingsJson.whatsappUrl || ''),
    heroSlides: safeJsonParse<unknown[]>(row.hero_slides_json, []),
    updatedAt: String(row.updated_at || ''),
  };
}

export async function upsertSiteSettingsD1(
  db: D1DatabaseLike,
  data: Record<string, unknown>,
  id = 'main'
): Promise<void> {
  const existing = (await getSiteSettingsD1(db)) || {};
  const merged: Record<string, unknown> = { ...existing, ...data, id };
  const nowIso = new Date().toISOString();
  await db
    .prepare(
      `INSERT INTO site_settings (id, brand_name, tagline, support_online, support_phone, brand_email, messenger_url, facebook_url, instagram_url, youtube_url, whatsapp_url, hero_slides_json, settings_json, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(id) DO UPDATE SET
         brand_name=excluded.brand_name, tagline=excluded.tagline, support_online=excluded.support_online,
         support_phone=excluded.support_phone, brand_email=excluded.brand_email, messenger_url=excluded.messenger_url,
         facebook_url=excluded.facebook_url, instagram_url=excluded.instagram_url, youtube_url=excluded.youtube_url,
         whatsapp_url=excluded.whatsapp_url, hero_slides_json=excluded.hero_slides_json,
         settings_json=excluded.settings_json, updated_at=excluded.updated_at`
    )
    .bind(
      id,
      String(merged.brandName || 'Home Recipe Foods'),
      String(merged.tagline || ''),
      asBool(merged.supportOnline, true) ? 1 : 0,
      String(merged.supportPhone || ''),
      String(merged.brandEmail || ''),
      String(merged.messengerUrl || ''),
      String(merged.facebookUrl || ''),
      String(merged.instagramUrl || ''),
      String(merged.youtubeUrl || ''),
      String(merged.whatsappUrl || ''),
      JSON.stringify(Array.isArray(merged.heroSlides) ? merged.heroSlides : []),
      JSON.stringify(merged),
      nowIso
    )
    .run();
}

export async function queryHeroBannersD1(
  db: D1DatabaseLike,
  includeHidden = false
): Promise<Record<string, unknown>[]> {
  const whereClause = includeHidden ? '' : 'WHERE active = 1 AND visible = 1';
  const res = await db
    .prepare(
      `SELECT id, title, subtitle, title_bn, subtitle_bn, cta_label, cta_link, image_url, image_key, mobile_image_url, active, visible, overlay_opacity, display_order, start_date, end_date, status, extra_json, created_at, updated_at FROM hero_banners ${whereClause} ORDER BY display_order ASC`
    )
    .all();
  return (res.results || []).map((row) => ({
    ...safeJsonParse<Record<string, unknown>>(row.extra_json, {}),
    id: String(row.id),
    title: String(row.title || ''),
    subtitle: String(row.subtitle || ''),
    title_bn: String(row.title_bn || ''),
    subtitle_bn: String(row.subtitle_bn || ''),
    ctaLabel: String(row.cta_label || ''),
    ctaLink: String(row.cta_link || ''),
    image: String(row.image_url || ''),
    imageUrl: String(row.image_url || ''),
    imageKey: String(row.image_key || ''),
    mobileImage: String(row.mobile_image_url || ''),
    active: asBool(row.active, true),
    visible: asBool(row.visible, true),
    overlayOpacity: Number(row.overlay_opacity ?? 0.45),
    order: Number(row.display_order ?? 0),
    startDate: String(row.start_date || ''),
    endDate: String(row.end_date || ''),
    status: String(row.status || 'published'),
    createdAt: String(row.created_at || ''),
    updatedAt: String(row.updated_at || ''),
  }));
}

export function normalizeBdMobileD1(raw: string): string {
  return String(raw || '').replace(/[\s\-()]/g, '').replace(/^\+?88/, '');
}

export function normalizeNidD1(raw: string): string {
  return String(raw || '').replace(/[\s-]/g, '').trim();
}

export async function computeSha256HexD1(input: string): Promise<string> {
  if (typeof globalThis.crypto !== 'undefined' && globalThis.crypto.subtle) {
    const encoded = new TextEncoder().encode(input);
    const hashBuffer = await globalThis.crypto.subtle.digest('SHA-256', encoded);
    return toHex(new Uint8Array(hashBuffer));
  }
  let h = 2166136261;
  for (let i = 0; i < input.length; i += 1) {
    h ^= input.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return `${(h >>> 0).toString(16).padStart(8, '0')}${input.length.toString(16).padStart(8, '0')}`;
}

export async function computeMobileVerificationHashD1(rawMobile: string): Promise<string> {
  return computeSha256HexD1(`hrf-status::${normalizeBdMobileD1(rawMobile)}`);
}

export async function computeJobApplicationLockD1(
  jobId: string,
  rawValue: string,
  keyType: 'mobile' | 'nid' = 'mobile'
): Promise<{ lockId: string; keyHash: string }> {
  const normalized =
    keyType === 'nid' ? normalizeNidD1(rawValue) : normalizeBdMobileD1(rawValue);
  const keyHash = await computeSha256HexD1(`${jobId}::${keyType}::${normalized}`);
  const safeJobPrefix = jobId.replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 48);
  const prefix = keyType === 'nid' ? 'n' : 'm';
  return {
    lockId: `${safeJobPrefix}__${prefix}_${keyHash.slice(0, 32)}`,
    keyHash,
  };
}

function getBangladeshTodayIsoD1(): string {
  return new Date(Date.now() + 6 * 3600 * 1000).toISOString().slice(0, 10);
}

function formatDateEnD1(isoDate: string): string {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(isoDate)) return isoDate;
  const [y, m, d] = isoDate.split('-').map(Number);
  const months = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  return `${String(d).padStart(2, '0')} ${months[(m || 1) - 1] || 'Jan'} ${y}`;
}

function mapJobRowD1(row: Record<string, unknown>): Record<string, unknown> {
  return {
    id: String(row.id),
    slug: String(row.slug || row.id),
    title: String(row.title || ''),
    titleEn: String(row.title_en || ''),
    department: String(row.department || ''),
    category: String(row.category || ''),
    vacancies: Number(row.vacancies ?? 1),
    salary: String(row.salary || ''),
    salaryType: String(row.salary_type || ''),
    workplace: String(row.workplace || ''),
    employmentType: String(row.employment_type || ''),
    workingHours: String(row.working_hours || ''),
    description: String(row.description || ''),
    responsibilities: safeJsonParse<string[]>(row.responsibilities_json, []),
    requirements: safeJsonParse<string[]>(row.requirements_json, []),
    educationRequirement: String(row.education_requirement || ''),
    experienceRequirement: String(row.experience_requirement || ''),
    benefits: safeJsonParse<string[]>(row.benefits_json, []),
    startDate: String(row.start_date || ''),
    deadline: String(row.deadline || ''),
    status: String(row.status || 'Draft'),
    contactInfo: String(row.contact_info || ''),
    instructions: String(row.instructions || ''),
    deleted: asBool(row.deleted, false),
    createdBy: String(row.created_by || ''),
    createdAt: String(row.created_at || ''),
    updatedAt: String(row.updated_at || ''),
  };
}

function normalizeJobSlugD1(rawSlug: unknown, fallbackTitle: string, id: string): string {
  const candidate = String(rawSlug || '')
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9-]+/g, '-')
    .replace(/-+/g, '-')
    .replace(/^-|-$/g, '');
  if (candidate.length >= 2) return candidate.slice(0, 96);
  const fromTitle = fallbackTitle
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9-]+/g, '-')
    .replace(/-+/g, '-')
    .replace(/^-|-$/g, '');
  if (fromTitle.length >= 2) {
    return `${fromTitle.slice(0, 72)}-${id.toLowerCase().replace(/[^a-z0-9]/g, '').slice(-4) || 'job'}`;
  }
  return id.toLowerCase().replace(/[^a-z0-9-]+/g, '-').slice(0, 96) || `job-${Date.now().toString(36)}`;
}

export async function queryJobsD1(
  db: D1DatabaseLike,
  includeHidden = false
): Promise<Record<string, unknown>[]> {
  const whereClause = includeHidden ? 'WHERE deleted = 0' : "WHERE deleted = 0 AND status = 'Published'";
  const res = await db
    .prepare(
      `SELECT id, slug, title, title_en, department, category, vacancies, salary, salary_type, workplace, employment_type, working_hours, description, responsibilities_json, requirements_json, education_requirement, experience_requirement, benefits_json, start_date, deadline, status, contact_info, instructions, deleted, created_by, created_at, updated_at FROM job_postings ${whereClause} ORDER BY updated_at DESC, created_at DESC`
    )
    .all();
  return (res.results || []).map((row) => mapJobRowD1(row));
}

export async function getJobBySlugOrIdD1(
  db: D1DatabaseLike,
  slugOrId: string,
  includeHidden = false
): Promise<Record<string, unknown> | null> {
  const clean = String(slugOrId || '').trim();
  if (!clean) return null;
  const visibilityClause = includeHidden ? 'deleted = 0' : "deleted = 0 AND status = 'Published'";
  const row = await db
    .prepare(
      `SELECT id, slug, title, title_en, department, category, vacancies, salary, salary_type, workplace, employment_type, working_hours, description, responsibilities_json, requirements_json, education_requirement, experience_requirement, benefits_json, start_date, deadline, status, contact_info, instructions, deleted, created_by, created_at, updated_at FROM job_postings WHERE (slug = ? OR id = ?) AND ${visibilityClause} LIMIT 1`
    )
    .bind(clean.toLowerCase(), clean)
    .first();
  return row ? mapJobRowD1(row) : null;
}

export async function queryInactiveJobIdsD1(db: D1DatabaseLike): Promise<string[]> {
  const res = await db
    .prepare("SELECT id FROM job_postings WHERE deleted = 1 OR status != 'Published'")
    .all();
  return (res.results || []).map((r) => String(r.id)).filter(Boolean);
}

export async function isJobInactiveInD1(db: D1DatabaseLike, slugOrId: string): Promise<boolean> {
  const clean = String(slugOrId || '').trim();
  if (!clean) return false;
  const row = await db
    .prepare(
      "SELECT id FROM job_postings WHERE (slug = ? OR id = ?) AND (deleted = 1 OR status != 'Published') LIMIT 1"
    )
    .bind(clean.toLowerCase(), clean)
    .first();
  return Boolean(row);
}

export async function upsertJobD1(
  db: D1DatabaseLike,
  id: string,
  data: Record<string, unknown>,
  actorEmail = '',
  fallbackJob?: Record<string, unknown>
): Promise<Record<string, unknown>> {
  if (!isValidD1RecordId(id)) throw new Error('Invalid job ID');
  const existingRow = await db
    .prepare(
      'SELECT id, slug, title, title_en, department, category, vacancies, salary, salary_type, workplace, employment_type, working_hours, description, responsibilities_json, requirements_json, education_requirement, experience_requirement, benefits_json, start_date, deadline, status, contact_info, instructions, deleted, created_by, created_at, updated_at FROM job_postings WHERE id = ? LIMIT 1'
    )
    .bind(id)
    .first();

  const existing = existingRow ? mapJobRowD1(existingRow) : fallbackJob ? { ...fallbackJob } : {};
  const merged: Record<string, unknown> = {
    ...existing,
    ...data,
    id,
  };

  const nowIso = new Date().toISOString();
  const title = String(merged.title || id).trim().slice(0, 160) || id;
  let slug = normalizeJobSlugD1(merged.slug, String(merged.titleEn || title), id);

  const slugOwner = await db
    .prepare('SELECT id FROM job_postings WHERE slug = ? AND id != ? LIMIT 1')
    .bind(slug, id)
    .first();
  if (slugOwner) {
    slug = `${slug.slice(0, 80)}-${id.toLowerCase().replace(/[^a-z0-9]/g, '').slice(-5) || Date.now().toString(36).slice(-4)}`;
  }

  const createdAt =
    typeof merged.createdAt === 'string' && merged.createdAt.trim() ? merged.createdAt.trim() : nowIso;

  await db
    .prepare(
      `INSERT INTO job_postings (id, slug, title, title_en, department, category, vacancies, salary, salary_type, workplace, employment_type, working_hours, description, responsibilities_json, requirements_json, education_requirement, experience_requirement, benefits_json, start_date, deadline, status, contact_info, instructions, deleted, created_by, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(id) DO UPDATE SET
         slug=excluded.slug, title=excluded.title, title_en=excluded.title_en, department=excluded.department,
         category=excluded.category, vacancies=excluded.vacancies, salary=excluded.salary,
         salary_type=excluded.salary_type, workplace=excluded.workplace, employment_type=excluded.employment_type,
         working_hours=excluded.working_hours, description=excluded.description,
         responsibilities_json=excluded.responsibilities_json, requirements_json=excluded.requirements_json,
         education_requirement=excluded.education_requirement, experience_requirement=excluded.experience_requirement,
         benefits_json=excluded.benefits_json, start_date=excluded.start_date, deadline=excluded.deadline,
         status=excluded.status, contact_info=excluded.contact_info, instructions=excluded.instructions,
         deleted=excluded.deleted, updated_at=excluded.updated_at`
    )
    .bind(
      id,
      slug,
      title,
      String(merged.titleEn || '').trim().slice(0, 160),
      String(merged.department || '').trim().slice(0, 100),
      String(merged.category || 'Operations').trim().slice(0, 100) || 'Operations',
      Math.max(1, Math.min(1000, Math.trunc(Number(merged.vacancies ?? 1) || 1))),
      String(merged.salary || 'আলোচনা সাপেক্ষে').trim().slice(0, 120) || 'আলোচনা সাপেক্ষে',
      String(merged.salaryType || 'Negotiable').trim().slice(0, 60),
      String(merged.workplace || 'Chattogram').trim().slice(0, 160) || 'Chattogram',
      String(merged.employmentType || 'Full-time').trim().slice(0, 80) || 'Full-time',
      String(merged.workingHours || '').trim().slice(0, 120),
      String(merged.description || '').trim().slice(0, 4000),
      JSON.stringify(Array.isArray(merged.responsibilities) ? merged.responsibilities : []),
      JSON.stringify(Array.isArray(merged.requirements) ? merged.requirements : []),
      String(merged.educationRequirement || '').trim().slice(0, 300),
      String(merged.experienceRequirement || '').trim().slice(0, 300),
      JSON.stringify(Array.isArray(merged.benefits) ? merged.benefits : []),
      String(merged.startDate || '').trim().slice(0, 32),
      String(merged.deadline || '').trim().slice(0, 32),
      String(merged.status || 'Draft').trim().slice(0, 32) || 'Draft',
      String(merged.contactInfo || '').trim().slice(0, 300),
      String(merged.instructions || '').trim().slice(0, 1000),
      asBool(merged.deleted, false) ? 1 : 0,
      String(merged.createdBy || actorEmail || '').trim().slice(0, 254),
      createdAt,
      nowIso
    )
    .run();

  const saved = await db
    .prepare(
      'SELECT id, slug, title, title_en, department, category, vacancies, salary, salary_type, workplace, employment_type, working_hours, description, responsibilities_json, requirements_json, education_requirement, experience_requirement, benefits_json, start_date, deadline, status, contact_info, instructions, deleted, created_by, created_at, updated_at FROM job_postings WHERE id = ? LIMIT 1'
    )
    .bind(id)
    .first();
  return saved ? mapJobRowD1(saved) : { ...merged, slug, updatedAt: nowIso };
}

export async function deleteJobD1(
  db: D1DatabaseLike,
  id: string,
  hardDelete = false,
  fallbackJob?: Record<string, unknown>
): Promise<{ ok: boolean; mode: 'deleted' | 'archived' }> {
  if (!isValidD1RecordId(id)) return { ok: false, mode: hardDelete ? 'deleted' : 'archived' };
  if (hardDelete) {
    await db.prepare('DELETE FROM job_postings WHERE id = ?').bind(id).run();
    return { ok: true, mode: 'deleted' };
  }
  const existing = await db.prepare('SELECT id FROM job_postings WHERE id = ? LIMIT 1').bind(id).first();
  if (!existing && fallbackJob) {
    await upsertJobD1(db, id, { ...fallbackJob, deleted: true, status: 'Closed' }, '', fallbackJob);
    return { ok: true, mode: 'archived' };
  }
  await db
    .prepare("UPDATE job_postings SET deleted = 1, status = 'Closed', updated_at = ? WHERE id = ?")
    .bind(new Date().toISOString(), id)
    .run();
  return { ok: true, mode: 'archived' };
}

function mapApplicationRowD1(row: Record<string, unknown>): Record<string, unknown> {
  return {
    ...safeJsonParse<Record<string, unknown>>(row.payload_json, {}),
    id: String(row.id),
    applicationCode: String(row.application_code || row.id),
    jobId: String(row.job_id || ''),
    jobSlug: String(row.job_slug || ''),
    jobTitle: String(row.job_title || ''),
    jobCategory: String(row.job_category || ''),
    fullName: String(row.full_name || ''),
    mobile: String(row.mobile || ''),
    email: String(row.email || ''),
    status: String(row.status || 'Submitted'),
    shortlisted: asBool(row.shortlisted, false),
    photoUrl: String(row.photo_url || ''),
    photoStoragePath: String(row.photo_storage_path || ''),
    adminNotes: String(row.admin_notes || ''),
    notes: String(row.admin_notes || ''),
    reviewedBy: String(row.reviewed_by || ''),
    reviewedAt: String(row.reviewed_at || ''),
    archived: asBool(row.archived, false),
    deleted: asBool(row.deleted, false),
    submittedDateText: String(row.submitted_date_text || ''),
    createdAt: String(row.created_at || ''),
    updatedAt: String(row.updated_at || ''),
  };
}

export async function queryApplicationsD1(db: D1DatabaseLike): Promise<Record<string, unknown>[]> {
  const res = await db
    .prepare(
      'SELECT id, application_code, job_id, job_slug, job_title, job_category, full_name, mobile, email, status, shortlisted, photo_url, photo_storage_path, admin_notes, reviewed_by, reviewed_at, archived, deleted, submitted_date_text, payload_json, created_at, updated_at FROM job_applications WHERE deleted = 0 ORDER BY created_at DESC LIMIT 500'
    )
    .all();
  return (res.results || []).map((row) => mapApplicationRowD1(row));
}

export async function reserveNextApplicationCodeD1(db: D1DatabaseLike): Promise<string> {
  const year = new Date().getFullYear();
  const yearId = String(year);
  const nowIso = new Date().toISOString();
  const counterRow = await db
    .prepare('SELECT last_seq FROM job_application_counters WHERE id = ? LIMIT 1')
    .bind(yearId)
    .first();

  let currentSeq = Number(counterRow?.last_seq ?? 0) || 0;
  const prefix = `SN-JOB-${year}-`;
  const existingApps = await db
    .prepare('SELECT application_code FROM job_applications WHERE application_code LIKE ?')
    .bind(`${prefix}%`)
    .all();
  for (const row of existingApps.results || []) {
    const code = String(row.application_code || '');
    const suffix = code.slice(prefix.length);
    if (/^\d+$/.test(suffix)) {
      const n = Number(suffix);
      if (n > currentSeq) currentSeq = n;
    }
  }

  const nextSeq = currentSeq + 1;
  await db
    .prepare(
      `INSERT INTO job_application_counters (id, last_seq, updated_at)
       VALUES (?, ?, ?)
       ON CONFLICT(id) DO UPDATE SET last_seq = excluded.last_seq, updated_at = excluded.updated_at`
    )
    .bind(yearId, nextSeq, nowIso)
    .run();

  return `SN-JOB-${year}-${String(nextSeq).padStart(5, '0')}`;
}

export class RecruitmentD1Error extends Error {
  code: string;
  status: number;
  constructor(code: string, message: string, status = 400) {
    super(message);
    this.code = code;
    this.status = status;
  }
}

export async function submitApplicationD1(
  db: D1DatabaseLike,
  input: Record<string, unknown>
): Promise<{ id: string; applicationCode: string; item: Record<string, unknown> }> {
  const jobId = String(input.jobId || '').trim();
  if (!isValidD1RecordId(jobId)) {
    throw new RecruitmentD1Error('INVALID_JOB_ID', 'Invalid job circular ID.', 400);
  }

  let job = await getJobBySlugOrIdD1(db, jobId, true);
  if (!job && input.jobSnapshot && typeof input.jobSnapshot === 'object') {
    const snap = input.jobSnapshot as Record<string, unknown>;
    if (String(snap.status || '') === 'Published' && !asBool(snap.deleted, false)) {
      job = await upsertJobD1(db, jobId, snap, 'public_portal');
    }
  }

  if (!job || asBool(job.deleted, false) || String(job.status || '') !== 'Published') {
    throw new RecruitmentD1Error(
      'JOB_NOT_OPEN',
      'Applications are not currently open for this position.',
      400
    );
  }

  const todayIso = getBangladeshTodayIsoD1();
  const startDate = String(job.startDate || '').trim();
  const deadline = String(job.deadline || '').trim();
  if (startDate && todayIso < startDate) {
    throw new RecruitmentD1Error('JOB_NOT_STARTED', 'Applications for this position have not opened yet.', 400);
  }
  if (deadline && todayIso > deadline) {
    throw new RecruitmentD1Error('JOB_EXPIRED', 'The application deadline for this position has passed.', 400);
  }

  const fullName = String(input.fullName || '').trim().slice(0, 120);
  const cleanMobile = normalizeBdMobileD1(String(input.mobile || ''));
  const cleanNid = normalizeNidD1(String(input.nidNumber || ''));
  const presentAddress = String(input.presentAddress || '').trim().slice(0, 400);
  const educationLevel = String(input.educationLevel || '').trim().slice(0, 120);

  if (fullName.length < 2) {
    throw new RecruitmentD1Error('VALIDATION_ERROR', 'Please enter your full name.', 400);
  }
  if (!/^01[3-9]\d{8}$/.test(cleanMobile)) {
    throw new RecruitmentD1Error(
      'VALIDATION_ERROR',
      'Please enter a valid 11-digit Bangladeshi mobile number.',
      400
    );
  }
  if (cleanNid.length < 8) {
    throw new RecruitmentD1Error(
      'VALIDATION_ERROR',
      'Please enter a valid National ID (NID) or Birth Registration number.',
      400
    );
  }
  if (presentAddress.length < 3 || !educationLevel) {
    throw new RecruitmentD1Error(
      'VALIDATION_ERROR',
      'Please complete all required personal, address, and education fields.',
      400
    );
  }

  const mobileLock = await computeJobApplicationLockD1(jobId, cleanMobile, 'mobile');
  const existingMobLock = await db
    .prepare('SELECT id FROM job_application_locks WHERE id = ? OR (job_id = ? AND key_hash = ?) LIMIT 1')
    .bind(mobileLock.lockId, jobId, mobileLock.keyHash)
    .first();
  if (existingMobLock) {
    throw new RecruitmentD1Error(
      'DUPLICATE_MOBILE',
      'An application with this mobile number has already been submitted for this role.',
      409
    );
  }

  const existingMobApp = await db
    .prepare('SELECT id FROM job_applications WHERE job_id = ? AND mobile = ? AND deleted = 0 LIMIT 1')
    .bind(jobId, cleanMobile)
    .first();
  if (existingMobApp) {
    throw new RecruitmentD1Error(
      'DUPLICATE_MOBILE',
      'An application with this mobile number has already been submitted for this role.',
      409
    );
  }

  const nidLock = await computeJobApplicationLockD1(jobId, cleanNid, 'nid');
  const existingNidLock = await db
    .prepare('SELECT id FROM job_application_locks WHERE id = ? OR (job_id = ? AND key_hash = ?) LIMIT 1')
    .bind(nidLock.lockId, jobId, nidLock.keyHash)
    .first();
  if (existingNidLock) {
    throw new RecruitmentD1Error(
      'DUPLICATE_NID',
      'An application with this NID / Birth Registration number has already been submitted for this role.',
      409
    );
  }

  const requestedCode = String(input.applicationCode || '').trim().toUpperCase();
  const useRequestedCode =
    /^[A-Z0-9-]{6,32}$/.test(requestedCode) &&
    !(await db
      .prepare('SELECT id FROM job_applications WHERE id = ? OR application_code = ? LIMIT 1')
      .bind(requestedCode, requestedCode)
      .first());
  const applicationCode = useRequestedCode ? requestedCode : await reserveNextApplicationCodeD1(db);

  const nowIso = new Date().toISOString();
  const submittedDateText =
    String(input.submittedDateText || '').trim().slice(0, 40) || formatDateEnD1(todayIso);
  const mobileHash = await computeMobileVerificationHashD1(cleanMobile);
  const jobSlug = normalizeJobSlugD1(input.jobSlug || job.slug, String(job.title || 'career'), jobId);
  const jobTitle = String(input.jobTitle || job.title || 'Position').trim().slice(0, 160);
  const jobCategory = String(input.jobCategory || job.category || 'Operations').trim().slice(0, 100);

  const fullPayload: Record<string, unknown> = {
    ...input,
    id: applicationCode,
    applicationCode,
    jobId,
    jobSlug,
    jobTitle,
    jobCategory,
    fullName,
    nidNumber: cleanNid.slice(0, 40),
    mobile: cleanMobile.slice(0, 32),
    email: String(input.email || '').trim().toLowerCase().slice(0, 254),
    presentAddress,
    educationLevel,
    appliedPosition: String(input.appliedPosition || jobTitle).trim().slice(0, 160),
    status: 'Submitted',
    shortlisted: false,
    adminNotes: '',
    notes: '',
    reviewedBy: '',
    reviewedAt: '',
    statusHistory:
      Array.isArray(input.statusHistory) && input.statusHistory.length > 0
        ? input.statusHistory
        : [
            {
              status: 'Submitted',
              note: 'Submitted via online careers portal.',
              changedAt: nowIso,
            },
          ],
    archived: false,
    deleted: false,
    submittedDateText,
    createdAt: nowIso,
    updatedAt: nowIso,
  };
  delete fullPayload.jobSnapshot;

  await db.batch([
    db
      .prepare(
        `INSERT INTO job_applications (id, application_code, job_id, job_slug, job_title, job_category, full_name, mobile, email, status, shortlisted, photo_url, photo_storage_path, admin_notes, reviewed_by, reviewed_at, archived, deleted, submitted_date_text, payload_json, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .bind(
        applicationCode,
        applicationCode,
        jobId,
        jobSlug,
        jobTitle,
        jobCategory,
        fullName,
        cleanMobile,
        String(fullPayload.email || ''),
        'Submitted',
        0,
        String(fullPayload.photoUrl || ''),
        String(fullPayload.photoStoragePath || ''),
        '',
        '',
        '',
        0,
        0,
        submittedDateText,
        JSON.stringify(fullPayload),
        nowIso,
        nowIso
      ),
    db
      .prepare(
        'INSERT OR IGNORE INTO job_application_locks (id, job_id, key_hash, created_at) VALUES (?, ?, ?, ?)'
      )
      .bind(mobileLock.lockId, jobId, mobileLock.keyHash, nowIso),
    db
      .prepare(
        'INSERT OR IGNORE INTO job_application_locks (id, job_id, key_hash, created_at) VALUES (?, ?, ?, ?)'
      )
      .bind(nidLock.lockId, jobId, nidLock.keyHash, nowIso),
    db
      .prepare(
        `INSERT INTO job_application_statuses (id, job_id, job_title, job_category, mobile_hash, status, submitted_date_text, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(id) DO UPDATE SET
           job_id=excluded.job_id, job_title=excluded.job_title, job_category=excluded.job_category,
           mobile_hash=excluded.mobile_hash, status=excluded.status, updated_at=excluded.updated_at`
      )
      .bind(
        applicationCode,
        jobId,
        jobTitle,
        jobCategory,
        mobileHash,
        'Submitted',
        submittedDateText,
        nowIso,
        nowIso
      ),
  ]);

  return {
    id: applicationCode,
    applicationCode,
    item: fullPayload,
  };
}

export async function updateApplicationD1(
  db: D1DatabaseLike,
  id: string,
  patch: {
    status?: string;
    shortlisted?: boolean;
    adminNotes?: string;
    notes?: string;
    reviewedBy?: string;
    reviewedAt?: string;
    statusHistory?: unknown[];
    exam?: Record<string, unknown> | null;
    interview?: Record<string, unknown> | null;
    archived?: boolean;
    deleted?: boolean;
    fallbackApplication?: Record<string, unknown>;
  }
): Promise<Record<string, unknown> | null> {
  if (!isValidD1RecordId(id)) return null;
  let existingRow = await db
    .prepare(
      'SELECT id, application_code, job_id, job_slug, job_title, job_category, full_name, mobile, email, status, shortlisted, photo_url, photo_storage_path, admin_notes, reviewed_by, reviewed_at, archived, deleted, submitted_date_text, payload_json, created_at, updated_at FROM job_applications WHERE id = ? OR application_code = ? LIMIT 1'
    )
    .bind(id, id)
    .first();

  const nowIso = new Date().toISOString();
  let base: Record<string, unknown>;
  if (!existingRow) {
    if (!patch.fallbackApplication) return null;
    base = { ...patch.fallbackApplication, id };
  } else {
    base = mapApplicationRowD1(existingRow);
  }

  const appCode = String(base.applicationCode || id).trim() || id;
  const nextStatus = patch.status || String(base.status || 'Submitted');
  const nextNotes =
    patch.adminNotes !== undefined
      ? patch.adminNotes
      : patch.notes !== undefined
      ? patch.notes
      : String(base.adminNotes || base.notes || '');
  const nextShortlisted =
    patch.shortlisted !== undefined
      ? patch.shortlisted
      : nextStatus === 'Shortlisted' || asBool(base.shortlisted, false);
  const nextArchived =
    patch.archived !== undefined ? patch.archived : asBool(base.archived, false);
  const nextDeleted = patch.deleted !== undefined ? patch.deleted : asBool(base.deleted, false);
  const nextReviewedBy =
    patch.reviewedBy !== undefined ? patch.reviewedBy : String(base.reviewedBy || '');
  const nextReviewedAt =
    patch.reviewedAt !== undefined ? patch.reviewedAt : String(base.reviewedAt || nowIso);
  const nextHistory = Array.isArray(patch.statusHistory)
    ? patch.statusHistory.slice(-25)
    : Array.isArray(base.statusHistory)
    ? base.statusHistory
    : [];
  const nextExam = patch.exam !== undefined ? patch.exam || undefined : base.exam;
  const nextInterview =
    patch.interview !== undefined ? patch.interview || undefined : base.interview;

  const jobId = String(base.jobId || 'general').trim() || 'general';
  const jobSlug = normalizeJobSlugD1(base.jobSlug, String(base.jobTitle || 'career'), jobId);
  const jobTitle = String(base.jobTitle || 'Position').slice(0, 160);
  const jobCategory = String(base.jobCategory || 'Operations').slice(0, 100);
  const fullName = String(base.fullName || 'Applicant').slice(0, 120);
  const mobile = normalizeBdMobileD1(String(base.mobile || ''));
  const email = String(base.email || '').trim().toLowerCase().slice(0, 254);
  const submittedDateText = String(base.submittedDateText || nowIso.slice(0, 10)).slice(0, 40);
  const createdAt =
    typeof base.createdAt === 'string' && base.createdAt.trim() ? base.createdAt.trim() : nowIso;

  const updatedPayload: Record<string, unknown> = {
    ...base,
    id: String(base.id || id),
    applicationCode: appCode,
    jobId,
    jobSlug,
    jobTitle,
    jobCategory,
    fullName,
    mobile: mobile || String(base.mobile || ''),
    email,
    status: nextStatus,
    shortlisted: nextShortlisted,
    adminNotes: nextNotes,
    notes: nextNotes,
    reviewedBy: nextReviewedBy,
    reviewedAt: nextReviewedAt,
    statusHistory: nextHistory,
    archived: nextArchived,
    deleted: nextDeleted,
    submittedDateText,
    createdAt,
    updatedAt: nowIso,
  };
  if (nextExam) {
    updatedPayload.exam = nextExam;
  } else {
    delete updatedPayload.exam;
  }
  if (nextInterview) {
    updatedPayload.interview = nextInterview;
  } else {
    delete updatedPayload.interview;
  }

  const mobileHash = mobile ? await computeMobileVerificationHashD1(mobile) : '';

  await db.batch([
    db
      .prepare(
        `INSERT INTO job_applications (id, application_code, job_id, job_slug, job_title, job_category, full_name, mobile, email, status, shortlisted, photo_url, photo_storage_path, admin_notes, reviewed_by, reviewed_at, archived, deleted, submitted_date_text, payload_json, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(id) DO UPDATE SET
           status=excluded.status, shortlisted=excluded.shortlisted, admin_notes=excluded.admin_notes,
           reviewed_by=excluded.reviewed_by, reviewed_at=excluded.reviewed_at,
           archived=excluded.archived, deleted=excluded.deleted,
           payload_json=excluded.payload_json, updated_at=excluded.updated_at`
      )
      .bind(
        String(updatedPayload.id),
        appCode,
        jobId,
        jobSlug,
        jobTitle,
        jobCategory,
        fullName,
        String(updatedPayload.mobile || ''),
        email,
        nextStatus,
        nextShortlisted ? 1 : 0,
        String(updatedPayload.photoUrl || ''),
        String(updatedPayload.photoStoragePath || ''),
        nextNotes,
        nextReviewedBy,
        nextReviewedAt,
        nextArchived ? 1 : 0,
        nextDeleted ? 1 : 0,
        submittedDateText,
        JSON.stringify(updatedPayload),
        createdAt,
        nowIso
      ),
    db
      .prepare(
        `INSERT INTO job_application_statuses (id, job_id, job_title, job_category, mobile_hash, status, submitted_date_text, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(id) DO UPDATE SET
           job_id=excluded.job_id, job_title=excluded.job_title, job_category=excluded.job_category,
           mobile_hash=CASE WHEN excluded.mobile_hash != '' THEN excluded.mobile_hash ELSE job_application_statuses.mobile_hash END,
           status=excluded.status, updated_at=excluded.updated_at`
      )
      .bind(
        appCode,
        jobId,
        jobTitle,
        jobCategory,
        mobileHash,
        nextStatus,
        submittedDateText,
        createdAt,
        nowIso
      ),
  ]);

  return updatedPayload;
}

export async function deleteApplicationD1(
  db: D1DatabaseLike,
  id: string,
  fallbackApp?: { applicationCode?: string; jobId?: string; mobile?: string; nidNumber?: string }
): Promise<boolean> {
  if (!isValidD1RecordId(id)) return false;
  const row = await db
    .prepare(
      'SELECT id, application_code, job_id, mobile, payload_json FROM job_applications WHERE id = ? OR application_code = ? LIMIT 1'
    )
    .bind(id, id)
    .first();

  const appCode = String(row?.application_code || fallbackApp?.applicationCode || id);
  const jobId = String(row?.job_id || fallbackApp?.jobId || '');
  const payload = row ? safeJsonParse<Record<string, unknown>>(row.payload_json, {}) : {};
  const mobile = String(row?.mobile || fallbackApp?.mobile || '');
  const nid = String(payload.nidNumber || fallbackApp?.nidNumber || '');

  const statements: D1PreparedStatementLike[] = [
    db.prepare('DELETE FROM job_applications WHERE id = ? OR application_code = ?').bind(id, appCode),
    db.prepare('DELETE FROM job_application_statuses WHERE id = ?').bind(appCode),
  ];
  if (jobId && mobile) {
    const mLock = await computeJobApplicationLockD1(jobId, mobile, 'mobile');
    statements.push(db.prepare('DELETE FROM job_application_locks WHERE id = ?').bind(mLock.lockId));
  }
  if (jobId && nid) {
    const nLock = await computeJobApplicationLockD1(jobId, nid, 'nid');
    statements.push(db.prepare('DELETE FROM job_application_locks WHERE id = ?').bind(nLock.lockId));
  }

  await db.batch(statements);
  return true;
}

export async function lookupApplicationStatusD1(
  db: D1DatabaseLike,
  rawCode: string,
  rawMobile: string
): Promise<
  | { ok: true; summary: Record<string, unknown> }
  | { ok: false; code: 'NOT_FOUND' | 'MOBILE_MISMATCH' }
> {
  const cleanCode = String(rawCode || '').trim().toUpperCase();
  if (!cleanCode || cleanCode.length < 6) return { ok: false, code: 'NOT_FOUND' };

  const statusRow = await db
    .prepare(
      'SELECT id, job_id, job_title, job_category, mobile_hash, status, submitted_date_text FROM job_application_statuses WHERE id = ? LIMIT 1'
    )
    .bind(cleanCode)
    .first();

  const appRow = await db
    .prepare(
      'SELECT id, application_code, job_id, job_title, job_category, mobile, status, submitted_date_text, payload_json FROM job_applications WHERE (application_code = ? OR id = ?) AND deleted = 0 LIMIT 1'
    )
    .bind(cleanCode, cleanCode)
    .first();

  if (!statusRow && !appRow) {
    return { ok: false, code: 'NOT_FOUND' };
  }

  const enteredHash = await computeMobileVerificationHashD1(rawMobile);
  let storedHash = String(statusRow?.mobile_hash || '');
  if (!storedHash && appRow?.mobile) {
    storedHash = await computeMobileVerificationHashD1(String(appRow.mobile));
  }

  if (storedHash && storedHash !== enteredHash) {
    return { ok: false, code: 'MOBILE_MISMATCH' };
  }

  const payload = appRow ? safeJsonParse<Record<string, unknown>>(appRow.payload_json, {}) : {};
  const exam = (payload.exam && typeof payload.exam === 'object' ? payload.exam : null) as Record<
    string,
    unknown
  > | null;
  const interview = (payload.interview && typeof payload.interview === 'object'
    ? payload.interview
    : null) as Record<string, unknown> | null;

  const summary: Record<string, unknown> = {
    id: String(statusRow?.id || appRow?.application_code || cleanCode),
    jobId: String(appRow?.job_id || statusRow?.job_id || ''),
    jobTitle: String(appRow?.job_title || statusRow?.job_title || ''),
    jobCategory: String(appRow?.job_category || statusRow?.job_category || ''),
    status: String(appRow?.status || statusRow?.status || 'Submitted'),
    submittedDateText: String(appRow?.submitted_date_text || statusRow?.submitted_date_text || ''),
  };

  if (exam && typeof exam.examDate === 'string' && exam.examDate) {
    if (exam.examTitle) summary.examTitle = String(exam.examTitle);
    summary.examDate = String(exam.examDate);
    if (exam.startTime) summary.examStartTime = String(exam.startTime);
    if (exam.endTime) summary.examEndTime = String(exam.endTime);
    if (exam.duration) summary.examDuration = String(exam.duration);
    if (exam.examTime) summary.examTime = String(exam.examTime);
    if (exam.examLocation) summary.examLocation = String(exam.examLocation);
    if (exam.examType) summary.examType = String(exam.examType);
    if (exam.examInstructions) summary.examInstructions = String(exam.examInstructions);
    if (typeof exam.totalMarks === 'number') summary.examTotalMarks = exam.totalMarks;
    if (typeof exam.passMarks === 'number') summary.examPassMarks = exam.passMarks;
  }

  if (interview && typeof interview.interviewDate === 'string' && interview.interviewDate) {
    summary.interviewDate = String(interview.interviewDate);
    if (interview.interviewTime) summary.interviewTime = String(interview.interviewTime);
    if (interview.interviewLocation) summary.interviewLocation = String(interview.interviewLocation);
    if (interview.interviewType) summary.interviewType = String(interview.interviewType);
    if (interview.interviewStatus) summary.interviewStatus = String(interview.interviewStatus);
    if (interview.interviewNotes) summary.interviewNotes = String(interview.interviewNotes);
  }

  return { ok: true, summary };
}

export async function queryJobExamsD1(db: D1DatabaseLike): Promise<Record<string, unknown>[]> {
  const res = await db
    .prepare(
      'SELECT id, title, job_id, job_title, exam_date, start_time, end_time, duration, location, exam_type, instructions, total_marks, pass_marks, created_by, created_at, updated_at FROM job_exams ORDER BY created_at DESC'
    )
    .all();
  return (res.results || []).map((row) => ({
    id: String(row.id),
    title: String(row.title || ''),
    jobId: String(row.job_id || ''),
    jobTitle: String(row.job_title || ''),
    examDate: String(row.exam_date || ''),
    startTime: String(row.start_time || ''),
    endTime: String(row.end_time || ''),
    duration: String(row.duration || ''),
    location: String(row.location || ''),
    examType: String(row.exam_type || ''),
    instructions: String(row.instructions || ''),
    totalMarks: Number(row.total_marks ?? 100),
    passMarks: Number(row.pass_marks ?? 40),
    createdBy: String(row.created_by || ''),
    createdAt: String(row.created_at || ''),
    updatedAt: String(row.updated_at || ''),
  }));
}

export async function upsertJobExamD1(
  db: D1DatabaseLike,
  id: string,
  data: Record<string, unknown>,
  actorEmail = ''
): Promise<Record<string, unknown>> {
  if (!isValidD1RecordId(id)) throw new Error('Invalid exam ID');
  const nowIso = new Date().toISOString();
  const totalMarks = Math.max(1, Math.min(10000, Math.round(Number(data.totalMarks ?? 100) || 100)));
  const passMarks = Math.max(0, Math.min(totalMarks, Math.round(Number(data.passMarks ?? 50) || 0)));
  const createdAt =
    typeof data.createdAt === 'string' && data.createdAt.trim() ? data.createdAt.trim() : nowIso;

  await db
    .prepare(
      `INSERT INTO job_exams (id, title, job_id, job_title, exam_date, start_time, end_time, duration, location, exam_type, instructions, total_marks, pass_marks, created_by, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(id) DO UPDATE SET
         title=excluded.title, job_id=excluded.job_id, job_title=excluded.job_title,
         exam_date=excluded.exam_date, start_time=excluded.start_time, end_time=excluded.end_time,
         duration=excluded.duration, location=excluded.location, exam_type=excluded.exam_type,
         instructions=excluded.instructions, total_marks=excluded.total_marks,
         pass_marks=excluded.pass_marks, updated_at=excluded.updated_at`
    )
    .bind(
      id,
      String(data.title || id).trim().slice(0, 160),
      String(data.jobId || '').trim().slice(0, 128),
      String(data.jobTitle || '').trim().slice(0, 160),
      String(data.examDate || '').trim().slice(0, 40),
      String(data.startTime || '').trim().slice(0, 40),
      String(data.endTime || '').trim().slice(0, 40),
      String(data.duration || '').trim().slice(0, 60),
      String(data.location || '').trim().slice(0, 200),
      String(data.examType || 'Written + Viva').trim().slice(0, 80),
      String(data.instructions || '').trim().slice(0, 1000),
      totalMarks,
      passMarks,
      String(data.createdBy || actorEmail || '').trim().slice(0, 254),
      createdAt,
      nowIso
    )
    .run();

  return {
    id,
    title: String(data.title || id).trim().slice(0, 160),
    jobId: String(data.jobId || '').trim().slice(0, 128),
    jobTitle: String(data.jobTitle || '').trim().slice(0, 160),
    examDate: String(data.examDate || '').trim().slice(0, 40),
    startTime: String(data.startTime || '').trim().slice(0, 40),
    endTime: String(data.endTime || '').trim().slice(0, 40),
    duration: String(data.duration || '').trim().slice(0, 60),
    location: String(data.location || '').trim().slice(0, 200),
    examType: String(data.examType || 'Written + Viva').trim().slice(0, 80),
    instructions: String(data.instructions || '').trim().slice(0, 1000),
    totalMarks,
    passMarks,
    createdBy: String(data.createdBy || actorEmail || '').trim().slice(0, 254),
    createdAt,
    updatedAt: nowIso,
  };
}

export async function deleteJobExamD1(db: D1DatabaseLike, id: string): Promise<boolean> {
  if (!isValidD1RecordId(id)) return false;
  await db.prepare('DELETE FROM job_exams WHERE id = ?').bind(id).run();
  return true;
}

export async function queryComplaintsD1(db: D1DatabaseLike): Promise<Record<string, unknown>[]> {
  const res = await db
    .prepare(
      'SELECT id, reference_code, customer_name, phone, email, category, showroom_id, showroom_name, message, attachment_image, status, priority, admin_note, created_at, updated_at FROM complaints ORDER BY created_at DESC LIMIT 500'
    )
    .all();
  return (res.results || []).map((row) => ({
    id: String(row.id),
    referenceCode: String(row.reference_code || ''),
    customerName: String(row.customer_name || ''),
    phone: String(row.phone || ''),
    email: String(row.email || ''),
    category: String(row.category || ''),
    showroomId: String(row.showroom_id || ''),
    showroomName: String(row.showroom_name || ''),
    message: String(row.message || ''),
    attachmentImage: String(row.attachment_image || ''),
    status: String(row.status || 'New'),
    priority: String(row.priority || 'Normal'),
    adminNote: String(row.admin_note || ''),
    createdAt: String(row.created_at || ''),
    updatedAt: String(row.updated_at || ''),
  }));
}

export async function createComplaintD1(
  db: D1DatabaseLike,
  data: {
    id: string;
    referenceCode: string;
    customerName: string;
    phone: string;
    email?: string;
    category: string;
    showroomId: string;
    showroomName: string;
    message: string;
    attachmentImage?: string;
    status?: string;
    priority?: string;
    adminNote?: string;
    createdAt?: string;
  }
): Promise<void> {
  if (!isValidD1RecordId(data.id)) throw new Error('Invalid complaint ID');
  const nowIso = new Date().toISOString();
  const createdAt =
    typeof data.createdAt === 'string' && data.createdAt.trim() ? data.createdAt.trim() : nowIso;
  await db
    .prepare(
      `INSERT INTO complaints (id, reference_code, customer_name, phone, email, category, showroom_id, showroom_name, message, attachment_image, status, priority, admin_note, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(id) DO UPDATE SET
         status=excluded.status,
         priority=excluded.priority,
         admin_note=excluded.admin_note,
         updated_at=excluded.updated_at`
    )
    .bind(
      data.id,
      data.referenceCode,
      data.customerName.slice(0, 120),
      data.phone.slice(0, 32),
      (data.email || '').slice(0, 160),
      data.category.slice(0, 120),
      data.showroomId.slice(0, 128),
      data.showroomName.slice(0, 160),
      data.message.slice(0, 4000),
      (data.attachmentImage || '').slice(0, 1000),
      data.status || 'New',
      data.priority || 'Normal',
      data.adminNote || '',
      createdAt,
      nowIso
    )
    .run();
}

export async function updateComplaintD1(
  db: D1DatabaseLike,
  id: string,
  patch: {
    status?: string;
    priority?: string;
    adminNote?: string;
    fallbackComplaint?: {
      referenceCode?: string;
      customerName?: string;
      phone?: string;
      email?: string;
      category?: string;
      showroomId?: string;
      showroomName?: string;
      message?: string;
      attachmentImage?: string;
      createdAt?: string;
    };
  }
): Promise<boolean> {
  if (!isValidD1RecordId(id)) return false;
  const existing = await db
    .prepare('SELECT id, status, priority, admin_note FROM complaints WHERE id = ? LIMIT 1')
    .bind(id)
    .first();
  if (!existing) {
    if (!patch.fallbackComplaint) return false;
    const fb = patch.fallbackComplaint;
    await createComplaintD1(db, {
      id,
      referenceCode: String(fb.referenceCode || id).trim().slice(0, 40) || 'HRF-CMP-000000',
      customerName: String(fb.customerName || 'Guest Customer').trim() || 'Guest Customer',
      phone: String(fb.phone || '000000').trim() || '000000',
      email: String(fb.email || '').trim(),
      category: String(fb.category || 'General').trim() || 'General',
      showroomId: String(fb.showroomId || 'general').trim() || 'general',
      showroomName: String(fb.showroomName || 'General').trim() || 'General',
      message: String(fb.message || 'Customer complaint record').trim() || 'Customer complaint record',
      attachmentImage: String(fb.attachmentImage || ''),
      status: patch.status || 'New',
      priority: patch.priority || 'Normal',
      adminNote: patch.adminNote !== undefined ? patch.adminNote : '',
      createdAt: fb.createdAt,
    });
    return true;
  }
  const nowIso = new Date().toISOString();
  await db
    .prepare(
      'UPDATE complaints SET status = ?, priority = ?, admin_note = ?, updated_at = ? WHERE id = ?'
    )
    .bind(
      patch.status || String(existing.status || 'New'),
      patch.priority || String(existing.priority || 'Normal'),
      patch.adminNote !== undefined ? patch.adminNote : String(existing.admin_note || ''),
      nowIso,
      id
    )
    .run();
  return true;
}

export async function deleteComplaintD1(db: D1DatabaseLike, id: string): Promise<boolean> {
  if (!isValidD1RecordId(id)) return false;
  const res = await db.prepare('DELETE FROM complaints WHERE id = ?').bind(id).run();
  return (res.meta?.changes ?? 0) > 0;
}

export async function recordActivityLogD1(
  db: D1DatabaseLike,
  entry: {
    adminUid: string;
    adminEmail: string;
    action: string;
    module: string;
    recordId: string;
    details?: Record<string, unknown>;
  }
): Promise<void> {
  const rand = globalThis.crypto.getRandomValues(new Uint8Array(6));
  const id = `log_${Date.now()}_${toHex(rand)}`;
  const nowIso = new Date().toISOString();
  await db
    .prepare(
      'INSERT INTO activity_logs (id, admin_uid, admin_email, action, module, record_id, details_json, timestamp) VALUES (?, ?, ?, ?, ?, ?, ?, ?)'
    )
    .bind(
      id,
      entry.adminUid,
      entry.adminEmail,
      entry.action,
      entry.module,
      entry.recordId,
      JSON.stringify(entry.details || {}),
      nowIso
    )
    .run()
    .catch(() => undefined);
}

export async function upsertOccasionD1(
  db: D1DatabaseLike,
  id: string,
  data: Record<string, unknown>
): Promise<void> {
  if (!isValidD1RecordId(id)) throw new Error('Invalid occasion ID');
  const nowIso = new Date().toISOString();
  const slug = String(data.slug || id).trim().toLowerCase() || id.toLowerCase();
  await db
    .prepare(
      `INSERT INTO occasions (id, name, name_en, slug, icon, description, description_en, display_order, visible, deleted, archived_at, seo_title, seo_description, extra_json, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(id) DO UPDATE SET
         name=excluded.name, name_en=excluded.name_en, slug=excluded.slug, icon=excluded.icon,
         description=excluded.description, description_en=excluded.description_en,
         display_order=excluded.display_order, visible=excluded.visible, deleted=excluded.deleted,
         archived_at=excluded.archived_at, seo_title=excluded.seo_title,
         seo_description=excluded.seo_description, extra_json=excluded.extra_json,
         updated_at=excluded.updated_at`
    )
    .bind(
      id,
      String(data.name || data.name_bn || id),
      String(data.nameEn || data.name_en || data.name || id),
      slug,
      String(data.icon || ''),
      String(data.description || data.description_bn || ''),
      String(data.descriptionEn || data.description_en || ''),
      Math.trunc(Number(data.order ?? data.display_order ?? 0) || 0),
      asBool(data.visible, true) ? 1 : 0,
      asBool(data.deleted, false) ? 1 : 0,
      String(data.archivedAt || ''),
      String(data.seoTitle || ''),
      String(data.seoDescription || ''),
      JSON.stringify({ ...data, id }),
      String(data.createdAt || nowIso),
      nowIso
    )
    .run();
}

export async function deleteOccasionD1(db: D1DatabaseLike, id: string): Promise<boolean> {
  if (!isValidD1RecordId(id)) return false;
  const res = await db.prepare('DELETE FROM occasions WHERE id = ?').bind(id).run();
  return (res.meta?.changes ?? 0) > 0;
}

export async function upsertHeroBannerD1(
  db: D1DatabaseLike,
  id: string,
  data: Record<string, unknown>
): Promise<void> {
  if (!isValidD1RecordId(id)) throw new Error('Invalid hero banner ID');
  const nowIso = new Date().toISOString();
  await db
    .prepare(
      `INSERT INTO hero_banners (id, title, subtitle, title_bn, subtitle_bn, cta_label, cta_link, image_url, image_key, mobile_image_url, active, visible, overlay_opacity, display_order, start_date, end_date, status, extra_json, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(id) DO UPDATE SET
         title=excluded.title, subtitle=excluded.subtitle, title_bn=excluded.title_bn,
         subtitle_bn=excluded.subtitle_bn, cta_label=excluded.cta_label, cta_link=excluded.cta_link,
         image_url=excluded.image_url, image_key=excluded.image_key,
         mobile_image_url=excluded.mobile_image_url, active=excluded.active, visible=excluded.visible,
         overlay_opacity=excluded.overlay_opacity, display_order=excluded.display_order,
         start_date=excluded.start_date, end_date=excluded.end_date, status=excluded.status,
         extra_json=excluded.extra_json, updated_at=excluded.updated_at`
    )
    .bind(
      id,
      String(data.title || data.title_en || ''),
      String(data.subtitle || data.subtitle_en || ''),
      String(data.title_bn || data.titleBn || ''),
      String(data.subtitle_bn || data.subtitleBn || ''),
      String(data.ctaLabel || data.ctaText || ''),
      String(data.ctaLink || ''),
      String(data.image || data.imageUrl || ''),
      String(data.imageKey || ''),
      String(data.mobileImage || ''),
      asBool(data.active, true) ? 1 : 0,
      asBool(data.visible, true) ? 1 : 0,
      Number(data.overlayOpacity ?? 0.45) || 0.45,
      Math.trunc(Number(data.order ?? data.display_order ?? 0) || 0),
      String(data.startDate || ''),
      String(data.endDate || ''),
      String(data.status || 'published'),
      JSON.stringify({ ...data, id }),
      String(data.createdAt || nowIso),
      nowIso
    )
    .run();
}

export async function deleteHeroBannerD1(db: D1DatabaseLike, id: string): Promise<boolean> {
  if (!isValidD1RecordId(id)) return false;
  const res = await db.prepare('DELETE FROM hero_banners WHERE id = ?').bind(id).run();
  return (res.meta?.changes ?? 0) > 0;
}

export async function upsertHomepageSectionD1(
  db: D1DatabaseLike,
  id: string,
  data: Record<string, unknown>
): Promise<void> {
  if (!isValidD1RecordId(id)) throw new Error('Invalid homepage section ID');
  const nowIso = new Date().toISOString();
  await db
    .prepare(
      `INSERT INTO homepage_sections (id, section_key, enabled, visible, display_order, title_bn, title_en, subtitle_bn, subtitle_en, content_bn, content_en, cta_text_bn, cta_text_en, cta_link, background_image, status, extra_json, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(id) DO UPDATE SET
         section_key=excluded.section_key, enabled=excluded.enabled, visible=excluded.visible,
         display_order=excluded.display_order, title_bn=excluded.title_bn, title_en=excluded.title_en,
         subtitle_bn=excluded.subtitle_bn, subtitle_en=excluded.subtitle_en, content_bn=excluded.content_bn,
         content_en=excluded.content_en, cta_text_bn=excluded.cta_text_bn, cta_text_en=excluded.cta_text_en,
         cta_link=excluded.cta_link, background_image=excluded.background_image, status=excluded.status,
         extra_json=excluded.extra_json, updated_at=excluded.updated_at`
    )
    .bind(
      id,
      String(data.sectionKey || id),
      asBool(data.enabled, true) ? 1 : 0,
      asBool(data.visible, true) ? 1 : 0,
      Math.trunc(Number(data.display_order ?? 0) || 0),
      String(data.title_bn || ''),
      String(data.title_en || ''),
      String(data.subtitle_bn || ''),
      String(data.subtitle_en || ''),
      String(data.content_bn || ''),
      String(data.content_en || ''),
      String(data.ctaTextBn || data.cta_bn || ''),
      String(data.ctaTextEn || data.cta_en || ''),
      String(data.ctaLink || data.cta_link || ''),
      String(data.backgroundImage || ''),
      String(data.status || 'published'),
      JSON.stringify({ ...data, id }),
      String(data.createdAt || nowIso),
      nowIso
    )
    .run();
}

export async function deleteHomepageSectionD1(db: D1DatabaseLike, id: string): Promise<boolean> {
  if (!isValidD1RecordId(id)) return false;
  const res = await db.prepare('DELETE FROM homepage_sections WHERE id = ?').bind(id).run();
  return (res.meta?.changes ?? 0) > 0;
}

export async function upsertGreetingD1(
  db: D1DatabaseLike,
  id: string,
  data: Record<string, unknown>
): Promise<void> {
  if (!isValidD1RecordId(id)) throw new Error('Invalid greeting ID');
  const nowIso = new Date().toISOString();
  await db
    .prepare(
      `INSERT INTO greetings (id, use_dynamic_date, custom_date_text, custom_date_text_en, greeting_text, greeting_text_en, daily_message, daily_message_en, special_message, special_message_en, announcement, announcement_en, extra_json, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(id) DO UPDATE SET
         use_dynamic_date=excluded.use_dynamic_date, custom_date_text=excluded.custom_date_text,
         custom_date_text_en=excluded.custom_date_text_en, greeting_text=excluded.greeting_text,
         greeting_text_en=excluded.greeting_text_en, daily_message=excluded.daily_message,
         daily_message_en=excluded.daily_message_en, special_message=excluded.special_message,
         special_message_en=excluded.special_message_en, announcement=excluded.announcement,
         announcement_en=excluded.announcement_en, extra_json=excluded.extra_json,
         updated_at=excluded.updated_at`
    )
    .bind(
      id,
      asBool(data.useDynamicDate, true) ? 1 : 0,
      String(data.customDateText || ''),
      String(data.customDateTextEn || ''),
      String(data.greetingText || ''),
      String(data.greetingTextEn || ''),
      String(data.dailyMessage || ''),
      String(data.dailyMessageEn || ''),
      String(data.specialMessage || ''),
      String(data.specialMessageEn || ''),
      String(data.announcement || ''),
      String(data.announcementEn || ''),
      JSON.stringify({ ...data, id }),
      nowIso
    )
    .run();
}

export async function deleteGreetingD1(db: D1DatabaseLike, id: string): Promise<boolean> {
  if (!isValidD1RecordId(id)) return false;
  const res = await db.prepare('DELETE FROM greetings WHERE id = ?').bind(id).run();
  return (res.meta?.changes ?? 0) > 0;
}

export async function upsertSeoSettingsD1(
  db: D1DatabaseLike,
  id: string,
  data: Record<string, unknown>
): Promise<void> {
  if (!isValidD1RecordId(id)) throw new Error('Invalid SEO settings ID');
  const nowIso = new Date().toISOString();
  await db
    .prepare(
      `INSERT INTO seo_settings (id, site_title, site_title_bn, meta_description, meta_keywords, og_title, og_description, og_image, twitter_card, homepage_title, homepage_description, extra_json, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(id) DO UPDATE SET
         site_title=excluded.site_title, site_title_bn=excluded.site_title_bn,
         meta_description=excluded.meta_description, meta_keywords=excluded.meta_keywords,
         og_title=excluded.og_title, og_description=excluded.og_description, og_image=excluded.og_image,
         twitter_card=excluded.twitter_card, homepage_title=excluded.homepage_title,
         homepage_description=excluded.homepage_description, extra_json=excluded.extra_json,
         updated_at=excluded.updated_at`
    )
    .bind(
      id,
      String(data.siteTitle || ''),
      String(data.siteTitleBn || ''),
      String(data.metaDescription || ''),
      String(data.metaKeywords || ''),
      String(data.ogTitle || ''),
      String(data.ogDescription || ''),
      String(data.ogImage || ''),
      String(data.twitterCard || 'summary_large_image'),
      String(data.homepageTitle || ''),
      String(data.homepageDescription || ''),
      JSON.stringify({ ...data, id }),
      nowIso
    )
    .run();
}

export async function deleteSeoSettingsD1(db: D1DatabaseLike, id: string): Promise<boolean> {
  if (!isValidD1RecordId(id)) return false;
  const res = await db.prepare('DELETE FROM seo_settings WHERE id = ?').bind(id).run();
  return (res.meta?.changes ?? 0) > 0;
}

export async function upsertAiKnowledgeD1(
  db: D1DatabaseLike,
  id: string,
  data: Record<string, unknown>
): Promise<void> {
  if (!isValidD1RecordId(id)) throw new Error('Invalid AI knowledge ID');
  const nowIso = new Date().toISOString();
  await db
    .prepare(
      `INSERT INTO ai_knowledge (id, title, category, question_bn, question_en, answer_bn, answer_en, active, visible, display_order, extra_json, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(id) DO UPDATE SET
         title=excluded.title, category=excluded.category, question_bn=excluded.question_bn,
         question_en=excluded.question_en, answer_bn=excluded.answer_bn, answer_en=excluded.answer_en,
         active=excluded.active, visible=excluded.visible, display_order=excluded.display_order,
         extra_json=excluded.extra_json, updated_at=excluded.updated_at`
    )
    .bind(
      id,
      String(data.title || id),
      String(data.category || 'General'),
      String(data.question_bn || ''),
      String(data.question_en || ''),
      String(data.answer_bn || ''),
      String(data.answer_en || ''),
      asBool(data.active, true) ? 1 : 0,
      asBool(data.visible, true) ? 1 : 0,
      Math.trunc(Number(data.order ?? data.display_order ?? 0) || 0),
      JSON.stringify({ ...data, id }),
      String(data.createdAt || nowIso),
      nowIso
    )
    .run();
}

export async function deleteAiKnowledgeD1(db: D1DatabaseLike, id: string): Promise<boolean> {
  if (!isValidD1RecordId(id)) return false;
  const res = await db.prepare('DELETE FROM ai_knowledge WHERE id = ?').bind(id).run();
  return (res.meta?.changes ?? 0) > 0;
}

export async function upsertMediaItemD1(
  db: D1DatabaseLike,
  id: string,
  data: Record<string, unknown>,
  actorEmail = ''
): Promise<void> {
  if (!isValidD1RecordId(id)) throw new Error('Invalid media item ID');
  const nowIso = new Date().toISOString();
  await db
    .prepare(
      `INSERT INTO media_items (id, name, folder, url, storage_path, mime_type, size_bytes, uploaded_by_email, uploaded_by, deleted, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(id) DO UPDATE SET
         name=excluded.name, folder=excluded.folder, url=excluded.url,
         storage_path=excluded.storage_path, mime_type=excluded.mime_type,
         size_bytes=excluded.size_bytes, deleted=excluded.deleted, updated_at=excluded.updated_at`
    )
    .bind(
      id,
      String(data.name || id),
      String(data.folder || 'General'),
      String(data.url || ''),
      String(data.storagePath || ''),
      String(data.mimeType || 'image/jpeg'),
      Math.trunc(Number(data.sizeBytes ?? 0) || 0),
      String(data.uploadedByEmail || actorEmail || ''),
      String(data.uploadedBy || ''),
      asBool(data.deleted, false) ? 1 : 0,
      String(data.createdAt || nowIso),
      nowIso
    )
    .run();
}

export async function deleteMediaItemD1(db: D1DatabaseLike, id: string): Promise<boolean> {
  if (!isValidD1RecordId(id)) return false;
  const res = await db.prepare('DELETE FROM media_items WHERE id = ?').bind(id).run();
  return (res.meta?.changes ?? 0) > 0;
}

export async function getD1StoreCollectionEnvelope(
  db: D1DatabaseLike,
  collection: R2StoreCollection
): Promise<R2StoreCollectionEnvelope> {
  const env = createEmptyR2StoreEnvelope(collection);
  const items: Record<string, Record<string, unknown>> = {};
  let latest = '';

  const recordList = async (): Promise<Record<string, unknown>[]> => {
    switch (collection) {
      case 'products':
        return queryProductsD1(db, { includeHidden: true, limit: 1000 });
      case 'categories':
        return queryCategoriesD1(db, true);
      case 'showrooms':
        return queryOutletsD1(db, true);
      case 'hero_banners':
        return queryHeroBannersD1(db, true);
      case 'ai_knowledge': {
        const res = await db
          .prepare(
            'SELECT id, title, category, question_bn, question_en, answer_bn, answer_en, active, visible, display_order, extra_json, created_at, updated_at FROM ai_knowledge ORDER BY display_order ASC'
          )
          .all();
        return (res.results || []).map((row) => ({
          ...safeJsonParse<Record<string, unknown>>(row.extra_json, {}),
          id: String(row.id),
          title: String(row.title || ''),
          category: String(row.category || 'General'),
          question_bn: String(row.question_bn || ''),
          question_en: String(row.question_en || ''),
          answer_bn: String(row.answer_bn || ''),
          answer_en: String(row.answer_en || ''),
          active: asBool(row.active, true),
          visible: asBool(row.visible, true),
          order: Number(row.display_order ?? 0),
          createdAt: String(row.created_at || ''),
          updatedAt: String(row.updated_at || ''),
        }));
      }
      case 'site_settings': {
        const s = await getSiteSettingsD1(db);
        return s ? [s] : [];
      }
      case 'occasions': {
        const res = await db
          .prepare(
            'SELECT id, name, name_en, slug, icon, description, description_en, display_order, visible, deleted, archived_at, seo_title, seo_description, extra_json, created_at, updated_at FROM occasions ORDER BY display_order ASC'
          )
          .all();
        return (res.results || []).map((row) => ({
          ...safeJsonParse<Record<string, unknown>>(row.extra_json, {}),
          id: String(row.id),
          name: String(row.name || ''),
          nameEn: String(row.name_en || ''),
          slug: String(row.slug || row.id),
          icon: String(row.icon || ''),
          description: String(row.description || ''),
          descriptionEn: String(row.description_en || ''),
          order: Number(row.display_order ?? 0),
          visible: asBool(row.visible, true),
          deleted: asBool(row.deleted, false),
          createdAt: String(row.created_at || ''),
          updatedAt: String(row.updated_at || ''),
        }));
      }
      case 'homepage_sections': {
        const res = await db
          .prepare(
            'SELECT id, section_key, enabled, visible, display_order, title_bn, title_en, subtitle_bn, subtitle_en, content_bn, content_en, cta_text_bn, cta_text_en, cta_link, background_image, status, extra_json, created_at, updated_at FROM homepage_sections ORDER BY display_order ASC'
          )
          .all();
        return (res.results || []).map((row) => ({
          ...safeJsonParse<Record<string, unknown>>(row.extra_json, {}),
          id: String(row.id),
          sectionKey: String(row.section_key || row.id),
          enabled: asBool(row.enabled, true),
          visible: asBool(row.visible, true),
          display_order: Number(row.display_order ?? 0),
          title_bn: String(row.title_bn || ''),
          title_en: String(row.title_en || ''),
          subtitle_bn: String(row.subtitle_bn || ''),
          subtitle_en: String(row.subtitle_en || ''),
          content_bn: String(row.content_bn || ''),
          content_en: String(row.content_en || ''),
          ctaTextBn: String(row.cta_text_bn || ''),
          ctaTextEn: String(row.cta_text_en || ''),
          ctaLink: String(row.cta_link || ''),
          backgroundImage: String(row.background_image || ''),
          status: String(row.status || 'published'),
          createdAt: String(row.created_at || ''),
          updatedAt: String(row.updated_at || ''),
        }));
      }
      case 'greetings': {
        const res = await db
          .prepare(
            'SELECT id, use_dynamic_date, custom_date_text, custom_date_text_en, greeting_text, greeting_text_en, daily_message, daily_message_en, special_message, special_message_en, announcement, announcement_en, extra_json, updated_at FROM greetings'
          )
          .all();
        return (res.results || []).map((row) => ({
          ...safeJsonParse<Record<string, unknown>>(row.extra_json, {}),
          id: String(row.id),
          useDynamicDate: asBool(row.use_dynamic_date, true),
          customDateText: String(row.custom_date_text || ''),
          customDateTextEn: String(row.custom_date_text_en || ''),
          greetingText: String(row.greeting_text || ''),
          greetingTextEn: String(row.greeting_text_en || ''),
          dailyMessage: String(row.daily_message || ''),
          dailyMessageEn: String(row.daily_message_en || ''),
          specialMessage: String(row.special_message || ''),
          specialMessageEn: String(row.special_message_en || ''),
          announcement: String(row.announcement || ''),
          announcementEn: String(row.announcement_en || ''),
          updatedAt: String(row.updated_at || ''),
        }));
      }
      case 'seo_settings': {
        const res = await db
          .prepare(
            'SELECT id, site_title, site_title_bn, meta_description, meta_keywords, og_title, og_description, og_image, twitter_card, homepage_title, homepage_description, extra_json, updated_at FROM seo_settings'
          )
          .all();
        return (res.results || []).map((row) => ({
          ...safeJsonParse<Record<string, unknown>>(row.extra_json, {}),
          id: String(row.id),
          siteTitle: String(row.site_title || ''),
          siteTitleBn: String(row.site_title_bn || ''),
          metaDescription: String(row.meta_description || ''),
          metaKeywords: String(row.meta_keywords || ''),
          ogTitle: String(row.og_title || ''),
          ogDescription: String(row.og_description || ''),
          ogImage: String(row.og_image || ''),
          twitterCard: String(row.twitter_card || 'summary_large_image'),
          homepageTitle: String(row.homepage_title || ''),
          homepageDescription: String(row.homepage_description || ''),
          updatedAt: String(row.updated_at || ''),
        }));
      }
      case 'media': {
        const res = await db
          .prepare(
            'SELECT id, name, folder, url, storage_path, mime_type, size_bytes, uploaded_by_email, uploaded_by, deleted, created_at, updated_at FROM media_items WHERE deleted = 0 ORDER BY created_at DESC LIMIT 500'
          )
          .all();
        return (res.results || []).map((row) => ({
          id: String(row.id),
          name: String(row.name || ''),
          folder: String(row.folder || 'General'),
          url: String(row.url || ''),
          storagePath: String(row.storage_path || ''),
          mimeType: String(row.mime_type || 'image/jpeg'),
          sizeBytes: Number(row.size_bytes ?? 0),
          uploadedByEmail: String(row.uploaded_by_email || ''),
          uploadedBy: String(row.uploaded_by || ''),
          deleted: asBool(row.deleted, false),
          createdAt: String(row.created_at || ''),
          updatedAt: String(row.updated_at || ''),
        }));
      }
    }
  };

  const rows = await recordList();
  for (const row of rows) {
    const id = String(row.id || '');
    if (!id) continue;
    items[id] = row;
    const upd = typeof row.updatedAt === 'string' ? row.updatedAt : '';
    if (upd && upd > latest) latest = upd;
  }

  return {
    ...env,
    updatedAt: latest,
    items,
  };
}

const CORE_D1_SCHEMA_STATEMENTS: readonly string[] = [
  `CREATE TABLE IF NOT EXISTS categories (id TEXT PRIMARY KEY, name TEXT NOT NULL, name_en TEXT NOT NULL, slug TEXT NOT NULL UNIQUE, icon TEXT DEFAULT '', image_url TEXT DEFAULT '', image_key TEXT DEFAULT '', description TEXT DEFAULT '', description_en TEXT DEFAULT '', display_order INTEGER NOT NULL DEFAULT 0, visible INTEGER NOT NULL DEFAULT 1, active INTEGER NOT NULL DEFAULT 1, deleted INTEGER NOT NULL DEFAULT 0, archived_at TEXT DEFAULT '', seo_title TEXT DEFAULT '', seo_description TEXT DEFAULT '', extra_json TEXT DEFAULT '{}', created_at TEXT NOT NULL, updated_at TEXT NOT NULL)`,
  `CREATE TABLE IF NOT EXISTS occasions (id TEXT PRIMARY KEY, name TEXT NOT NULL, name_en TEXT NOT NULL, slug TEXT NOT NULL UNIQUE, icon TEXT DEFAULT '', description TEXT DEFAULT '', description_en TEXT DEFAULT '', display_order INTEGER NOT NULL DEFAULT 0, visible INTEGER NOT NULL DEFAULT 1, deleted INTEGER NOT NULL DEFAULT 0, archived_at TEXT DEFAULT '', seo_title TEXT DEFAULT '', seo_description TEXT DEFAULT '', extra_json TEXT DEFAULT '{}', created_at TEXT NOT NULL, updated_at TEXT NOT NULL)`,
  `CREATE TABLE IF NOT EXISTS products (id TEXT PRIMARY KEY, name TEXT NOT NULL, name_bn TEXT DEFAULT '', name_en TEXT NOT NULL, slug TEXT NOT NULL UNIQUE, category_id TEXT DEFAULT '', category_slug TEXT NOT NULL, category_name TEXT DEFAULT '', category_name_en TEXT DEFAULT '', product_type TEXT DEFAULT '', price REAL NOT NULL DEFAULT 0, old_price REAL DEFAULT NULL, discount TEXT DEFAULT '', price_label TEXT DEFAULT '', price_unit TEXT DEFAULT '', unit TEXT DEFAULT '', short_description TEXT DEFAULT '', short_description_en TEXT DEFAULT '', description TEXT DEFAULT '', description_en TEXT DEFAULT '', image_url TEXT DEFAULT '', image_key TEXT DEFAULT '', image_alt TEXT DEFAULT '', images_json TEXT NOT NULL DEFAULT '[]', ingredients_json TEXT NOT NULL DEFAULT '[]', sizes_json TEXT NOT NULL DEFAULT '[]', weight TEXT DEFAULT '', occasions_json TEXT NOT NULL DEFAULT '[]', showrooms_json TEXT NOT NULL DEFAULT '[]', availability TEXT NOT NULL DEFAULT 'In Showroom', important_notes TEXT DEFAULT '', featured INTEGER NOT NULL DEFAULT 0, popular INTEGER NOT NULL DEFAULT 0, visible INTEGER NOT NULL DEFAULT 1, active INTEGER NOT NULL DEFAULT 1, is_active INTEGER NOT NULL DEFAULT 1, deleted INTEGER NOT NULL DEFAULT 0, display_order INTEGER NOT NULL DEFAULT 0, status TEXT NOT NULL DEFAULT 'published', master_key TEXT DEFAULT '', rating REAL DEFAULT NULL, stock INTEGER DEFAULT NULL, sku TEXT DEFAULT '', extra_json TEXT DEFAULT '{}', created_by TEXT DEFAULT '', updated_by TEXT DEFAULT '', created_at TEXT NOT NULL, updated_at TEXT NOT NULL)`,
  `CREATE TABLE IF NOT EXISTS outlets (id TEXT PRIMARY KEY, name TEXT NOT NULL, name_en TEXT DEFAULT '', area TEXT NOT NULL DEFAULT '', area_en TEXT DEFAULT '', address TEXT NOT NULL DEFAULT '', address_en TEXT DEFAULT '', description TEXT DEFAULT '', description_en TEXT DEFAULT '', phone TEXT NOT NULL DEFAULT '', alternate_phone TEXT DEFAULT '', email TEXT DEFAULT '', opening_hours TEXT NOT NULL DEFAULT '', opening_hours_en TEXT DEFAULT '', opening_time TEXT DEFAULT '', closing_time TEXT DEFAULT '', weekly_holiday TEXT DEFAULT '', region TEXT DEFAULT '', order_line_en TEXT DEFAULT '', order_line_bn TEXT DEFAULT '', map_url TEXT DEFAULT '', lat REAL DEFAULT 0, lng REAL DEFAULT 0, image_url TEXT DEFAULT '', image_key TEXT DEFAULT '', images_json TEXT NOT NULL DEFAULT '[]', available_categories_json TEXT NOT NULL DEFAULT '[]', available_products_json TEXT NOT NULL DEFAULT '[]', is_main INTEGER NOT NULL DEFAULT 0, active INTEGER NOT NULL DEFAULT 1, visible INTEGER NOT NULL DEFAULT 1, deleted INTEGER NOT NULL DEFAULT 0, display_order INTEGER NOT NULL DEFAULT 0, archived_at TEXT DEFAULT '', seo_title TEXT DEFAULT '', seo_description TEXT DEFAULT '', extra_json TEXT DEFAULT '{}', created_at TEXT NOT NULL, updated_at TEXT NOT NULL)`,
  `CREATE TABLE IF NOT EXISTS hero_banners (id TEXT PRIMARY KEY, title TEXT NOT NULL DEFAULT '', subtitle TEXT DEFAULT '', title_bn TEXT DEFAULT '', subtitle_bn TEXT DEFAULT '', cta_label TEXT DEFAULT '', cta_link TEXT DEFAULT '', image_url TEXT DEFAULT '', image_key TEXT DEFAULT '', mobile_image_url TEXT DEFAULT '', active INTEGER NOT NULL DEFAULT 1, visible INTEGER NOT NULL DEFAULT 1, overlay_opacity REAL DEFAULT 0.45, display_order INTEGER NOT NULL DEFAULT 0, start_date TEXT DEFAULT '', end_date TEXT DEFAULT '', status TEXT NOT NULL DEFAULT 'published', extra_json TEXT DEFAULT '{}', created_at TEXT NOT NULL, updated_at TEXT NOT NULL)`,
  `CREATE TABLE IF NOT EXISTS homepage_sections (id TEXT PRIMARY KEY, section_key TEXT NOT NULL, enabled INTEGER NOT NULL DEFAULT 1, visible INTEGER NOT NULL DEFAULT 1, display_order INTEGER NOT NULL DEFAULT 0, title_bn TEXT DEFAULT '', title_en TEXT DEFAULT '', subtitle_bn TEXT DEFAULT '', subtitle_en TEXT DEFAULT '', content_bn TEXT DEFAULT '', content_en TEXT DEFAULT '', cta_text_bn TEXT DEFAULT '', cta_text_en TEXT DEFAULT '', cta_link TEXT DEFAULT '', background_image TEXT DEFAULT '', status TEXT NOT NULL DEFAULT 'published', extra_json TEXT DEFAULT '{}', created_at TEXT NOT NULL, updated_at TEXT NOT NULL)`,
  `CREATE TABLE IF NOT EXISTS greetings (id TEXT PRIMARY KEY, use_dynamic_date INTEGER NOT NULL DEFAULT 1, custom_date_text TEXT DEFAULT '', custom_date_text_en TEXT DEFAULT '', greeting_text TEXT DEFAULT '', greeting_text_en TEXT DEFAULT '', daily_message TEXT DEFAULT '', daily_message_en TEXT DEFAULT '', special_message TEXT DEFAULT '', special_message_en TEXT DEFAULT '', announcement TEXT DEFAULT '', announcement_en TEXT DEFAULT '', extra_json TEXT DEFAULT '{}', updated_at TEXT NOT NULL)`,
  `CREATE TABLE IF NOT EXISTS site_settings (id TEXT PRIMARY KEY, brand_name TEXT NOT NULL DEFAULT 'Home Recipe Foods', tagline TEXT DEFAULT '', support_online INTEGER NOT NULL DEFAULT 1, support_phone TEXT DEFAULT '', brand_email TEXT DEFAULT '', messenger_url TEXT DEFAULT '', facebook_url TEXT DEFAULT '', instagram_url TEXT DEFAULT '', youtube_url TEXT DEFAULT '', whatsapp_url TEXT DEFAULT '', hero_slides_json TEXT NOT NULL DEFAULT '[]', settings_json TEXT NOT NULL DEFAULT '{}', updated_at TEXT NOT NULL)`,
  `CREATE TABLE IF NOT EXISTS seo_settings (id TEXT PRIMARY KEY, site_title TEXT DEFAULT '', site_title_bn TEXT DEFAULT '', meta_description TEXT DEFAULT '', meta_keywords TEXT DEFAULT '', og_title TEXT DEFAULT '', og_description TEXT DEFAULT '', og_image TEXT DEFAULT '', twitter_card TEXT DEFAULT 'summary_large_image', homepage_title TEXT DEFAULT '', homepage_description TEXT DEFAULT '', extra_json TEXT DEFAULT '{}', updated_at TEXT NOT NULL)`,
  `CREATE TABLE IF NOT EXISTS ai_knowledge (id TEXT PRIMARY KEY, title TEXT NOT NULL, category TEXT NOT NULL DEFAULT 'General', question_bn TEXT DEFAULT '', question_en TEXT DEFAULT '', answer_bn TEXT DEFAULT '', answer_en TEXT DEFAULT '', active INTEGER NOT NULL DEFAULT 1, visible INTEGER NOT NULL DEFAULT 1, display_order INTEGER NOT NULL DEFAULT 0, extra_json TEXT DEFAULT '{}', created_at TEXT NOT NULL, updated_at TEXT NOT NULL)`,
  `CREATE TABLE IF NOT EXISTS media_items (id TEXT PRIMARY KEY, name TEXT NOT NULL, folder TEXT NOT NULL DEFAULT 'General', url TEXT NOT NULL, storage_path TEXT DEFAULT '', mime_type TEXT DEFAULT 'image/jpeg', size_bytes INTEGER NOT NULL DEFAULT 0, uploaded_by_email TEXT DEFAULT '', uploaded_by TEXT DEFAULT '', deleted INTEGER NOT NULL DEFAULT 0, created_at TEXT NOT NULL, updated_at TEXT NOT NULL)`,
  `CREATE TABLE IF NOT EXISTS admins (uid TEXT PRIMARY KEY, email TEXT NOT NULL UNIQUE, username TEXT DEFAULT '', name TEXT DEFAULT '', display_name TEXT NOT NULL, phone TEXT DEFAULT '', manager_id TEXT DEFAULT '', manager_title TEXT DEFAULT '', role TEXT NOT NULL, permissions_json TEXT NOT NULL DEFAULT '[]', active INTEGER NOT NULL DEFAULT 1, is_active INTEGER NOT NULL DEFAULT 1, status TEXT NOT NULL DEFAULT 'active', password_hash TEXT DEFAULT '', password_salt TEXT DEFAULT '', password_iterations INTEGER NOT NULL DEFAULT 100000, reset_token_hash TEXT DEFAULT '', reset_token_expires_at TEXT DEFAULT '', created_by TEXT DEFAULT '', created_at TEXT NOT NULL, updated_at TEXT NOT NULL, last_login_at TEXT DEFAULT '')`,
  `CREATE TABLE IF NOT EXISTS rbac_roles (email TEXT PRIMARY KEY, uid TEXT DEFAULT '', username TEXT DEFAULT '', name TEXT DEFAULT '', display_name TEXT NOT NULL, phone TEXT DEFAULT '', manager_id TEXT DEFAULT '', manager_title TEXT DEFAULT '', role TEXT NOT NULL, permissions_json TEXT NOT NULL DEFAULT '[]', status TEXT NOT NULL DEFAULT 'active', added_by_email TEXT DEFAULT '', created_by TEXT DEFAULT '', created_at TEXT NOT NULL, updated_at TEXT NOT NULL, last_login_at TEXT DEFAULT '')`,
  `CREATE TABLE IF NOT EXISTS admin_usernames (username TEXT PRIMARY KEY, email TEXT NOT NULL, active INTEGER NOT NULL DEFAULT 1, updated_at TEXT NOT NULL)`,
  `CREATE TABLE IF NOT EXISTS admin_sessions (id TEXT PRIMARY KEY, uid TEXT NOT NULL, email TEXT NOT NULL, role TEXT NOT NULL, token_hash TEXT NOT NULL UNIQUE, expires_at TEXT NOT NULL, created_at TEXT NOT NULL, revoked_at TEXT DEFAULT '')`,
  `CREATE TABLE IF NOT EXISTS activity_logs (id TEXT PRIMARY KEY, admin_uid TEXT NOT NULL, admin_email TEXT NOT NULL, action TEXT NOT NULL, module TEXT NOT NULL, record_id TEXT NOT NULL, details_json TEXT DEFAULT '{}', timestamp TEXT NOT NULL)`,
  `CREATE TABLE IF NOT EXISTS job_postings (id TEXT PRIMARY KEY, slug TEXT NOT NULL UNIQUE, title TEXT NOT NULL, title_en TEXT DEFAULT '', department TEXT DEFAULT '', category TEXT NOT NULL DEFAULT '', vacancies INTEGER NOT NULL DEFAULT 1, salary TEXT NOT NULL DEFAULT '', salary_type TEXT DEFAULT '', workplace TEXT NOT NULL DEFAULT '', employment_type TEXT NOT NULL DEFAULT '', working_hours TEXT DEFAULT '', description TEXT NOT NULL DEFAULT '', responsibilities_json TEXT NOT NULL DEFAULT '[]', requirements_json TEXT NOT NULL DEFAULT '[]', education_requirement TEXT DEFAULT '', experience_requirement TEXT DEFAULT '', benefits_json TEXT NOT NULL DEFAULT '[]', start_date TEXT NOT NULL DEFAULT '', deadline TEXT NOT NULL DEFAULT '', status TEXT NOT NULL DEFAULT 'Draft', contact_info TEXT DEFAULT '', instructions TEXT DEFAULT '', deleted INTEGER NOT NULL DEFAULT 0, created_by TEXT DEFAULT '', created_at TEXT NOT NULL, updated_at TEXT NOT NULL)`,
  `CREATE TABLE IF NOT EXISTS job_applications (id TEXT PRIMARY KEY, application_code TEXT NOT NULL UNIQUE, job_id TEXT NOT NULL, job_slug TEXT NOT NULL, job_title TEXT NOT NULL, job_category TEXT NOT NULL, full_name TEXT NOT NULL, mobile TEXT NOT NULL, email TEXT DEFAULT '', status TEXT NOT NULL DEFAULT 'Submitted', shortlisted INTEGER NOT NULL DEFAULT 0, photo_url TEXT DEFAULT '', photo_storage_path TEXT DEFAULT '', admin_notes TEXT DEFAULT '', reviewed_by TEXT DEFAULT '', reviewed_at TEXT DEFAULT '', archived INTEGER NOT NULL DEFAULT 0, deleted INTEGER NOT NULL DEFAULT 0, submitted_date_text TEXT DEFAULT '', payload_json TEXT NOT NULL DEFAULT '{}', created_at TEXT NOT NULL, updated_at TEXT NOT NULL)`,
  `CREATE TABLE IF NOT EXISTS job_application_locks (id TEXT PRIMARY KEY, job_id TEXT NOT NULL, key_hash TEXT NOT NULL, created_at TEXT NOT NULL)`,
  `CREATE TABLE IF NOT EXISTS job_application_counters (id TEXT PRIMARY KEY, last_seq INTEGER NOT NULL DEFAULT 0, updated_at TEXT NOT NULL)`,
  `CREATE TABLE IF NOT EXISTS job_exams (id TEXT PRIMARY KEY, title TEXT NOT NULL, job_id TEXT NOT NULL, job_title TEXT NOT NULL, exam_date TEXT NOT NULL, start_time TEXT NOT NULL, end_time TEXT NOT NULL, duration TEXT NOT NULL, location TEXT NOT NULL, exam_type TEXT NOT NULL, instructions TEXT DEFAULT '', total_marks INTEGER NOT NULL DEFAULT 100, pass_marks INTEGER NOT NULL DEFAULT 40, created_by TEXT DEFAULT '', created_at TEXT NOT NULL, updated_at TEXT NOT NULL)`,
  `CREATE TABLE IF NOT EXISTS job_application_statuses (id TEXT PRIMARY KEY, job_id TEXT NOT NULL, job_title TEXT NOT NULL, job_category TEXT NOT NULL, mobile_hash TEXT DEFAULT '', status TEXT NOT NULL DEFAULT 'Submitted', submitted_date_text TEXT DEFAULT '', created_at TEXT NOT NULL, updated_at TEXT NOT NULL)`,
  `CREATE TABLE IF NOT EXISTS complaints (id TEXT PRIMARY KEY, reference_code TEXT NOT NULL, customer_name TEXT NOT NULL, phone TEXT NOT NULL, email TEXT DEFAULT '', category TEXT NOT NULL, showroom_id TEXT NOT NULL, showroom_name TEXT NOT NULL, message TEXT NOT NULL, attachment_image TEXT DEFAULT '', status TEXT NOT NULL DEFAULT 'New', priority TEXT DEFAULT 'Normal', admin_note TEXT DEFAULT '', created_at TEXT NOT NULL, updated_at TEXT NOT NULL)`,
];

export async function ensureD1SchemaD1(db: D1DatabaseLike): Promise<void> {
  await db.batch(CORE_D1_SCHEMA_STATEMENTS.map((sql) => db.prepare(sql)));
}

const NON_D1_CONSTRUCTOR_NAMES = new Set([
  'Fetcher',
  'Service',
  'R2Bucket',
  'KvNamespace',
  'KVNamespace',
  'DurableObjectNamespace',
  'Queue',
  'VectorizeIndex',
  'Ai',
  'AnalyticsEngineDataset',
  'Hyperdrive',
  'RateLimit',
]);

const NON_D1_BINDING_KEYS = new Set([
  'ASSETS',
  'PRODUCT_IMAGES',
  'AI',
  'SESSION_SECRET',
  'GEMINI_API_KEY',
  'AI_API_KEY',
  'FIREBASE_SERVICE_ACCOUNT_JSON',
  'APP_URL',
  'R2_PUBLIC_URL',
  'R2_BUCKET_NAME',
  'R2_ACCOUNT_ID',
  'R2_ACCESS_KEY_ID',
  'R2_SECRET_ACCESS_KEY',
]);

export function isD1BindingCandidate(val: unknown): val is D1DatabaseLike {
  if (!val || (typeof val !== 'object' && typeof val !== 'function')) return false;
  try {
    const obj = val as Record<string, unknown> & { constructor?: { name?: unknown } };
    const ctorName = typeof obj.constructor?.name === 'string' ? obj.constructor.name : '';
    if (ctorName && NON_D1_CONSTRUCTOR_NAMES.has(ctorName)) {
      return false;
    }
    // Reject Cloudflare RPC Fetcher/Service proxies (including ASSETS where arbitrary props report 'function')
    if (typeof obj.fetch === 'function') {
      return false;
    }
    // Reject R2/KV bindings which expose get/put alongside arbitrary RPC traps
    if (typeof obj.get === 'function' && typeof obj.put === 'function') {
      return false;
    }
    if (typeof obj.prepare !== 'function' || typeof obj.batch !== 'function') {
      return false;
    }
    if (ctorName === 'D1Database') {
      return true;
    }
    // Reject any RPC Proxy stub where non-existent property names resolve to callable functions
    if (typeof obj.__hrf_non_existent_rpc_probe__ === 'function') {
      return false;
    }
    if (!ctorName || ctorName === 'Object') {
      return true;
    }
    return typeof obj.exec === 'function' && typeof obj.dump === 'function';
  } catch {
    return false;
  }
}

export function resolveD1Binding(rawEnv: Record<string, unknown>): {
  db: D1DatabaseLike | null;
  bindingName: string | null;
} {
  const preferred = ['DB', 'db', 'D1', 'd1', 'DATABASE', 'HRF_DB', 'HOMERECIPE_DB', 'HOMERECIPE_D1'];
  for (const key of preferred) {
    if (NON_D1_BINDING_KEYS.has(key)) continue;
    const candidate = rawEnv[key];
    if (isD1BindingCandidate(candidate)) {
      return { db: candidate, bindingName: key };
    }
  }
  for (const [key, val] of Object.entries(rawEnv)) {
    if (NON_D1_BINDING_KEYS.has(key)) continue;
    if (isD1BindingCandidate(val)) {
      return { db: val, bindingName: key };
    }
  }
  return { db: null, bindingName: null };
}


