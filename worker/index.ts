import firebaseConfig from '../firebase-applet-config.json';
import {
  acquireAiRateLimitSlot,
  processAiChatRequest,
  streamAiChatRequest,
  type AiChatRequestBody,
} from '../shared/aiChat';
import {
  selectAiContextFromD1,
  selectAiContextFromRecords,
} from '../shared/aiContext';
import { checkAdminRateLimit } from '../shared/adminRateLimit';
import {
  adminIdentityExistsD1,
  authenticateSessionCookieD1,
  buildLogoutCookieHeader,
  buildSessionCookieHeader,
  createAdminSessionD1,
  createComplaintD1,
  deleteAdminD1,
  deleteAiKnowledgeD1,
  deleteApplicationD1,
  deleteCategoryD1,
  deleteComplaintD1,
  deleteGreetingD1,
  deleteHeroBannerD1,
  deleteHomepageSectionD1,
  deleteJobD1,
  deleteJobExamD1,
  deleteMediaItemD1,
  deleteOccasionD1,
  deleteOutletD1,
  deleteProductD1,
  deleteSeoSettingsD1,
  ensureD1SchemaD1,
  getActiveStaffFromD1,
  getD1StoreCollectionEnvelope,
  getJobBySlugOrIdD1,
  getProductByIdD1,
  getSiteSettingsD1,
  hasD1Permission,
  isJobInactiveInD1,
  isValidD1RecordId,
  loginAdminWithPasswordD1,
  lookupApplicationStatusD1,
  queryAdminsD1,
  queryApplicationsD1,
  queryCategoriesD1,
  queryComplaintsD1,
  queryHeroBannersD1,
  queryInactiveJobIdsD1,
  queryJobExamsD1,
  queryJobsD1,
  queryOutletsD1,
  queryProductsD1,
  recordActivityLogD1,
  RecruitmentD1Error,
  resolveD1Binding,
  revokeAdminSessionD1,
  setAdminPasswordD1,
  submitApplicationD1,
  updateAdminStatusD1,
  updateApplicationD1,
  updateComplaintD1,
  upsertAdminWithRbacD1,
  upsertAiKnowledgeD1,
  upsertCategoryD1,
  upsertGreetingD1,
  upsertHeroBannerD1,
  upsertHomepageSectionD1,
  upsertJobD1,
  upsertJobExamD1,
  upsertMediaItemD1,
  upsertOccasionD1,
  upsertOutletD1,
  upsertProductD1,
  upsertSeoSettingsD1,
  upsertSiteSettingsD1,
  type D1DatabaseLike,
} from '../shared/d1Store';
import {
  EXPECTED_FIREBASE_PROJECT_ID as SHARED_EXPECTED_FIREBASE_PROJECT_ID,
  inspectServiceAccountConfig as inspectSharedServiceAccountConfig,
  pemToPkcs8ArrayBuffer,
  verifyWebCryptoServiceAccountKey,
  type ServiceAccountConfig,
} from '../shared/firebaseServiceAccount';

import {
  ALLOWED_MEDIA_MIME_TYPES,
  ALLOWED_RECRUITMENT_MIME_TYPES,
  buildR2MediaPublicUrl,
  buildR2ObjectKey,
  buildRecruitmentR2ObjectKey,
  CATALOG_UPLOAD_PERMISSIONS,
  CATALOG_UPLOAD_STAFF_ROLES,
  DEFAULT_R2_BUCKET_NAME,
  DEFAULT_R2_PUBLIC_DOMAIN,
  deleteObjectFromR2S3,
  extractR2KeyFromInput,
  getObjectFromR2S3,
  headObjectFromR2S3,
  inspectImageBytes,
  inspectR2S3Credentials,
  inspectRecruitmentFileBytes,
  isAllowedMediaFolder,
  MAX_MEDIA_IMAGE_BYTES,
  MAX_RECRUITMENT_DOC_BYTES,
  putObjectToR2S3,
  resolveAllowedApiCorsOrigin,
  validateR2ReadKey,
  validateRecruitmentReadKey,
  type MediaUploadFolder,
} from '../shared/r2Media';
import {
  applyDeleteToR2Envelope,
  applyMergeMissingToR2Envelope,
  applyPatchToR2Envelope,
  applyUpsertToR2Envelope,
  buildR2StoreObjectKey,
  canMutateR2StoreRecord,
  createEmptyR2StoreEnvelope,
  isAllowedR2StoreCollection,
  parseR2StoreEnvelope,
  R2_STORE_COLLECTIONS,
  validateR2StoreId,
  type R2StaffAuthorityContext,
  type R2StoreCollection,
  type R2StoreCollectionEnvelope,
} from '../shared/r2CatalogStore';
import type { PermissionKey } from '../src/types';

interface CloudflareAssetsBinding {
  fetch(request: Request): Promise<Response>;
}

interface R2ObjectBodyBinding {
  body: ReadableStream | null;
  size: number;
  etag?: string;
  httpEtag?: string;
  httpMetadata?: {
    contentType?: string;
    cacheControl?: string;
  };
}

interface R2BucketBinding {
  get(key: string): Promise<R2ObjectBodyBinding | null>;
  head?(key: string): Promise<Omit<R2ObjectBodyBinding, 'body'> | null>;
  put(
    key: string,
    value: ArrayBuffer | ArrayBufferView | string | ReadableStream | null,
    options?: {
      httpMetadata?: {
        contentType?: string;
        cacheControl?: string;
      };
      customMetadata?: Record<string, string>;
    }
  ): Promise<unknown>;
  delete(keys: string | string[]): Promise<void>;
}

interface Env {
  ASSETS: CloudflareAssetsBinding;
  DB?: D1DatabaseLike;
  PRODUCT_IMAGES?: R2BucketBinding;
  GEMINI_API_KEY?: string;
  AI_API_KEY?: string;
  SESSION_SECRET?: string;
  APP_URL?: string;
  FIREBASE_SERVICE_ACCOUNT_JSON?: string;
  R2_ACCOUNT_ID?: string;
  R2_ACCESS_KEY_ID?: string;
  R2_SECRET_ACCESS_KEY?: string;
  R2_BUCKET_NAME?: string;
  R2_PUBLIC_URL?: string;
  VITE_FIREBASE_PROJECT_ID?: string;
  VITE_FIREBASE_API_KEY?: string;
  VITE_FIREBASE_FIRESTORE_DATABASE_ID?: string;
}

const PRIMARY_SUPER_ADMIN_EMAIL = 'homerecipefoods.l@gmail.com';
const LEGACY_PROTECTED_SUPER_ADMIN_EMAIL = 'mdmahmudulhashan0@gmail.com';
const PROTECTED_SUPER_ADMIN_EMAILS = new Set<string>([
  PRIMARY_SUPER_ADMIN_EMAIL,
  LEGACY_PROTECTED_SUPER_ADMIN_EMAIL,
]);
const EXPECTED_FIREBASE_PROJECT_ID = 'homerecipefoods';
const FIREBASE_JWK_URL =
  'https://www.googleapis.com/service_accounts/v1/jwk/securetoken@system.gserviceaccount.com';

const VALID_PERMISSIONS = [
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
  'admin_manage',
  'manager_manage',
] as const;

type StaffRole =
  | 'primary_super_admin'
  | 'super_admin'
  | 'admin'
  | 'manager'
  | 'editor'
  | 'moderator'
  | 'support_agent';

function isSuperAdminRole(role?: string | null): boolean {
  return role === 'primary_super_admin' || role === 'super_admin';
}

const workerD1SchemaByDb = new WeakMap<object, Promise<void>>();

async function ensureWorkerD1Schema(db: D1DatabaseLike): Promise<void> {
  const existing = workerD1SchemaByDb.get(db);
  if (existing) return existing;
  const promise = ensureD1SchemaD1(db).catch((err) => {
    workerD1SchemaByDb.delete(db);
    throw err;
  });
  workerD1SchemaByDb.set(db, promise);
  return promise;
}

const DEFAULT_ROLE_PERMISSIONS: Record<StaffRole, string[]> = {
  primary_super_admin: [...VALID_PERMISSIONS],
  super_admin: [...VALID_PERMISSIONS],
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

const CORS_HEADERS: Record<string, string> = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type, Authorization, X-Chat-Client-Id',
};

function buildScopedCorsHeaders(corsOrigin: string | null): Record<string, string> {
  const headers: Record<string, string> = {
    'Access-Control-Allow-Methods': 'GET, HEAD, POST, PATCH, DELETE, OPTIONS',
    'Access-Control-Allow-Headers':
      'Content-Type, Authorization, X-Chat-Client-Id, X-Upload-Folder, X-Entity-Id, X-File-Name, X-Is-Primary, X-Upload-Kind, X-Application-Code',
    Vary: 'Origin',
  };
  if (corsOrigin) {
    headers['Access-Control-Allow-Origin'] = corsOrigin;
  }
  return headers;
}

function scopedJsonResponse(
  body: unknown,
  status: number,
  corsOrigin: string | null,
  extraHeaders?: Record<string, string>
): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
      ...buildScopedCorsHeaders(corsOrigin),
      ...(extraHeaders || {}),
    },
  });
}

function scopedErrorResponse(
  errorCode: string,
  message: string,
  status: number,
  corsOrigin: string | null,
  extra?: Record<string, unknown>,
  extraHeaders?: Record<string, string>
): Response {
  return scopedJsonResponse(
    {
      success: false,
      ok: false,
      error: errorCode,
      code: errorCode,
      message,
      ...(extra || {}),
    },
    status,
    corsOrigin,
    extraHeaders
  );
}

function jsonResponse(
  body: unknown,
  status = 200,
  extraHeaders?: Record<string, string>
): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
      ...CORS_HEADERS,
      ...(extraHeaders || {}),
    },
  });
}

function errorResponse(
  errorCode: string,
  message: string,
  status = 400,
  extra?: Record<string, unknown>,
  extraHeaders?: Record<string, string>
): Response {
  return jsonResponse(
    {
      success: false,
      ok: false,
      error: errorCode,
      code: errorCode,
      message,
      ...(extra || {}),
    },
    status,
    extraHeaders
  );
}

interface JwkKey {
  kid?: string;
  kty: string;
  alg?: string;
  use?: string;
  n?: string;
  e?: string;
}

let cachedJwks: { keys: JwkKey[]; expiresAt: number } = {
  keys: [],
  expiresAt: 0,
};

async function getFirebaseJwks(forceRefresh = false): Promise<JwkKey[]> {
  const now = Date.now();
  if (!forceRefresh && now < cachedJwks.expiresAt && cachedJwks.keys.length > 0) {
    return cachedJwks.keys;
  }
  const resp = await fetch(FIREBASE_JWK_URL);
  if (!resp.ok) {
    throw new Error('Failed to fetch Google Firebase public JWKs');
  }
  const data = (await resp.json()) as { keys?: JwkKey[] };
  const cacheControl = resp.headers.get('cache-control') || '';
  const maxAgeMatch = cacheControl.match(/max-age=(\d+)/);
  const maxAgeSec = maxAgeMatch ? Number(maxAgeMatch[1]) : 3600;
  cachedJwks = {
    keys: Array.isArray(data.keys) ? data.keys : [],
    expiresAt: now + maxAgeSec * 1000,
  };
  return cachedJwks.keys;
}

function base64UrlToUint8Array(str: string): Uint8Array<ArrayBuffer> {
  const pad = '='.repeat((4 - (str.length % 4)) % 4);
  const b64 = (str + pad).replace(/-/g, '+').replace(/_/g, '/');
  const bin = atob(b64);
  const buffer = new ArrayBuffer(bin.length);
  const bytes = new Uint8Array(buffer);
  for (let i = 0; i < bin.length; i++) {
    bytes[i] = bin.charCodeAt(i);
  }
  return bytes;
}

interface VerifiedFirebaseToken {
  uid: string;
  email: string;
  emailVerified: boolean;
  name: string;
  claimsRole?: string;
  hrfStaffClaim?: boolean;
  staffStatusClaim?: string;
}

async function verifyFirebaseIdTokenWorker(
  idToken: string,
  projectId: string
): Promise<VerifiedFirebaseToken> {
  const parts = idToken.split('.');
  if (parts.length !== 3) {
    throw new Error('Invalid JWT structure');
  }

  const [headerB64, payloadB64, sigB64] = parts;
  const header = JSON.parse(new TextDecoder().decode(base64UrlToUint8Array(headerB64))) as {
    alg?: string;
    kid?: string;
  };
  const payload = JSON.parse(new TextDecoder().decode(base64UrlToUint8Array(payloadB64))) as {
    aud?: string;
    iss?: string;
    sub?: string;
    exp?: number;
    iat?: number;
    email?: string;
    email_verified?: boolean;
    name?: string;
    role?: string;
    hrf_staff?: boolean;
    staff_status?: string;
  };

  if (header.alg !== 'RS256' || !header.kid) {
    throw new Error('Unsupported token algorithm');
  }

  let jwks = await getFirebaseJwks();
  let jwk = jwks.find((k) => k.kid === header.kid);
  if (!jwk) {
    jwks = await getFirebaseJwks(true);
    jwk = jwks.find((k) => k.kid === header.kid);
  }
  if (!jwk) {
    throw new Error('Unknown signing key');
  }

  const cryptoKey = await crypto.subtle.importKey(
    'jwk',
    jwk,
    { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' },
    false,
    ['verify']
  );

  const signingInput = new TextEncoder().encode(`${headerB64}.${payloadB64}`);
  const signature = base64UrlToUint8Array(sigB64);
  const isValidSig = await crypto.subtle.verify(
    'RSASSA-PKCS1-v1_5',
    cryptoKey,
    signature,
    signingInput.buffer as ArrayBuffer
  );
  if (!isValidSig) {
    throw new Error('Invalid token signature');
  }

  const nowSec = Math.floor(Date.now() / 1000);
  if (!payload.exp || payload.exp <= nowSec) {
    throw new Error('Token expired');
  }
  if (!payload.iat || payload.iat > nowSec + 300) {
    throw new Error('Token issued in the future');
  }
  if (projectId) {
    if (
      payload.aud !== projectId ||
      payload.iss !== `https://securetoken.google.com/${projectId}`
    ) {
      throw new Error('Token project mismatch');
    }
  }
  if (!payload.sub || typeof payload.sub !== 'string') {
    throw new Error('Missing subject UID');
  }

  return {
    uid: payload.sub,
    email: typeof payload.email === 'string' ? payload.email.trim().toLowerCase() : '',
    emailVerified: Boolean(payload.email_verified),
    name: typeof payload.name === 'string' ? payload.name : '',
    claimsRole: typeof payload.role === 'string' ? payload.role.trim().toLowerCase() : undefined,
    hrfStaffClaim: payload.hrf_staff === true,
    staffStatusClaim:
      typeof payload.staff_status === 'string' ? payload.staff_status.trim().toLowerCase() : undefined,
  };
}

function getFirebaseRuntimeConfig(env: Env) {
  const useWorkerAppletConfigFirst =
    (firebaseConfig.projectId || '').trim() === EXPECTED_FIREBASE_PROJECT_ID;
  const envWorkerDbId = (env.VITE_FIREBASE_FIRESTORE_DATABASE_ID || '').trim();
  const appletWorkerDbId = (firebaseConfig.firestoreDatabaseId || '').trim();
  return {
    projectId: (
      (useWorkerAppletConfigFirst ? firebaseConfig.projectId : '') ||
      env.VITE_FIREBASE_PROJECT_ID ||
      firebaseConfig.projectId ||
      EXPECTED_FIREBASE_PROJECT_ID
    ).trim(),
    apiKey: (
      (useWorkerAppletConfigFirst ? firebaseConfig.apiKey : '') ||
      env.VITE_FIREBASE_API_KEY ||
      firebaseConfig.apiKey ||
      ''
    ).trim(),
    firestoreDatabaseId: (
      useWorkerAppletConfigFirst && appletWorkerDbId && appletWorkerDbId !== '(default)'
        ? appletWorkerDbId
        : envWorkerDbId && envWorkerDbId !== '(default)'
        ? envWorkerDbId
        : appletWorkerDbId || envWorkerDbId || '(default)'
    ).trim(),
  };
}

let cachedWorkerSaToken: { token: string; expiresAt: number; clientEmail: string } | null = null;

function base64UrlEncodeBytes(bytes: Uint8Array): string {
  let binary = '';
  for (let i = 0; i < bytes.length; i += 1) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
}

function base64UrlEncodeText(text: string): string {
  return base64UrlEncodeBytes(new TextEncoder().encode(text));
}

async function getGoogleAdminAccessTokenWorker(sa: ServiceAccountConfig): Promise<string> {
  const now = Date.now();
  if (
    cachedWorkerSaToken &&
    cachedWorkerSaToken.clientEmail === sa.client_email &&
    now < cachedWorkerSaToken.expiresAt - 60_000
  ) {
    return cachedWorkerSaToken.token;
  }

  const iat = Math.floor(now / 1000);
  const exp = iat + 3600;
  const header = base64UrlEncodeText(JSON.stringify({ alg: 'RS256', typ: 'JWT' }));
  const claimSet = base64UrlEncodeText(
    JSON.stringify({
      iss: sa.client_email,
      scope:
        'https://www.googleapis.com/auth/datastore https://www.googleapis.com/auth/identitytoolkit https://www.googleapis.com/auth/firebase',
      aud: 'https://oauth2.googleapis.com/token',
      iat,
      exp,
    })
  );

  const signingInput = `${header}.${claimSet}`;
  let privateKey: CryptoKey;
  try {
    const pkcs8 = pemToPkcs8ArrayBuffer(sa.private_key);
    privateKey = await crypto.subtle.importKey(
      'pkcs8',
      pkcs8,
      { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' },
      false,
      ['sign']
    );
  } catch {
    throw new Error('Firebase Admin private key initialization failed.');
  }

  const inputBytes = new TextEncoder().encode(signingInput);
  const inputBuffer = new ArrayBuffer(inputBytes.byteLength);
  new Uint8Array(inputBuffer).set(inputBytes);

  const sigBuffer = await crypto.subtle.sign('RSASSA-PKCS1-v1_5', privateKey, inputBuffer);
  const signature = base64UrlEncodeBytes(new Uint8Array(sigBuffer));
  const assertion = `${signingInput}.${signature}`;

  const tokenResp = await fetch('https://oauth2.googleapis.com/token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer',
      assertion,
    }).toString(),
  });

  const tokenJson = (await tokenResp.json()) as {
    access_token?: string;
    expires_in?: number;
  };
  if (!tokenResp.ok || !tokenJson.access_token) {
    throw new Error('Firebase Admin OAuth token initialization failed.');
  }

  cachedWorkerSaToken = {
    token: tokenJson.access_token,
    expiresAt: now + (tokenJson.expires_in || 3600) * 1000,
    clientEmail: sa.client_email,
  };
  return tokenJson.access_token;
}

interface R2StoreStaffVerificationResult extends R2StaffAuthorityContext {
  canManageManagers: boolean;
  adminDocExists: boolean;
  quotaExceeded?: boolean;
  explicitlyDisabled?: boolean;
}

const VALID_STAFF_ROLES_SET = new Set<string>([
  'primary_super_admin',
  'super_admin',
  'admin',
  'manager',
  'editor',
  'moderator',
  'support_agent',
]);

async function resolveUnifiedStaffAuthorityWorker(params: {
  idToken: string;
  callerUid: string;
  callerEmail: string;
  projectId: string;
  firestoreDatabaseId: string;
  claimsRole?: string;
  hrfStaffClaim?: boolean;
  staffStatusClaim?: string;
}): Promise<R2StoreStaffVerificationResult> {
  const emailLower = params.callerEmail.trim().toLowerCase();
  const baseDeny = (quotaExceeded = false): R2StoreStaffVerificationResult => ({
    allowed: false,
    uid: params.callerUid,
    email: emailLower,
    role: 'customer',
    status: 'disabled',
    isPrimarySuperAdmin: false,
    isSuperAdmin: false,
    canManageManagers: false,
    permissions: [],
    hasExplicitPermissions: false,
    source: 'none',
    adminDocExists: false,
    ...(quotaExceeded ? { quotaExceeded: true } : {}),
  });

  try {
    const adminUrl = params.callerUid
      ? `https://firestore.googleapis.com/v1/projects/${encodeURIComponent(
          params.projectId
        )}/databases/${encodeURIComponent(
          params.firestoreDatabaseId
        )}/documents/admins/${encodeURIComponent(params.callerUid)}`
      : '';
    const rbacUrl = `https://firestore.googleapis.com/v1/projects/${encodeURIComponent(
      params.projectId
    )}/databases/${encodeURIComponent(
      params.firestoreDatabaseId
    )}/documents/rbac_roles/${encodeURIComponent(emailLower)}`;

    const [adminResp, rbacResp] = await Promise.all([
      adminUrl
        ? fetch(adminUrl, { headers: { Authorization: `Bearer ${params.idToken}` } })
        : Promise.resolve(null),
      fetch(rbacUrl, { headers: { Authorization: `Bearer ${params.idToken}` } }),
    ]);

    type FirestoreAdminRestDoc = {
      fields?: {
        uid?: { stringValue?: string };
        email?: { stringValue?: string };
        role?: { stringValue?: string };
        active?: { booleanValue?: boolean };
        isActive?: { booleanValue?: boolean };
        isOnline?: { booleanValue?: boolean };
        status?: { stringValue?: string };
        permissions?: { arrayValue?: { values?: Array<{ stringValue?: string }> } };
      };
    };
    type FirestoreRbacRestDoc = {
      fields?: {
        email?: { stringValue?: string };
        role?: { stringValue?: string };
        status?: { stringValue?: string };
        permissions?: { arrayValue?: { values?: Array<{ stringValue?: string }> } };
      };
    };

    let adminData: FirestoreAdminRestDoc | null = null;
    if (adminResp?.ok) {
      adminData = (await adminResp.json()) as FirestoreAdminRestDoc;
    }

    let rbacData: FirestoreRbacRestDoc | null = null;
    if (rbacResp.ok) {
      rbacData = (await rbacResp.json()) as FirestoreRbacRestDoc;
    }

    const adminDocExists = Boolean(adminData);
    if (adminData) {
      const docUid = (adminData.fields?.uid?.stringValue || '').trim();
      const docEmail = (adminData.fields?.email?.stringValue || '').trim().toLowerCase();
      const rawStatus = (adminData.fields?.status?.stringValue || '').trim().toLowerCase();
      const activeFlag = adminData.fields?.active?.booleanValue;
      const isActiveFlag = adminData.fields?.isActive?.booleanValue;
      const explicitlyDisabled =
        (docUid && docUid !== params.callerUid) ||
        (docEmail && docEmail !== emailLower) ||
        activeFlag === false ||
        isActiveFlag === false ||
        rawStatus === 'disabled' ||
        rawStatus === 'suspended' ||
        rawStatus === 'inactive' ||
        rawStatus === 'revoked';
      if (explicitlyDisabled) {
        return { ...baseDeny(false), adminDocExists: true, explicitlyDisabled: true };
      }
    }

    if (rbacData) {
      const docEmail = (rbacData.fields?.email?.stringValue || '').trim().toLowerCase();
      const rawStatus = (rbacData.fields?.status?.stringValue || '').trim().toLowerCase();
      const explicitlyDisabled =
        (docEmail && docEmail !== emailLower) ||
        rawStatus === 'disabled' ||
        rawStatus === 'suspended' ||
        rawStatus === 'inactive' ||
        rawStatus === 'revoked';
      if (explicitlyDisabled) {
        return { ...baseDeny(false), adminDocExists, explicitlyDisabled: true };
      }
    }

    if (adminData) {
      const rawRole = (adminData.fields?.role?.stringValue || '').trim().toLowerCase();
      const rawStatus = (adminData.fields?.status?.stringValue || '').trim().toLowerCase();
      const hasActiveField = Boolean(adminData.fields && 'active' in adminData.fields);
      const hasIsActiveField = Boolean(adminData.fields && 'isActive' in adminData.fields);
      const hasStatusField = Boolean(adminData.fields && 'status' in adminData.fields && rawStatus !== '');
      const explicitlyActive =
        (hasActiveField && adminData.fields?.active?.booleanValue === true) ||
        (hasIsActiveField && adminData.fields?.isActive?.booleanValue === true) ||
        rawStatus === 'active' ||
        (!hasActiveField && !hasIsActiveField && !hasStatusField && adminData.fields?.isOnline?.booleanValue === true);

      const rbacRole = (rbacData?.fields?.role?.stringValue || '').trim().toLowerCase();
      const rbacStatus = (rbacData?.fields?.status?.stringValue || '').trim().toLowerCase();
      const rbacActive = Boolean(rbacData && rbacStatus === 'active' && VALID_STAFF_ROLES_SET.has(rbacRole));

      const effectiveRole = rawRole || rbacRole;
      const isActive = (explicitlyActive && VALID_STAFF_ROLES_SET.has(rawRole)) || rbacActive;

      if (isActive && VALID_STAFF_ROLES_SET.has(effectiveRole)) {
        const hasAdminPerms = Boolean(adminData.fields && 'permissions' in adminData.fields);
        const hasRbacPerms = Boolean(rbacData?.fields && 'permissions' in rbacData.fields);
        const adminPerms = (adminData.fields?.permissions?.arrayValue?.values || [])
          .map((v) => v.stringValue || '')
          .filter(Boolean);
        const rbacPerms = (rbacData?.fields?.permissions?.arrayValue?.values || [])
          .map((v) => v.stringValue || '')
          .filter(Boolean);
        const permissions = Array.from(new Set([...adminPerms, ...rbacPerms]));
        const isSuper = isSuperAdminRole(effectiveRole);
        const canManageManagers = isSuper || permissions.includes('manager_manage');
        return {
          allowed: true,
          uid: params.callerUid,
          email: emailLower,
          role: effectiveRole,
          status: 'active',
          isPrimarySuperAdmin: isSuper && emailLower === PRIMARY_SUPER_ADMIN_EMAIL,
          isSuperAdmin: isSuper,
          canManageManagers,
          permissions,
          hasExplicitPermissions: hasAdminPerms || hasRbacPerms,
          source: explicitlyActive && VALID_STAFF_ROLES_SET.has(rawRole) ? 'admins' : 'rbac_roles',
          adminDocExists: true,
        };
      }
    }

    if (rbacData) {
      const rbacRole = (rbacData.fields?.role?.stringValue || '').trim().toLowerCase();
      const rbacStatus = (rbacData.fields?.status?.stringValue || '').trim().toLowerCase();
      const hasExplicitPermissions = Boolean(rbacData.fields && 'permissions' in rbacData.fields);
      const permissions = (rbacData.fields?.permissions?.arrayValue?.values || [])
        .map((v) => v.stringValue || '')
        .filter(Boolean);
      const isActive = rbacStatus === 'active' && VALID_STAFF_ROLES_SET.has(rbacRole);
      if (isActive) {
        const isSuper = isSuperAdminRole(rbacRole);
        const canManageManagers = isSuper || permissions.includes('manager_manage');
        return {
          allowed: true,
          uid: params.callerUid,
          email: emailLower,
          role: rbacRole,
          status: 'active',
          isPrimarySuperAdmin: isSuper && emailLower === PRIMARY_SUPER_ADMIN_EMAIL,
          isSuperAdmin: isSuper,
          canManageManagers,
          permissions,
          hasExplicitPermissions,
          source: 'rbac_roles',
          adminDocExists,
        };
      }
    }

    const hitQuota =
      (adminResp && (adminResp.status === 429 || adminResp.status === 503)) ||
      rbacResp.status === 429 ||
      rbacResp.status === 503;

    if (hitQuota) {
      if (
        params.hrfStaffClaim === true &&
        params.staffStatusClaim === 'active' &&
        params.claimsRole &&
        VALID_STAFF_ROLES_SET.has(params.claimsRole)
      ) {
        const isSuper = isSuperAdminRole(params.claimsRole);
        return {
          allowed: true,
          uid: params.callerUid,
          email: emailLower,
          role: params.claimsRole,
          status: 'active',
          isPrimarySuperAdmin: isSuper && emailLower === PRIMARY_SUPER_ADMIN_EMAIL,
          isSuperAdmin: isSuper,
          canManageManagers: isSuper,
          permissions: [],
          hasExplicitPermissions: false,
          source: 'claims',
          adminDocExists: false,
        };
      }
      return baseDeny(true);
    }

    return { ...baseDeny(false), adminDocExists };
  } catch {
    return baseDeny(false);
  }
}

async function verifyCallerStaffAuthorityWorker(
  idToken: string,
  callerEmail: string,
  projectId: string,
  firestoreDatabaseId: string,
  callerUid = ''
): Promise<{
  allowed: boolean;
  isPrimarySuperAdmin: boolean;
  isSuperAdmin: boolean;
  canManageManagers: boolean;
  role: string;
  status: string;
  permissions: string[];
  adminDocExists: boolean;
  explicitlyDisabled?: boolean;
}> {
  const resolved = await resolveUnifiedStaffAuthorityWorker({
    idToken,
    callerUid,
    callerEmail,
    projectId,
    firestoreDatabaseId,
  });
  return {
    allowed: resolved.allowed && (resolved.isSuperAdmin || resolved.canManageManagers),
    isPrimarySuperAdmin: resolved.isPrimarySuperAdmin,
    isSuperAdmin: resolved.isSuperAdmin,
    canManageManagers: resolved.canManageManagers,
    role: resolved.role,
    status: resolved.status,
    permissions: resolved.permissions,
    adminDocExists: resolved.adminDocExists,
    explicitlyDisabled: resolved.explicitlyDisabled,
  };
}


async function syncFirebaseStaffCustomClaimsWorker(params: {
  adminToken: string;
  projectId: string;
  uid: string;
  role: string;
  status: string;
}): Promise<boolean> {
  if (!params.uid) return false;
  const isCatalogStaff =
    params.status === 'active' &&
    ['primary_super_admin', 'super_admin', 'admin', 'manager', 'editor'].includes(params.role);
  try {
    const resp = await fetch(
      `https://identitytoolkit.googleapis.com/v1/projects/${encodeURIComponent(
        params.projectId
      )}/accounts:update`,
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${params.adminToken}`,
        },
        body: JSON.stringify({
          localId: params.uid,
          customAttributes: JSON.stringify({
            hrf_staff: isCatalogStaff,
            role: params.role,
            staff_status: params.status,
          }),
        }),
      }
    );
    return resp.ok;
  } catch {
    return false;
  }
}

function mapIdentityToolkitErrorWorker(rawCode: string): {
  status: number;
  code: string;
  message: string;
} {
  const code = (rawCode || 'AUTH_ERROR').trim();
  if (code.includes('EMAIL_EXISTS') || code.includes('DUPLICATE_EMAIL')) {
    return {
      status: 409,
      code: 'EMAIL_EXISTS',
      message: 'এই email দিয়ে ইতিমধ্যে একটি account রয়েছে।',
    };
  }
  if (code.includes('INVALID_EMAIL')) {
    return {
      status: 400,
      code: 'INVALID_EMAIL',
      message: 'Please enter a valid email address.',
    };
  }
  if (code.includes('OPERATION_NOT_ALLOWED')) {
    return {
      status: 400,
      code: 'OPERATION_NOT_ALLOWED',
      message:
        'Email/Password sign-in is disabled in Firebase Authentication. Enable it under Firebase Console → Authentication → Sign-in method.',
    };
  }
  if (code.includes('WEAK_PASSWORD')) {
    return {
      status: 400,
      code: 'WEAK_PASSWORD',
      message: 'Password must be at least 8 characters.',
    };
  }
  if (code.includes('USER_NOT_FOUND')) {
    return {
      status: 404,
      code: 'USER_NOT_FOUND',
      message: 'No Firebase Auth user found for this account.',
    };
  }
  return {
    status: 400,
    code,
    message: `Firebase Auth request failed (${code}).`,
  };
}

function toFirestoreStringArray(items: string[]) {
  return items.length > 0
    ? { arrayValue: { values: items.map((s) => ({ stringValue: s })) } }
    : { arrayValue: {} };
}

function generateManagerId(): string {
  const year = new Date().getFullYear();
  const chars = '23456789ABCDEFGHJKLMNPQRSTUVWXYZ';
  const rand = new Uint8Array(4);
  crypto.getRandomValues(rand);
  let suffix = '';
  for (let i = 0; i < 4; i += 1) {
    suffix += chars[rand[i] % chars.length];
  }
  return `MGR-${year}-${suffix}`;
}

async function firestoreDocExistsWorker(
  adminToken: string,
  projectId: string,
  databaseId: string,
  collectionName: string,
  docId: string
): Promise<boolean> {
  const url = `https://firestore.googleapis.com/v1/projects/${encodeURIComponent(
    projectId
  )}/databases/${encodeURIComponent(databaseId)}/documents/${encodeURIComponent(
    collectionName
  )}/${encodeURIComponent(docId)}`;
  const resp = await fetch(url, {
    headers: { Authorization: `Bearer ${adminToken}` },
  });
  return resp.ok;
}

async function managerIdExistsWorker(
  adminToken: string,
  projectId: string,
  databaseId: string,
  managerId: string
): Promise<boolean> {
  if (!managerId) return false;
  const queryUrl = `https://firestore.googleapis.com/v1/projects/${encodeURIComponent(
    projectId
  )}/databases/${encodeURIComponent(databaseId)}/documents:runQuery`;
  try {
    const resp = await fetch(queryUrl, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${adminToken}`,
      },
      body: JSON.stringify({
        structuredQuery: {
          from: [{ collectionId: 'rbac_roles' }],
          where: {
            fieldFilter: {
              field: { fieldPath: 'managerId' },
              op: 'EQUAL',
              value: { stringValue: managerId },
            },
          },
          limit: 1,
        },
      }),
    });
    if (!resp.ok) return false;
    const rows = (await resp.json()) as Array<{ document?: unknown }>;
    return Array.isArray(rows) && rows.some((r) => Boolean(r.document));
  } catch {
    return false;
  }
}

async function lookupFirebaseAuthUserByEmailWorker(params: {
  adminToken: string;
  projectId: string;
  email: string;
}): Promise<{ ok: true; uid: string; email: string; emailVerified: boolean } | { ok: false; code: string; message: string; status: number }> {
  const resp = await fetch(
    `https://identitytoolkit.googleapis.com/v1/projects/${encodeURIComponent(
      params.projectId
    )}/accounts:lookup`,
    {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${params.adminToken}`,
      },
      body: JSON.stringify({ email: [params.email] }),
    }
  );
  if (!resp.ok) {
    return {
      ok: false,
      code: 'AUTH_LOOKUP_FAILED',
      message: 'Failed to look up Firebase Authentication account.',
      status: 502,
    };
  }
  const data = (await resp.json()) as {
    users?: Array<{ localId?: string; email?: string; emailVerified?: boolean }>;
  };
  const found = Array.isArray(data.users) ? data.users[0] : undefined;
  if (!found?.localId) {
    return {
      ok: false,
      code: 'USER_NOT_FOUND',
      message:
        'No Firebase Authentication account exists for this email. Use "Create New Auth User" to create their account first.',
      status: 404,
    };
  }
  return {
    ok: true,
    uid: found.localId,
    email: (found.email || params.email).trim().toLowerCase(),
    emailVerified: Boolean(found.emailVerified),
  };
}

async function commitStaffProfileFirestoreWorker(params: {
  adminToken: string;
  projectId: string;
  databaseId: string;
  uid: string;
  email: string;
  name: string;
  phone: string;
  username: string;
  role: StaffRole;
  status: 'active' | 'suspended' | 'disabled';
  permissions: string[];
  managerId: string;
  managerTitle: string;
  creatorEmail: string;
  existingUserDoc?: boolean;
}): Promise<{ ok: true } | { ok: false; message: string }> {
  const basePath = `projects/${params.projectId}/databases/${params.databaseId}/documents`;
  const isActive = params.status === 'active';

  const rbacFields: Record<string, unknown> = {
    email: { stringValue: params.email },
    uid: { stringValue: params.uid },
    username: { stringValue: params.username },
    name: { stringValue: params.name },
    displayName: { stringValue: params.name },
    phone: { stringValue: params.phone },
    permissions: toFirestoreStringArray(params.permissions),
    role: { stringValue: params.role },
    status: { stringValue: params.status },
    addedByEmail: { stringValue: params.creatorEmail },
    createdBy: { stringValue: params.creatorEmail },
  };
  if (params.role === 'manager') {
    rbacFields.managerId = { stringValue: params.managerId };
    rbacFields.managerTitle = { stringValue: params.managerTitle || 'Store Manager' };
  }

  const adminFields: Record<string, unknown> = {
    uid: { stringValue: params.uid },
    email: { stringValue: params.email },
    username: { stringValue: params.username },
    name: { stringValue: params.name },
    display_name: { stringValue: params.name },
    phone: { stringValue: params.phone },
    permissions: toFirestoreStringArray(params.permissions),
    role: { stringValue: params.role },
    active: { booleanValue: isActive },
    isActive: { booleanValue: isActive },
    status: { stringValue: params.status },
    created_by: { stringValue: params.creatorEmail },
  };
  if (params.role === 'manager') {
    adminFields.manager_id = { stringValue: params.managerId };
    adminFields.manager_title = { stringValue: params.managerTitle || 'Store Manager' };
  }

  const userFields: Record<string, unknown> = {
    uid: { stringValue: params.uid },
    email: { stringValue: params.email },
    name: { stringValue: params.name },
    displayName: { stringValue: params.name },
    ...(params.existingUserDoc ? {} : { photoUrl: { stringValue: '' } }),
    phone: { stringValue: params.phone },
    permissions: toFirestoreStringArray(params.permissions),
    role: { stringValue: params.role },
    status: { stringValue: params.status },
    createdBy: { stringValue: params.creatorEmail },
    ...(params.role === 'manager' ? { managerId: { stringValue: params.managerId } } : {}),
  };

  const userWrite: Record<string, unknown> = {
    update: {
      name: `${basePath}/users/${params.uid}`,
      fields: userFields,
    },
    ...(params.existingUserDoc
      ? {
          updateMask: {
            fieldPaths: Object.keys(userFields),
          },
          updateTransforms: [
            { fieldPath: 'updatedAt', setToServerValue: 'REQUEST_TIME' },
          ],
        }
      : {
          updateTransforms: [
            { fieldPath: 'createdAt', setToServerValue: 'REQUEST_TIME' },
            { fieldPath: 'updatedAt', setToServerValue: 'REQUEST_TIME' },
            { fieldPath: 'lastLoginAt', setToServerValue: 'REQUEST_TIME' },
          ],
        }),
  };

  const writes: Array<Record<string, unknown>> = [
    {
      update: {
        name: `${basePath}/rbac_roles/${params.email}`,
        fields: rbacFields,
      },
      updateTransforms: [
        { fieldPath: 'createdAt', setToServerValue: 'REQUEST_TIME' },
        { fieldPath: 'updatedAt', setToServerValue: 'REQUEST_TIME' },
      ],
    },
    {
      update: {
        name: `${basePath}/admins/${params.uid}`,
        fields: adminFields,
      },
      updateTransforms: [
        { fieldPath: 'created_at', setToServerValue: 'REQUEST_TIME' },
        { fieldPath: 'updated_at', setToServerValue: 'REQUEST_TIME' },
      ],
    },
    userWrite,
  ];

  if (params.username) {
    writes.push({
      update: {
        name: `${basePath}/admin_usernames/${params.username}`,
        fields: {
          username: { stringValue: params.username },
          email: { stringValue: params.email },
          active: { booleanValue: isActive },
        },
      },
      updateTransforms: [{ fieldPath: 'updatedAt', setToServerValue: 'REQUEST_TIME' }],
    });
  }

  const commitUrl = `https://firestore.googleapis.com/v1/projects/${encodeURIComponent(
    params.projectId
  )}/databases/${encodeURIComponent(params.databaseId)}/documents:commit`;

  const resp = await fetch(commitUrl, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${params.adminToken}`,
    },
    body: JSON.stringify({ writes }),
  });

  if (!resp.ok) {
    let reason = `Firestore commit failed (${resp.status})`;
    try {
      const errJson = (await resp.json()) as { error?: { message?: string } };
      if (errJson.error?.message) {
        reason = errJson.error.message;
      }
    } catch {
      // Ignore parse failure
    }
    return { ok: false, message: reason };
  }

  return { ok: true };
}

async function rollbackCreatedAuthUserWorker(
  adminToken: string,
  targetProject: string,
  uidToDelete: string
): Promise<boolean> {
  if (!uidToDelete) return false;
  try {
    const delResp = await fetch(
      `https://identitytoolkit.googleapis.com/v1/projects/${encodeURIComponent(
        targetProject
      )}/accounts:delete`,
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${adminToken}`,
        },
        body: JSON.stringify({ localId: uidToDelete }),
      }
    );
    return delResp.ok;
  } catch {
    return false;
  }
}

async function buildSelectiveAiPayloadWorker(
  env: Env,
  payload: AiChatRequestBody
): Promise<AiChatRequestBody> {
  const cleanMessage =
    typeof payload.message === 'string' ? payload.message.trim().slice(0, 1500) : '';
  const history = Array.isArray(payload.history)
    ? (payload.history as Array<{ role?: string; text?: string }>)
    : undefined;

  if (!cleanMessage) {
    return payload;
  }

  // 1. Prefer Cloudflare D1 selective query (fastest, lowest token cost, strictly non-PII)
  if (env.DB) {
    try {
      await ensureWorkerD1Schema(env.DB);
      const d1Selection = await selectAiContextFromD1({
        db: env.DB,
        query: cleanMessage,
        history,
      });
      if (
        (d1Selection.context.products && d1Selection.context.products.length > 0) ||
        (d1Selection.context.categories && d1Selection.context.categories.length > 0) ||
        (d1Selection.context.outlets && d1Selection.context.outlets.length > 0)
      ) {
        return {
          ...payload,
          catalogContext: d1Selection.context,
          aiConfig: {
            ...d1Selection.aiConfig,
            ...(payload.aiConfig || {}),
          },
        };
      }
    } catch {
      // Fall through to R2 envelope selection
    }
  }

  // 2. Fallback to R2 store-data envelopes (products/categories/showrooms/ai_knowledge/site_settings)
  try {
    const [prodRes, catRes, outRes, knowRes, setRes] = await Promise.all([
      readR2StoreEnvelopeWorker(env, 'products'),
      readR2StoreEnvelopeWorker(env, 'categories'),
      readR2StoreEnvelopeWorker(env, 'showrooms'),
      readR2StoreEnvelopeWorker(env, 'ai_knowledge'),
      readR2StoreEnvelopeWorker(env, 'site_settings'),
    ]);

    const r2Products = prodRes.ok ? Object.values(prodRes.envelope.items) : [];
    const r2Categories = catRes.ok ? Object.values(catRes.envelope.items) : [];
    const r2Outlets = outRes.ok ? Object.values(outRes.envelope.items) : [];
    const r2Knowledge = knowRes.ok ? Object.values(knowRes.envelope.items) : [];
    const r2Settings = setRes.ok ? Object.values(setRes.envelope.items)[0] || null : null;

    if (r2Products.length > 0 || r2Categories.length > 0 || r2Outlets.length > 0) {
      const selective = selectAiContextFromRecords({
        query: cleanMessage,
        history,
        products: r2Products,
        categories: r2Categories,
        outlets: r2Outlets,
        knowledge: r2Knowledge,
        siteSettings: r2Settings,
      });
      return {
        ...payload,
        catalogContext: selective,
        aiConfig: {
          ...(r2Settings
            ? {
                aiSupportEnabled: r2Settings.aiSupportEnabled !== false,
                aiAssistantName:
                  typeof r2Settings.aiAssistantName === 'string'
                    ? r2Settings.aiAssistantName
                    : undefined,
                aiFallbackMessage:
                  typeof r2Settings.aiFallbackMessage === 'string'
                    ? r2Settings.aiFallbackMessage
                    : undefined,
                aiCustomInstructions:
                  typeof r2Settings.aiCustomInstructions === 'string'
                    ? r2Settings.aiCustomInstructions
                    : undefined,
              }
            : {}),
          ...(payload.aiConfig || {}),
        },
      };
    }
  } catch {
    // Fall through to selective reduction of client context if any
  }

  // 3. Last resort: if client sent catalogContext, still narrow it down to selective matching records
  if (payload.catalogContext && typeof payload.catalogContext === 'object') {
    const raw = payload.catalogContext as Record<string, unknown>;
    const clientProducts = Array.isArray(raw.products)
      ? (raw.products as Record<string, unknown>[])
      : [];
    const clientCategories = Array.isArray(raw.categories)
      ? (raw.categories as Record<string, unknown>[])
      : [];
    const clientOutlets = Array.isArray(raw.showrooms || raw.outlets)
      ? ((raw.showrooms || raw.outlets) as Record<string, unknown>[])
      : [];
    const clientKnowledge = Array.isArray(raw.knowledgeBase)
      ? (raw.knowledgeBase as Record<string, unknown>[])
      : [];

    if (clientProducts.length > 0 || clientCategories.length > 0 || clientOutlets.length > 0) {
      const selective = selectAiContextFromRecords({
        query: cleanMessage,
        history,
        products: clientProducts,
        categories: clientCategories,
        outlets: clientOutlets,
        knowledge: clientKnowledge,
        siteSettings: raw,
      });
      return {
        ...payload,
        catalogContext: selective,
      };
    }
  }

  return payload;
}

async function handleAiChat(
  request: Request,
  env: Env,
  url: URL,
  corsOrigin: string | null
): Promise<Response> {
  let payload: AiChatRequestBody & { stream?: boolean };
  try {
    const parsed = await request.json();
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return scopedErrorResponse('INVALID_REQUEST', 'Request body must be a JSON object.', 400, corsOrigin);
    }
    payload = parsed as AiChatRequestBody & { stream?: boolean };
  } catch {
    return scopedErrorResponse('INVALID_REQUEST', 'Invalid JSON request payload.', 400, corsOrigin);
  }

  const clientIp =
    request.headers.get('cf-connecting-ip')?.trim() ||
    request.headers.get('x-forwarded-for')?.split(',')[0]?.trim() ||
    'worker-ip';
  const headerClientId = request.headers.get('x-chat-client-id')?.trim() || '';
  const rateLimitKey = headerClientId ? `${clientIp}:${headerClientId}` : clientIp;

  const slot = acquireAiRateLimitSlot(rateLimitKey);
  if (slot.allowed === false) {
    return scopedErrorResponse(
      slot.code,
      slot.message,
      slot.status,
      corsOrigin,
      {
        upstreamStatus: 429,
        retryAfterSec: slot.retryAfterSec,
        reason: slot.reason,
      },
      { 'Retry-After': String(slot.retryAfterSec) }
    );
  }

  const wantsStream =
    url.searchParams.get('stream') === '1' ||
    payload.stream === true ||
    (request.headers.get('accept') || '').includes('text/event-stream');
  const apiKey = env.GEMINI_API_KEY || env.AI_API_KEY;

  try {
    const selectivePayload = await buildSelectiveAiPayloadWorker(env, payload);

    if (wantsStream) {
      const streamInit = await streamAiChatRequest(selectivePayload, apiKey);
      if ('disabled' in streamInit && streamInit.disabled) {
        return scopedJsonResponse(
          { success: true, ok: true, reply: streamInit.reply, disabled: true },
          200,
          corsOrigin
        );
      }
      if (!streamInit.ok) {
        const retryHeaders =
          streamInit.status === 429
            ? { 'Retry-After': String(streamInit.retryAfterSec ?? 10) }
            : undefined;
        return scopedErrorResponse(
          streamInit.code,
          streamInit.message,
          streamInit.status,
          corsOrigin,
          {
            ...(streamInit.upstreamStatus ? { upstreamStatus: streamInit.upstreamStatus } : {}),
            ...(streamInit.retryAfterSec ? { retryAfterSec: streamInit.retryAfterSec } : {}),
          },
          retryHeaders
        );
      }

      if (!('stream' in streamInit)) {
        return scopedJsonResponse(
          { reply: streamInit.reply, disabled: true, stream: false },
          200,
          corsOrigin
        );
      }

      return new Response(streamInit.stream, {
        status: 200,
        headers: {
          'Content-Type': 'text/event-stream; charset=utf-8',
          'Cache-Control': 'no-cache, no-transform',
          ...buildScopedCorsHeaders(corsOrigin),
        },
      });
    }

    const result = await processAiChatRequest(selectivePayload, apiKey);
    if (!result.ok) {
      const retryHeaders =
        result.status === 429
          ? { 'Retry-After': String(result.retryAfterSec ?? 10) }
          : undefined;
      return scopedErrorResponse(
        result.code,
        result.message,
        result.status,
        corsOrigin,
        {
          ...(result.upstreamStatus ? { upstreamStatus: result.upstreamStatus } : {}),
          ...(result.retryAfterSec ? { retryAfterSec: result.retryAfterSec } : {}),
        },
        retryHeaders
      );
    }
    return scopedJsonResponse(
      {
        success: true,
        ok: true,
        reply: result.reply,
        ...(result.disabled ? { disabled: true } : {}),
      },
      200,
      corsOrigin
    );
  } catch {
    return scopedErrorResponse(
      'worker_internal_error',
      'Unexpected server error while processing AI Assistant request.',
      500,
      corsOrigin
    );
  } finally {
    slot.release();
  }
}

async function handleSessionInit(
  request: Request,
  env: Env,
  corsOrigin: string | null
): Promise<Response> {
  try {
    const authHeader = request.headers.get('authorization') || '';
    const token = authHeader.startsWith('Bearer ') ? authHeader.slice(7).trim() : '';

    // Allow D1 cookie sessions to resolve session-init cleanly without Firebase Bearer token
    if (!token) {
      if (env.DB && env.SESSION_SECRET) {
        const d1Session = await (async () => {
          await ensureWorkerD1Schema(env.DB!);
          return authenticateSessionCookieD1({
            db: env.DB!,
            cookieHeader: request.headers.get('cookie'),
            sessionSecret: env.SESSION_SECRET!,
          });
        })().catch(() => null);
        if (d1Session) {
          const { projectId } = getFirebaseRuntimeConfig(env);
          const saCheck = inspectSharedServiceAccountConfig(
            env.FIREBASE_SERVICE_ACCOUNT_JSON,
            SHARED_EXPECTED_FIREBASE_PROJECT_ID || projectId
          );
          return scopedJsonResponse(
            {
              success: true,
              ok: true,
              verified: true,
              uid: d1Session.identity.uid,
              email: d1Session.identity.email,
              username: d1Session.identity.username,
              displayName: d1Session.identity.displayName,
              isPrimarySuperAdmin: d1Session.identity.isPrimarySuperAdmin,
              authorizedSuperAdmin: d1Session.identity.isSuperAdmin,
              adminDocExists: true,
              adminDocCreated: false,
              adminDocPath: `admins/${d1Session.identity.uid}`,
              adminRole: d1Session.identity.role,
              permissions: d1Session.identity.permissions,
              hasAdminCredentials: true,
              firebaseAdminReady: saCheck.ok,
              d1Ready: true,
              claimsSynced: false,
              serviceAccountStatus: saCheck.ok ? 'Ready' : 'd1_only_ready',
              serviceAccountMessage: saCheck.ok
                ? 'Admin SDK + Cloudflare D1 Session: Ready'
                : 'Cloudflare D1 Session Active (Firebase Admin SDK optional)',
              authMode: 'cloudflare_d1',
              role: d1Session.identity.role,
            },
            200,
            corsOrigin
          );
        }
      }
      return scopedErrorResponse('UNAUTHORIZED', 'Missing Bearer token or active session.', 401, corsOrigin);
    }

    const { projectId, firestoreDatabaseId } = getFirebaseRuntimeConfig(env);
    const decoded = await verifyFirebaseIdTokenWorker(token, projectId);
    if (!decoded.email || !decoded.emailVerified) {
      return scopedJsonResponse(
        {
          success: false,
          verified: false,
          authorizedSuperAdmin: false,
          role: 'customer',
        },
        403,
        corsOrigin
      );
    }

    let authority = await verifyCallerStaffAuthorityWorker(
      token,
      decoded.email,
      projectId,
      firestoreDatabaseId,
      decoded.uid
    );

    // If Firestore lacks active staff records (and did not explicitly disable the account),
    // fall back to Cloudflare D1 staff registry so D1-created managers/editors also receive session & cookies.
    if (
      env.DB &&
      authority.status !== 'active' &&
      !authority.explicitlyDisabled
    ) {
      try {
        await ensureWorkerD1Schema(env.DB);
        const d1Staff = await getActiveStaffFromD1(env.DB, {
          uid: decoded.uid,
          email: decoded.email,
        });
        if (d1Staff) {
          authority = {
            allowed: d1Staff.isSuperAdmin || d1Staff.canManageManagers,
            isPrimarySuperAdmin: d1Staff.isPrimarySuperAdmin,
            isSuperAdmin: d1Staff.isSuperAdmin,
            canManageManagers: d1Staff.canManageManagers,
            role: d1Staff.role,
            status: 'active',
            permissions: d1Staff.permissions,
            adminDocExists: authority.adminDocExists,
            explicitlyDisabled: false,
          };
        }
      } catch {
        // Non-blocking D1 lookup
      }
    }

    const saCheck = inspectSharedServiceAccountConfig(
      env.FIREBASE_SERVICE_ACCOUNT_JSON,
      SHARED_EXPECTED_FIREBASE_PROJECT_ID || projectId
    );
    let cryptoInitialized = saCheck.ok;
    if (saCheck.ok) {
      cryptoInitialized = await verifyWebCryptoServiceAccountKey(saCheck.config.private_key);
    }

    const serviceAccountStatus = !saCheck.ok
      ? env.DB
        ? 'd1_ready'
        : saCheck.diagnosticStatus
      : cryptoInitialized
      ? 'Ready'
      : 'initialization_error';

    const serviceAccountMessage = !saCheck.ok
      ? env.DB
        ? 'Cloudflare D1 Auth + Storage Active'
        : saCheck.message
      : cryptoInitialized
      ? 'Admin SDK Status: Ready'
      : 'Firebase Admin private key could not be initialized by Cloudflare Worker WebCrypto.';

    let adminDocExists = authority.adminDocExists;
    let adminDocCreated = false;
    const adminDocPath = `admins/${decoded.uid}`;

    let adminToken: string | null = null;
    if (saCheck.ok && cryptoInitialized) {
      try {
        adminToken = await getGoogleAdminAccessTokenWorker(saCheck.config);
      } catch {
        adminToken = null;
      }
    }

    // Server-side Admin SDK check & one-time missing primary super admin bootstrap ONLY if missing
    if (
      adminToken &&
      !adminDocExists &&
      decoded.email.trim().toLowerCase() === PRIMARY_SUPER_ADMIN_EMAIL &&
      decoded.emailVerified
    ) {
      try {
        const targetProject = saCheck.ok ? saCheck.config.project_id : projectId;
        const adminGetUrl = `https://firestore.googleapis.com/v1/projects/${encodeURIComponent(
          targetProject
        )}/databases/${encodeURIComponent(
          firestoreDatabaseId
        )}/documents/admins/${encodeURIComponent(decoded.uid)}`;
        const existingCheck = await fetch(adminGetUrl, {
          headers: { Authorization: `Bearer ${adminToken}` },
        });
        if (existingCheck.ok) {
          adminDocExists = true;
        } else if (existingCheck.status === 404) {
          const nowIso = new Date().toISOString();
          const createUrl = `https://firestore.googleapis.com/v1/projects/${encodeURIComponent(
            targetProject
          )}/databases/${encodeURIComponent(
            firestoreDatabaseId
          )}/documents/admins?documentId=${encodeURIComponent(decoded.uid)}`;
          const createResp = await fetch(createUrl, {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              Authorization: `Bearer ${adminToken}`,
            },
            body: JSON.stringify({
              fields: {
                uid: { stringValue: decoded.uid },
                email: { stringValue: decoded.email.trim().toLowerCase() },
                username: { stringValue: '' },
                display_name: {
                  stringValue:
                    decoded.name || 'Home Recipe Foods (Primary Super Admin)',
                },
                role: { stringValue: 'primary_super_admin' },
                active: { booleanValue: true },
                isActive: { booleanValue: true },
                status: { stringValue: 'active' },
                permissions: {
                  arrayValue: {
                    values: VALID_PERMISSIONS.map((p) => ({ stringValue: p })),
                  },
                },
                created_by: { stringValue: 'server-session-init' },
                created_at: { timestampValue: nowIso },
                updated_at: { timestampValue: nowIso },
                last_login_at: { timestampValue: nowIso },
              },
            }),
          });
          if (createResp.ok) {
            adminDocCreated = true;
            adminDocExists = true;
            authority = await verifyCallerStaffAuthorityWorker(
              token,
              decoded.email,
              projectId,
              firestoreDatabaseId,
              decoded.uid
            );
          }
        }
      } catch {
        // Non-blocking bootstrap attempt
      }
    }

    // Backfill admins/{uid} for pre-authorized active staff (from fallback rbac_roles/{email})
    if (
      adminToken &&
      saCheck.ok &&
      !adminDocExists &&
      authority.status === 'active' &&
      [
        'primary_super_admin',
        'super_admin',
        'admin',
        'manager',
        'editor',
        'moderator',
        'support_agent',
      ].includes(authority.role)
    ) {
      try {
        const targetProject = saCheck.config.project_id;
        const emailLower = decoded.email.trim().toLowerCase();
        const rbacUrl = `https://firestore.googleapis.com/v1/projects/${encodeURIComponent(
          targetProject
        )}/databases/${encodeURIComponent(
          firestoreDatabaseId
        )}/documents/rbac_roles/${encodeURIComponent(emailLower)}`;
        const rbacResp = await fetch(rbacUrl, {
          headers: { Authorization: `Bearer ${adminToken}` },
        });
        if (rbacResp.ok) {
          const rbacDoc = (await rbacResp.json()) as {
            fields?: {
              username?: { stringValue?: string };
              displayName?: { stringValue?: string };
              name?: { stringValue?: string };
              phone?: { stringValue?: string };
              managerId?: { stringValue?: string };
              managerTitle?: { stringValue?: string };
              createdBy?: { stringValue?: string };
              permissions?: { arrayValue?: { values?: Array<{ stringValue?: string }> } };
            };
          };
          const f = rbacDoc.fields || {};
          const perms = (f.permissions?.arrayValue?.values || [])
            .map((v) => v.stringValue || '')
            .filter(Boolean);
          const nowIso = new Date().toISOString();
          const backfillFields: Record<string, unknown> = {
            uid: { stringValue: decoded.uid },
            email: { stringValue: emailLower },
            username: { stringValue: f.username?.stringValue || '' },
            name: { stringValue: f.name?.stringValue || f.displayName?.stringValue || decoded.name || emailLower },
            display_name: { stringValue: f.displayName?.stringValue || decoded.name || emailLower },
            phone: { stringValue: f.phone?.stringValue || '' },
            permissions: toFirestoreStringArray(
              perms.length > 0 ? perms : DEFAULT_ROLE_PERMISSIONS[authority.role as StaffRole] || []
            ),
            role: { stringValue: authority.role },
            active: { booleanValue: true },
            isActive: { booleanValue: true },
            status: { stringValue: 'active' },
            created_by: { stringValue: f.createdBy?.stringValue || 'server-session-init' },
            created_at: { timestampValue: nowIso },
            updated_at: { timestampValue: nowIso },
            last_login_at: { timestampValue: nowIso },
          };
          if (authority.role === 'manager' && f.managerId?.stringValue) {
            backfillFields.manager_id = { stringValue: f.managerId.stringValue };
            backfillFields.manager_title = { stringValue: f.managerTitle?.stringValue || 'Store Manager' };
          }
          const createAdminUrl = `https://firestore.googleapis.com/v1/projects/${encodeURIComponent(
            targetProject
          )}/databases/${encodeURIComponent(
            firestoreDatabaseId
          )}/documents/admins?documentId=${encodeURIComponent(decoded.uid)}`;
          const backfillResp = await fetch(createAdminUrl, {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              Authorization: `Bearer ${adminToken}`,
            },
            body: JSON.stringify({ fields: backfillFields }),
          });
          if (backfillResp.ok) {
            adminDocCreated = true;
            adminDocExists = true;
            await fetch(`${rbacUrl}?updateMask.fieldPaths=uid&updateMask.fieldPaths=updatedAt`, {
              method: 'PATCH',
              headers: {
                'Content-Type': 'application/json',
                Authorization: `Bearer ${adminToken}`,
              },
              body: JSON.stringify({
                fields: {
                  uid: { stringValue: decoded.uid },
                  updatedAt: { timestampValue: nowIso },
                },
              }),
            }).catch(() => {});
          }
        }
      } catch {
        // Non-blocking backfill
      }
    }

    let claimsSynced = false;
    if (
      adminToken &&
      saCheck.ok &&
      authority.status === 'active' &&
      ['primary_super_admin', 'super_admin', 'admin', 'manager', 'editor', 'moderator', 'support_agent'].includes(
        authority.role
      )
    ) {
      try {
        claimsSynced = await syncFirebaseStaffCustomClaimsWorker({
          adminToken,
          projectId: saCheck.config.project_id,
          uid: decoded.uid,
          role: authority.role,
          status: authority.status,
        });
      } catch {
        claimsSynced = false;
      }
    }

    const extraHeaders: Record<string, string> = {};
    if (
      env.DB &&
      authority.status === 'active' &&
      ['primary_super_admin', 'super_admin', 'admin', 'manager', 'editor', 'moderator', 'support_agent'].includes(
        authority.role
      )
    ) {
      try {
        await ensureWorkerD1Schema(env.DB);
        const existingD1 = await getActiveStaffFromD1(env.DB, {
          uid: decoded.uid,
          email: decoded.email,
        });
        const staffRole = authority.role as StaffRole;
        if (!existingD1) {
          await upsertAdminWithRbacD1({
            db: env.DB,
            uid: decoded.uid,
            email: decoded.email.trim().toLowerCase(),
            displayName: decoded.name || decoded.email.trim().toLowerCase(),
            role: staffRole,
            permissions: DEFAULT_ROLE_PERMISSIONS[staffRole] || [],
            status: 'active',
            creatorEmail: 'session-init-sync',
          });
        }
        if (env.SESSION_SECRET && env.SESSION_SECRET.trim().length >= 16) {
          const activeD1 =
            existingD1 ||
            (await getActiveStaffFromD1(env.DB, { uid: decoded.uid, email: decoded.email }));
          if (activeD1) {
            const session = await createAdminSessionD1({
              db: env.DB,
              identity: activeD1,
              sessionSecret: env.SESSION_SECRET,
            });
            const reqUrl = new URL(request.url);
            extraHeaders['Set-Cookie'] = buildSessionCookieHeader(
              session.token,
              reqUrl.protocol === 'https:'
            );
          }
        }
      } catch {
        // Non-blocking D1 mirror & cookie sync
      }
    }

    return scopedJsonResponse(
      {
        success: true,
        ok: true,
        verified: true,
        uid: decoded.uid,
        email: decoded.email,
        isPrimarySuperAdmin: authority.isPrimarySuperAdmin,
        authorizedSuperAdmin: authority.isSuperAdmin,
        adminDocExists,
        adminDocCreated,
        adminDocPath,
        adminRole: authority.role,
        permissions: authority.permissions,
        hasAdminCredentials: Boolean((saCheck.ok && cryptoInitialized) || env.DB),
        firebaseAdminReady: saCheck.ok && cryptoInitialized,
        d1Ready: Boolean(env.DB),
        claimsSynced,
        serviceAccountStatus,
        serviceAccountMessage,
        role: isSuperAdminRole(authority.role) && authority.status === 'active'
          ? authority.role
          : ['admin', 'manager', 'editor', 'moderator', 'support_agent'].includes(authority.role) && authority.status === 'active'
          ? authority.role
          : authority.canManageManagers
          ? 'manager'
          : 'customer',
      },
      200,
      corsOrigin,
      extraHeaders
    );
  } catch {
    return scopedErrorResponse('UNAUTHORIZED', 'Invalid or expired Firebase ID token.', 401, corsOrigin);
  }
}

async function handleAdminCreateUser(
  request: Request,
  env: Env,
  corsOrigin: string | null,
  defaultMode: 'new_auth' | 'existing_auth' = 'new_auth'
): Promise<Response> {
  try {
    const auth = await authenticateR2StoreAdminWorker(request, env, corsOrigin);
    if (auth.ok === false) return auth.response;

    const { projectId, firestoreDatabaseId } = getFirebaseRuntimeConfig(env);
    const clientIp =
      request.headers.get('cf-connecting-ip')?.trim() ||
      request.headers.get('x-forwarded-for')?.split(',')[0]?.trim() ||
      'worker-ip';
    const rateCheck = checkAdminRateLimit(`${clientIp}:${auth.staff.uid}`);
    if (rateCheck.allowed === false) {
      return scopedErrorResponse(
        rateCheck.code,
        rateCheck.message,
        rateCheck.status,
        corsOrigin,
        { retryAfterSec: rateCheck.retryAfterSec },
        { 'Retry-After': String(rateCheck.retryAfterSec) }
      );
    }

    if (!auth.staff.isSuperAdmin) {
      return scopedErrorResponse(
        'PERMISSION_DENIED',
        'Only a verified Super Admin can create Admin, Manager, or Staff accounts.',
        403,
        corsOrigin
      );
    }

    let body: {
      mode?: unknown;
      email?: unknown;
      password?: unknown;
      name?: unknown;
      displayName?: unknown;
      phone?: unknown;
      username?: unknown;
      role?: unknown;
      status?: unknown;
      permissions?: unknown;
      managerId?: unknown;
      managerTitle?: unknown;
      allowSuperAdminCreation?: unknown;
    };
    try {
      const parsed = await request.json();
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        return scopedErrorResponse('INVALID_REQUEST', 'Request body must be a JSON object.', 400, corsOrigin);
      }
      body = parsed as typeof body;
    } catch {
      return scopedErrorResponse('INVALID_REQUEST', 'Invalid JSON request payload.', 400, corsOrigin);
    }

    const mode: 'new_auth' | 'existing_auth' =
      body.mode === 'existing_auth' ? 'existing_auth' : defaultMode;

    const cleanEmail = typeof body.email === 'string' ? body.email.trim().toLowerCase() : '';
    const rawName =
      typeof body.name === 'string' && body.name.trim()
        ? body.name
        : typeof body.displayName === 'string'
        ? body.displayName
        : '';
    const cleanName = rawName.trim().slice(0, 120);
    const cleanPhone = typeof body.phone === 'string' ? body.phone.trim().slice(0, 40) : '';
    const cleanUsername =
      typeof body.username === 'string'
        ? body.username
            .trim()
            .toLowerCase()
            .replace(/[^a-z0-9_-]/g, '')
            .slice(0, 64)
        : '';
    const cleanRole = typeof body.role === 'string' ? body.role.trim() : '';
    const cleanStatus: 'active' | 'suspended' | 'disabled' =
      body.status === 'suspended' || body.status === 'disabled' ? body.status : 'active';

    if (!cleanName) {
      return scopedErrorResponse('VALIDATION_ERROR', 'Full Name is required.', 400, corsOrigin);
    }
    if (!cleanEmail || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(cleanEmail)) {
      return scopedErrorResponse('INVALID_EMAIL', 'Please enter a valid email address.', 400, corsOrigin);
    }
    if (PROTECTED_SUPER_ADMIN_EMAILS.has(cleanEmail)) {
      return scopedErrorResponse(
        'EMAIL_EXISTS',
        'এই email দিয়ে ইতিমধ্যে একটি সুরক্ষিত Super Admin account রয়েছে।',
        409,
        corsOrigin
      );
    }
    if (!['super_admin', 'admin', 'manager', 'editor', 'moderator', 'support_agent'].includes(cleanRole)) {
      return scopedErrorResponse('VALIDATION_ERROR', 'Invalid role selected.', 400, corsOrigin);
    }
    const targetRole = cleanRole as StaffRole;

    if (targetRole === 'super_admin') {
      if (!auth.staff.isPrimarySuperAdmin || body.allowSuperAdminCreation !== true) {
        return scopedErrorResponse(
          'PERMISSION_DENIED',
          'Only the primary Super Admin can explicitly authorize creating another Super Admin account.',
          403,
          corsOrigin
        );
      }
    }
    if (mode === 'new_auth' && (typeof body.password !== 'string' || body.password.length < 8)) {
      return scopedErrorResponse(
        'WEAK_PASSWORD',
        'Password must be at least 8 characters.',
        400,
        corsOrigin
      );
    }
    if (cleanUsername === 'mahmud') {
      return scopedErrorResponse('VALIDATION_ERROR', 'Username "mahmud" is reserved.', 400, corsOrigin);
    }

    const validPermSet = new Set<string>(VALID_PERMISSIONS);
    const requestedPermissions = Array.isArray(body.permissions)
      ? body.permissions.filter(
          (p): p is string => typeof p === 'string' && validPermSet.has(p)
        )
      : DEFAULT_ROLE_PERMISSIONS[targetRole];
    const sanitizedPermissions =
      targetRole === 'super_admin'
        ? [...DEFAULT_ROLE_PERMISSIONS.super_admin]
        : Array.from(new Set(requestedPermissions)).slice(0, 25);

    const cleanManagerId =
      targetRole === 'manager'
        ? (typeof body.managerId === 'string' && body.managerId.trim()
            ? body.managerId.trim()
            : generateManagerId()
          )
            .toUpperCase()
            .slice(0, 40)
        : '';
    if (targetRole === 'manager' && !/^[A-Za-z0-9_-]{3,40}$/.test(cleanManagerId)) {
      return scopedErrorResponse(
        'VALIDATION_ERROR',
        'Manager ID must be 3–40 characters using letters, numbers, - or _.',
        400,
        corsOrigin
      );
    }
    const cleanManagerTitle =
      targetRole === 'manager'
        ? (typeof body.managerTitle === 'string' && body.managerTitle.trim()
            ? body.managerTitle.trim()
            : 'Store Manager'
          ).slice(0, 100)
        : '';

    // Check Cloudflare D1 collisions first
    if (env.DB) {
      await ensureWorkerD1Schema(env.DB);
      const d1Collision = await adminIdentityExistsD1(env.DB, {
        email: cleanEmail,
        username: cleanUsername || undefined,
        managerId: cleanManagerId || undefined,
      });
      if (d1Collision.emailExists) {
        return scopedErrorResponse(
          'EMAIL_EXISTS',
          'এই email দিয়ে ইতিমধ্যে একটি account রয়েছে।',
          409,
          corsOrigin
        );
      }
      if (d1Collision.usernameExists) {
        return scopedErrorResponse(
          'USERNAME_EXISTS',
          `Username "@${cleanUsername}" is already in use.`,
          409,
          corsOrigin
        );
      }
      if (d1Collision.managerIdExists) {
        return scopedErrorResponse(
          'MANAGER_ID_EXISTS',
          `Manager ID "${cleanManagerId}" is already assigned.`,
          409,
          corsOrigin
        );
      }
    }

    const saCheck = inspectSharedServiceAccountConfig(
      env.FIREBASE_SERVICE_ACCOUNT_JSON,
      SHARED_EXPECTED_FIREBASE_PROJECT_ID || projectId
    );

    let adminToken: string | null = null;
    if (saCheck.ok) {
      try {
        adminToken = await getGoogleAdminAccessTokenWorker(saCheck.config);
      } catch {
        adminToken = null;
      }
    }

    const successMessage =
      targetRole === 'admin'
        ? 'Admin successfully created'
        : targetRole === 'manager'
        ? 'Manager successfully created'
        : targetRole === 'editor'
        ? 'Editor successfully created'
        : targetRole === 'moderator'
        ? 'Moderator successfully created'
        : targetRole === 'super_admin'
        ? 'Super Admin successfully created'
        : 'Staff user successfully created';

    // D1-native creation path when Firebase Admin SDK is not configured (or token init failed)
    if (!saCheck.ok || !adminToken) {
      if (!env.DB) {
        return scopedErrorResponse(
          saCheck.ok ? 'FIREBASE_ADMIN_INIT_FAILED' : saCheck.errorCode,
          saCheck.ok
            ? 'Firebase Admin SDK initialization failed and D1 is not bound.'
            : saCheck.message,
          saCheck.ok ? 500 : saCheck.status,
          corsOrigin
        );
      }

      const randHex = Array.from(globalThis.crypto.getRandomValues(new Uint8Array(6)), (b) =>
        b.toString(16).padStart(2, '0')
      ).join('');
      const targetUid = `adm_${Date.now()}_${randHex}`;

      await upsertAdminWithRbacD1({
        db: env.DB,
        uid: targetUid,
        email: cleanEmail,
        username: cleanUsername || undefined,
        name: cleanName,
        displayName: cleanName,
        phone: cleanPhone || undefined,
        managerId: cleanManagerId || undefined,
        managerTitle: cleanManagerTitle || undefined,
        role: targetRole,
        permissions: sanitizedPermissions,
        status: cleanStatus,
        creatorEmail: auth.staff.email,
      });

      if (mode === 'new_auth' && typeof body.password === 'string' && body.password.length >= 8) {
        const pwRes = await setAdminPasswordD1({
          db: env.DB,
          targetUidOrEmail: cleanEmail,
          newPassword: body.password,
        });
        if (!pwRes.ok) {
          return scopedErrorResponse(
            'PASSWORD_SETUP_FAILED',
            pwRes.message || 'Could not enroll password for newly created D1 administrator.',
            500,
            corsOrigin
          );
        }
      }

      await recordActivityLogD1(env.DB, {
        adminUid: auth.staff.uid,
        adminEmail: auth.staff.email,
        action: 'create',
        module: 'admins',
        recordId: targetUid,
        details: { email: cleanEmail, role: targetRole, authMode: 'cloudflare_d1' },
      });

      return scopedJsonResponse(
        {
          success: true,
          ok: true,
          uid: targetUid,
          name: cleanName,
          displayName: cleanName,
          email: cleanEmail,
          phone: cleanPhone,
          username: cleanUsername,
          role: targetRole,
          status: cleanStatus,
          permissions: sanitizedPermissions,
          ...(targetRole === 'manager'
            ? { managerId: cleanManagerId, managerTitle: cleanManagerTitle }
            : {}),
          emailVerified: true,
          verificationEmailSent: false,
          authMode: 'cloudflare_d1',
          mode,
          d1Synced: true,
          firestoreSynced: false,
          message: successMessage,
        },
        201,
        corsOrigin
      );
    }

    const targetProject = saCheck.config.project_id;

    // Pre-check email/username/managerId collision in Firestore before Auth creation or assignment
    const existingRbacDoc = await firestoreDocExistsWorker(
      adminToken,
      targetProject,
      firestoreDatabaseId,
      'rbac_roles',
      cleanEmail
    );
    if (existingRbacDoc) {
      return scopedErrorResponse(
        'EMAIL_EXISTS',
        'এই email দিয়ে ইতিমধ্যে একটি account রয়েছে।',
        409,
        corsOrigin
      );
    }

    if (cleanUsername) {
      const existingUsernameDoc = await firestoreDocExistsWorker(
        adminToken,
        targetProject,
        firestoreDatabaseId,
        'admin_usernames',
        cleanUsername
      );
      if (existingUsernameDoc) {
        return scopedErrorResponse(
          'USERNAME_EXISTS',
          `Username "@${cleanUsername}" is already in use.`,
          409,
          corsOrigin
        );
      }
    }

    if (targetRole === 'manager' && cleanManagerId) {
      const existingMgrId = await managerIdExistsWorker(
        adminToken,
        targetProject,
        firestoreDatabaseId,
        cleanManagerId
      );
      if (existingMgrId) {
        return scopedErrorResponse(
          'MANAGER_ID_EXISTS',
          `Manager ID "${cleanManagerId}" is already assigned.`,
          409,
          corsOrigin
        );
      }
    }

    let targetUid = '';
    let targetEmail = cleanEmail;
    let existingUserDoc = false;
    let emailVerifiedResult = true;

    if (mode === 'existing_auth') {
      const lookup = await lookupFirebaseAuthUserByEmailWorker({
        adminToken,
        projectId: targetProject,
        email: cleanEmail,
      });
      if (lookup.ok === false) {
        return scopedErrorResponse(lookup.code, lookup.message, lookup.status, corsOrigin);
      }
      if (lookup.uid === auth.staff.uid) {
        return scopedErrorResponse(
          'PERMISSION_DENIED',
          'You cannot overwrite your own active Super Admin record.',
          403,
          corsOrigin
        );
      }
      const existingAdminDoc = await firestoreDocExistsWorker(
        adminToken,
        targetProject,
        firestoreDatabaseId,
        'admins',
        lookup.uid
      );
      if (existingAdminDoc) {
        return scopedErrorResponse(
          'EMAIL_EXISTS',
          'এই email দিয়ে ইতিমধ্যে একটি account রয়েছে।',
          409,
          corsOrigin
        );
      }
      existingUserDoc = await firestoreDocExistsWorker(
        adminToken,
        targetProject,
        firestoreDatabaseId,
        'users',
        lookup.uid
      );
      targetUid = lookup.uid;
      targetEmail = lookup.email;
      emailVerifiedResult = lookup.emailVerified;
    } else {
      // Step 1: Create pre-verified user in Firebase Authentication (Admin Identity Toolkit REST)
      const createResp = await fetch(
        `https://identitytoolkit.googleapis.com/v1/projects/${encodeURIComponent(
          targetProject
        )}/accounts`,
        {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${adminToken}`,
          },
          body: JSON.stringify({
            email: cleanEmail,
            password: body.password,
            displayName: cleanName,
            emailVerified: true,
            disabled: cleanStatus !== 'active',
          }),
        }
      );

      const createJson = (await createResp.json()) as {
        localId?: string;
        email?: string;
        error?: { message?: string };
      };

      if (!createResp.ok || !createJson.localId) {
        const rawCode = createJson.error?.message || 'ADMIN_CREATE_FAILED';
        const mapped = mapIdentityToolkitErrorWorker(rawCode);
        return scopedErrorResponse(mapped.code, mapped.message, mapped.status, corsOrigin);
      }

      targetUid = createJson.localId;
      targetEmail = (createJson.email || cleanEmail).toLowerCase();
    }

    // Step 2: Create Firestore RBAC / Admin / User profile atomically via REST commit
    const firestoreResult = await commitStaffProfileFirestoreWorker({
      adminToken,
      projectId: targetProject,
      databaseId: firestoreDatabaseId,
      uid: targetUid,
      email: targetEmail,
      name: cleanName,
      phone: cleanPhone,
      username: cleanUsername,
      role: targetRole,
      status: cleanStatus,
      permissions: sanitizedPermissions,
      managerId: cleanManagerId,
      managerTitle: cleanManagerTitle,
      creatorEmail: auth.staff.email,
      existingUserDoc,
    });

    if (!firestoreResult.ok) {
      let rolledBack = false;
      if (mode === 'new_auth') {
        rolledBack = await rollbackCreatedAuthUserWorker(
          adminToken,
          targetProject,
          targetUid
        );
      }
      return scopedErrorResponse(
        'FIRESTORE_PROFILE_FAILED',
        rolledBack
          ? 'Failed to create Firestore user profile; newly created Auth user was automatically rolled back.'
          : 'Failed to create Firestore user profile.',
        500,
        corsOrigin,
        { rolledBack }
      );
    }

    await syncFirebaseStaffCustomClaimsWorker({
      adminToken,
      projectId: targetProject,
      uid: targetUid,
      role: targetRole,
      status: cleanStatus,
    });

    // Always mirror created user & PBKDF2 password hash into Cloudflare D1 for unified login resilience
    let d1Synced = false;
    if (env.DB) {
      try {
        await upsertAdminWithRbacD1({
          db: env.DB,
          uid: targetUid,
          email: targetEmail,
          username: cleanUsername || undefined,
          name: cleanName,
          displayName: cleanName,
          phone: cleanPhone || undefined,
          managerId: cleanManagerId || undefined,
          managerTitle: cleanManagerTitle || undefined,
          role: targetRole,
          permissions: sanitizedPermissions,
          status: cleanStatus,
          creatorEmail: auth.staff.email,
        });
        if (mode === 'new_auth' && typeof body.password === 'string' && body.password.length >= 8) {
          await setAdminPasswordD1({
            db: env.DB,
            targetUidOrEmail: targetEmail,
            newPassword: body.password,
          });
        }
        d1Synced = true;
      } catch {
        d1Synced = false;
      }
    }

    return scopedJsonResponse(
      {
        success: true,
        ok: true,
        uid: targetUid,
        name: cleanName,
        displayName: cleanName,
        email: targetEmail,
        phone: cleanPhone,
        username: cleanUsername,
        role: targetRole,
        status: cleanStatus,
        permissions: sanitizedPermissions,
        ...(targetRole === 'manager'
          ? { managerId: cleanManagerId, managerTitle: cleanManagerTitle }
          : {}),
        emailVerified: emailVerifiedResult,
        verificationEmailSent: false,
        authMode: d1Synced ? 'admin_sdk+d1' : 'admin_sdk',
        mode,
        d1Synced,
        firestoreSynced: true,
        message: successMessage,
      },
      201,
      corsOrigin
    );
  } catch {
    return scopedErrorResponse(
      'INTERNAL_SERVER_ERROR',
      'Unexpected server error while creating administrator account.',
      500,
      corsOrigin
    );
  }
}

async function handleAdminRollbackUser(
  request: Request,
  env: Env,
  corsOrigin: string | null
): Promise<Response> {
  try {
    const auth = await authenticateR2StoreAdminWorker(request, env, corsOrigin);
    if (auth.ok === false) return auth.response;
    if (!auth.staff.isSuperAdmin) {
      return scopedErrorResponse('PERMISSION_DENIED', 'Unauthorized rollback request.', 403, corsOrigin);
    }

    const body = (await request.json()) as { uid?: string };
    const targetUid = typeof body.uid === 'string' ? body.uid.trim() : '';
    if (!targetUid || targetUid === auth.staff.uid) {
      return scopedErrorResponse('INVALID_REQUEST', 'Invalid rollback target UID.', 400, corsOrigin);
    }

    if (env.DB) {
      await deleteAdminD1({ db: env.DB, uidOrEmail: targetUid }).catch(() => undefined);
    }

    const { projectId } = getFirebaseRuntimeConfig(env);
    const saCheck = inspectSharedServiceAccountConfig(
      env.FIREBASE_SERVICE_ACCOUNT_JSON,
      SHARED_EXPECTED_FIREBASE_PROJECT_ID || projectId
    );
    if (!saCheck.ok) {
      return scopedJsonResponse({ success: true, ok: true, d1RolledBack: true }, 200, corsOrigin);
    }

    const adminToken = await getGoogleAdminAccessTokenWorker(saCheck.config);
    const rolledBack = await rollbackCreatedAuthUserWorker(
      adminToken,
      saCheck.config.project_id,
      targetUid
    );
    if (!rolledBack) {
      return scopedErrorResponse('ROLLBACK_FAILED', 'Admin SDK rollback delete failed.', 500, corsOrigin);
    }
    return scopedJsonResponse({ success: true, ok: true }, 200, corsOrigin);
  } catch {
    return scopedErrorResponse('ROLLBACK_FAILED', 'Rollback failed.', 500, corsOrigin);
  }
}

async function handleAdminUpdateUserStatus(
  request: Request,
  env: Env,
  corsOrigin: string | null
): Promise<Response> {
  try {
    const auth = await authenticateR2StoreAdminWorker(request, env, corsOrigin);
    if (auth.ok === false) return auth.response;

    const { projectId } = getFirebaseRuntimeConfig(env);
    const clientIp =
      request.headers.get('cf-connecting-ip')?.trim() ||
      request.headers.get('x-forwarded-for')?.split(',')[0]?.trim() ||
      'worker-ip';
    const rateCheck = checkAdminRateLimit(`${clientIp}:${auth.staff.uid}`);
    if (rateCheck.allowed === false) {
      return scopedErrorResponse(
        rateCheck.code,
        rateCheck.message,
        rateCheck.status,
        corsOrigin,
        { retryAfterSec: rateCheck.retryAfterSec },
        { 'Retry-After': String(rateCheck.retryAfterSec) }
      );
    }

    const body = (await request.json()) as {
      uid?: string;
      email?: string;
      role?: string;
      disabled?: boolean;
      status?: 'active' | 'suspended' | 'disabled';
    };
    const cleanEmail = typeof body.email === 'string' ? body.email.trim().toLowerCase() : '';
    const cleanUid = typeof body.uid === 'string' ? body.uid.trim() : '';

    if (
      PROTECTED_SUPER_ADMIN_EMAILS.has(cleanEmail) ||
      (cleanUid && cleanUid === auth.staff.uid)
    ) {
      return scopedErrorResponse(
        'PERMISSION_DENIED',
        'Protected Super Admin or current session cannot be disabled.',
        403,
        corsOrigin
      );
    }
    if (!auth.staff.isSuperAdmin && body.role !== 'manager') {
      return scopedErrorResponse(
        'PERMISSION_DENIED',
        'Only a Super Admin can modify non-manager accounts.',
        403,
        corsOrigin
      );
    }

    const nextStatus: 'active' | 'suspended' | 'disabled' =
      body.status === 'suspended' || body.status === 'disabled'
        ? body.status
        : body.disabled
        ? 'disabled'
        : 'active';

    let d1Synced = false;
    if (env.DB && (cleanUid || cleanEmail)) {
      await ensureWorkerD1Schema(env.DB).catch(() => undefined);
      d1Synced = await updateAdminStatusD1({
        db: env.DB,
        uidOrEmail: cleanEmail || cleanUid,
        status: nextStatus,
      }).catch(() => false);
    }

    const saCheck = inspectSharedServiceAccountConfig(
      env.FIREBASE_SERVICE_ACCOUNT_JSON,
      SHARED_EXPECTED_FIREBASE_PROJECT_ID || projectId
    );
    if (!saCheck.ok || !cleanUid || cleanUid.startsWith('adm_')) {
      return scopedJsonResponse({ success: true, ok: true, d1Synced, authSynced: false }, 200, corsOrigin);
    }

    const adminToken = await getGoogleAdminAccessTokenWorker(saCheck.config);
    const updateResp = await fetch(
      `https://identitytoolkit.googleapis.com/v1/projects/${encodeURIComponent(
        saCheck.config.project_id
      )}/accounts:update`,
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${adminToken}`,
        },
        body: JSON.stringify({
          localId: cleanUid,
          disableUser: nextStatus !== 'active',
          ...(typeof body.role === 'string' && body.role
            ? {
                customAttributes: JSON.stringify({
                  hrf_staff:
                    nextStatus === 'active' &&
                    ['primary_super_admin', 'super_admin', 'admin', 'manager', 'editor'].includes(body.role),
                  role: body.role,
                  staff_status: nextStatus,
                }),
              }
            : {}),
        }),
      }
    );

    if (!updateResp.ok) {
      const errJson = (await updateResp.json()) as { error?: { message?: string } };
      const code = errJson.error?.message || 'AUTH_UPDATE_FAILED';
      if (d1Synced && code.includes('USER_NOT_FOUND')) {
        return scopedJsonResponse({ success: true, ok: true, d1Synced, authSynced: false }, 200, corsOrigin);
      }
      return scopedErrorResponse(
        'AUTH_UPDATE_FAILED',
        errJson.error?.message || 'Failed to update Firebase Auth user status.',
        400,
        corsOrigin
      );
    }

    return scopedJsonResponse({ success: true, ok: true, d1Synced, authSynced: true }, 200, corsOrigin);
  } catch {
    return scopedErrorResponse('INTERNAL_SERVER_ERROR', 'Failed to update user status.', 500, corsOrigin);
  }
}

async function handleAdminResetPassword(
  request: Request,
  env: Env,
  corsOrigin: string | null
): Promise<Response> {
  try {
    const auth = await authenticateR2StoreAdminWorker(request, env, corsOrigin);
    if (auth.ok === false) return auth.response;

    const { projectId, apiKey } = getFirebaseRuntimeConfig(env);
    const clientIp =
      request.headers.get('cf-connecting-ip')?.trim() ||
      request.headers.get('x-forwarded-for')?.split(',')[0]?.trim() ||
      'worker-ip';
    const rateCheck = checkAdminRateLimit(`${clientIp}:${auth.staff.uid}`);
    if (rateCheck.allowed === false) {
      return scopedErrorResponse(
        rateCheck.code,
        rateCheck.message,
        rateCheck.status,
        corsOrigin,
        { retryAfterSec: rateCheck.retryAfterSec },
        { 'Retry-After': String(rateCheck.retryAfterSec) }
      );
    }

    if (!auth.staff.isSuperAdmin) {
      return scopedErrorResponse(
        'PERMISSION_DENIED',
        'Only a Super Admin can reset staff passwords.',
        403,
        corsOrigin
      );
    }

    const body = (await request.json()) as {
      email?: string;
      uid?: string;
      newPassword?: string;
    };
    const cleanEmail = typeof body.email === 'string' ? body.email.trim().toLowerCase() : '';
    const cleanUid = typeof body.uid === 'string' ? body.uid.trim() : '';
    const newPassword = typeof body.newPassword === 'string' ? body.newPassword : '';

    if (!cleanEmail || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(cleanEmail)) {
      return scopedErrorResponse(
        'VALIDATION_ERROR',
        'Valid target email address is required.',
        400,
        corsOrigin
      );
    }

    // Direct password reset (works for both D1 and Firebase Auth users)
    if (newPassword) {
      if (newPassword.length < 8 || newPassword.length > 128) {
        return scopedErrorResponse(
          'WEAK_PASSWORD',
          'Password must be between 8 and 128 characters.',
          400,
          corsOrigin
        );
      }

      let d1Synced = false;
      if (env.DB) {
        await ensureWorkerD1Schema(env.DB);
        const res = await setAdminPasswordD1({
          db: env.DB,
          targetUidOrEmail: cleanEmail || cleanUid,
          newPassword,
        });
        d1Synced = res.ok;
      }

      let authSynced = false;
      const saCheck = inspectSharedServiceAccountConfig(
        env.FIREBASE_SERVICE_ACCOUNT_JSON,
        SHARED_EXPECTED_FIREBASE_PROJECT_ID || projectId
      );
      if (saCheck.ok) {
        try {
          const adminToken = await getGoogleAdminAccessTokenWorker(saCheck.config);
          let targetFbUid = cleanUid && !cleanUid.startsWith('adm_') ? cleanUid : '';
          if (!targetFbUid) {
            const lookup = await lookupFirebaseAuthUserByEmailWorker({
              adminToken,
              projectId: saCheck.config.project_id,
              email: cleanEmail,
            });
            if (lookup.ok) targetFbUid = lookup.uid;
          }
          if (targetFbUid) {
            const upd = await fetch(
              `https://identitytoolkit.googleapis.com/v1/projects/${encodeURIComponent(
                saCheck.config.project_id
              )}/accounts:update`,
              {
                method: 'POST',
                headers: {
                  'Content-Type': 'application/json',
                  Authorization: `Bearer ${adminToken}`,
                },
                body: JSON.stringify({
                  localId: targetFbUid,
                  password: newPassword,
                }),
              }
            );
            authSynced = upd.ok;
          }
        } catch {
          authSynced = false;
        }
      }

      if (!d1Synced && !authSynced) {
        return scopedErrorResponse(
          'USER_NOT_FOUND',
          'Staff user password could not be updated in D1 or Firebase Auth.',
          404,
          corsOrigin
        );
      }

      return scopedJsonResponse(
        { success: true, ok: true, mode: 'direct_password_reset', d1Synced, authSynced, email: cleanEmail },
        200,
        corsOrigin
      );
    }

    if (!apiKey) {
      return scopedErrorResponse(
        'FIREBASE_CONFIG_MISSING',
        'Firebase Web API key missing on worker.',
        500,
        corsOrigin
      );
    }

    const resetResp = await fetch(
      `https://identitytoolkit.googleapis.com/v1/accounts:sendOobCode?key=${encodeURIComponent(
        apiKey
      )}`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          requestType: 'PASSWORD_RESET',
          email: cleanEmail,
        }),
      }
    );

    if (!resetResp.ok) {
      const errJson = (await resetResp.json()) as { error?: { message?: string } };
      const mapped = mapIdentityToolkitErrorWorker(errJson.error?.message || 'RESET_FAILED');
      return scopedErrorResponse(mapped.code, mapped.message, mapped.status, corsOrigin);
    }

    return scopedJsonResponse({ success: true, ok: true, email: cleanEmail }, 200, corsOrigin);
  } catch {
    return scopedErrorResponse(
      'INTERNAL_SERVER_ERROR',
      'Failed to reset password.',
      500,
      corsOrigin
    );
  }
}

async function handleAdminDeleteUser(
  request: Request,
  env: Env,
  corsOrigin: string | null
): Promise<Response> {
  try {
    const auth = await authenticateR2StoreAdminWorker(request, env, corsOrigin);
    if (auth.ok === false) return auth.response;

    const { projectId } = getFirebaseRuntimeConfig(env);
    const clientIp =
      request.headers.get('cf-connecting-ip')?.trim() ||
      request.headers.get('x-forwarded-for')?.split(',')[0]?.trim() ||
      'worker-ip';
    const rateCheck = checkAdminRateLimit(`${clientIp}:${auth.staff.uid}`);
    if (rateCheck.allowed === false) {
      return scopedErrorResponse(
        rateCheck.code,
        rateCheck.message,
        rateCheck.status,
        corsOrigin,
        { retryAfterSec: rateCheck.retryAfterSec },
        { 'Retry-After': String(rateCheck.retryAfterSec) }
      );
    }

    if (!auth.staff.isSuperAdmin) {
      return scopedErrorResponse(
        'PERMISSION_DENIED',
        'Only a Super Admin can delete user accounts.',
        403,
        corsOrigin
      );
    }

    const body = (await request.json()) as { uid?: string; email?: string };
    const cleanEmail = typeof body.email === 'string' ? body.email.trim().toLowerCase() : '';
    const cleanUid = typeof body.uid === 'string' ? body.uid.trim() : '';

    if (PROTECTED_SUPER_ADMIN_EMAILS.has(cleanEmail) || (cleanUid && cleanUid === auth.staff.uid)) {
      return scopedErrorResponse(
        'PERMISSION_DENIED',
        'Protected Super Admin or current account cannot be deleted.',
        403,
        corsOrigin
      );
    }

    let d1Deleted = false;
    if (env.DB && (cleanUid || cleanEmail)) {
      await ensureWorkerD1Schema(env.DB).catch(() => undefined);
      const delD1 = await deleteAdminD1({
        db: env.DB,
        uidOrEmail: cleanEmail || cleanUid,
      });
      d1Deleted = delD1.deleted;
    }

    const saCheck = inspectSharedServiceAccountConfig(
      env.FIREBASE_SERVICE_ACCOUNT_JSON,
      SHARED_EXPECTED_FIREBASE_PROJECT_ID || projectId
    );
    if (!saCheck.ok || !cleanUid || cleanUid.startsWith('adm_')) {
      return scopedJsonResponse({ success: true, ok: true, d1Deleted, authDeleted: false }, 200, corsOrigin);
    }

    const adminToken = await getGoogleAdminAccessTokenWorker(saCheck.config);
    const delResp = await fetch(
      `https://identitytoolkit.googleapis.com/v1/projects/${encodeURIComponent(
        saCheck.config.project_id
      )}/accounts:delete`,
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${adminToken}`,
        },
        body: JSON.stringify({ localId: cleanUid }),
      }
    );

    if (!delResp.ok) {
      const errJson = (await delResp.json()) as { error?: { message?: string } };
      const code = errJson.error?.message || 'AUTH_DELETE_FAILED';
      if (!code.includes('USER_NOT_FOUND')) {
        return scopedErrorResponse(
          code,
          'Failed to delete user from Firebase Authentication.',
          400,
          corsOrigin
        );
      }
    }

    return scopedJsonResponse({ success: true, ok: true, d1Deleted, authDeleted: true }, 200, corsOrigin);
  } catch {
    return scopedErrorResponse('INTERNAL_SERVER_ERROR', 'Failed to delete user.', 500, corsOrigin);
  }
}

async function handleMediaUploadWorker(
  request: Request,
  env: Env,
  url: URL,
  corsOrigin: string | null,
  overrides?: {
    folder?: MediaUploadFolder;
    entityId?: string;
    isPrimary?: boolean;
  }
): Promise<Response> {
  try {
    const auth = await authenticateR2StoreAdminWorker(request, env, corsOrigin);
    if (auth.ok === false) return auth.response;

    const hasCatalogPerm =
      auth.staff.isSuperAdmin ||
      (auth.staff.hasExplicitPermissions
        ? CATALOG_UPLOAD_PERMISSIONS.some((perm) => auth.staff.permissions.includes(perm))
        : CATALOG_UPLOAD_STAFF_ROLES.has(auth.staff.role));
    if (!hasCatalogPerm) {
      return scopedErrorResponse(
        'PERMISSION_DENIED',
        'ছবি আপলোডের জন্য আপনার পর্যাপ্ত প্রশাসনিক অনুমতি নেই।',
        403,
        corsOrigin
      );
    }
    const decoded = { uid: auth.staff.uid, email: auth.staff.email };

    const rawFolder = (
      overrides?.folder ||
      url.searchParams.get('folder') ||
      request.headers.get('x-upload-folder') ||
      'products'
    )
      .trim()
      .toLowerCase();
    if (!isAllowedMediaFolder(rawFolder)) {
      return scopedErrorResponse(
        'INVALID_FOLDER',
        'অবৈধ মিডিয়া ফোল্ডার নির্বাচিত হয়েছে।',
        400,
        corsOrigin
      );
    }

    const contentLengthHeader = Number(request.headers.get('content-length') || '0');
    if (Number.isFinite(contentLengthHeader) && contentLengthHeader > MAX_MEDIA_IMAGE_BYTES + 65536) {
      return scopedErrorResponse(
        'IMAGE_TOO_LARGE',
        'ছবির আকার অনেক বড়। সর্বোচ্চ ৫ এমবি আকারের ছবি আপলোড করা যাবে।',
        413,
        corsOrigin
      );
    }

    const rawEntityId =
      overrides?.entityId ||
      url.searchParams.get('entityId') ||
      request.headers.get('x-entity-id') ||
      `item-${Date.now()}`;
    let rawFileName =
      url.searchParams.get('filename') ||
      request.headers.get('x-file-name') ||
      'image.jpg';
    let isPrimary =
      overrides?.isPrimary ??
      (url.searchParams.get('isPrimary') === 'true' ||
        url.searchParams.get('slot') === 'main' ||
        request.headers.get('x-is-primary') === 'true' ||
        request.headers.get('x-is-primary') === '1');

    let bytes: Uint8Array;
    let declaredMime = request.headers.get('content-type') || undefined;
    const lowerCt = (declaredMime || '').toLowerCase();

    if (lowerCt.includes('multipart/form-data')) {
      const form = await request.formData();
      const candidateFile = form.get('file') || form.get('image');
      if (!candidateFile || typeof candidateFile === 'string') {
        return scopedErrorResponse(
          'MISSING_IMAGE_FILE',
          'অনুগ্রহ করে একটি বৈধ ছবি ফাইল নির্বাচন করুন।',
          400,
          corsOrigin
        );
      }
      rawFileName = candidateFile.name || rawFileName;
      declaredMime = candidateFile.type || undefined;
      if (form.get('isPrimary') === 'true' || form.get('slot') === 'main') {
        isPrimary = true;
      }
      bytes = new Uint8Array(await candidateFile.arrayBuffer());
    } else {
      if (Number.isFinite(contentLengthHeader) && contentLengthHeader > MAX_MEDIA_IMAGE_BYTES) {
        return scopedErrorResponse(
          'IMAGE_TOO_LARGE',
          'ছবির আকার অনেক বড়। সর্বোচ্চ ৫ এমবি আকারের ছবি আপলোড করা যাবে।',
          413,
          corsOrigin
        );
      }
      const arrayBuffer = await request.arrayBuffer();
      bytes = new Uint8Array(arrayBuffer);
    }

    const inspection = inspectImageBytes(bytes, declaredMime);
    if (inspection.ok === false) {
      return scopedErrorResponse(
        inspection.code,
        inspection.message,
        inspection.status,
        corsOrigin
      );
    }

    const objectKey = buildR2ObjectKey({
      folder: rawFolder,
      entityId: rawEntityId,
      fileName: rawFileName,
      ext: inspection.ext,
      isPrimary,
    });

    const s3Creds = inspectR2S3Credentials(env);
    if (env.PRODUCT_IMAGES) {
      await env.PRODUCT_IMAGES.put(objectKey, bytes, {
        httpMetadata: {
          contentType: inspection.contentType,
          cacheControl: 'public, max-age=31536000, immutable',
        },
        customMetadata: {
          uploadedByEmail: decoded.email,
          folder: rawFolder,
          entityId: rawEntityId,
        },
      });
      if (typeof env.PRODUCT_IMAGES.head === 'function') {
        const verifiedObj = await env.PRODUCT_IMAGES.head(objectKey);
        if (!verifiedObj) {
          return scopedErrorResponse(
            'R2_UPLOAD_FAILED',
            'Cloudflare R2-তে ছবি সংরক্ষণ যাচাই করা যায়নি। অনুগ্রহ করে আবার চেষ্টা করুন।',
            502,
            corsOrigin
          );
        }
      }
    } else if (s3Creds.configured) {
      const s3Result = await putObjectToR2S3({
        creds: s3Creds.creds,
        objectKey,
        body: bytes,
        contentType: inspection.contentType,
      });
      if (s3Result.ok === false) {
        return scopedErrorResponse(
          'R2_UPLOAD_FAILED',
          'Cloudflare R2-তে ছবি সংরক্ষণ করা যায়নি। অনুগ্রহ করে R2 বাকেট ও অনুমতি যাচাই করুন।',
          502,
          corsOrigin
        );
      }
    } else {
      return scopedErrorResponse(
        'R2_NOT_CONFIGURED',
        `Cloudflare R2 বাকেট (${DEFAULT_R2_BUCKET_NAME}) Worker-এর PRODUCT_IMAGES বাইন্ডিংয়ে পাওয়া যায়নি।`,
        503,
        corsOrigin
      );
    }

    const isLocalHost = url.hostname === 'localhost' || url.hostname === '127.0.0.1';
    const workerOrigin =
      url.origin.startsWith('http://') && !isLocalHost
        ? url.origin.replace(/^http:\/\//i, 'https://')
        : url.origin;
    const effectivePublicUrl = isLocalHost
      ? undefined
      : env.R2_PUBLIC_URL || DEFAULT_R2_PUBLIC_DOMAIN;
    const downloadUrl = buildR2MediaPublicUrl({
      objectKey,
      publicBaseUrl: effectivePublicUrl,
      workerOrigin,
    });

    return scopedJsonResponse(
      {
        success: true,
        ok: true,
        imageUrl: downloadUrl,
        imageKey: objectKey,
        downloadUrl,
        storagePath: objectKey,
        fileName: rawFileName,
        sizeBytes: bytes.byteLength,
        contentType: inspection.contentType,
        storageProvider: 'cloudflare-r2',
      },
      201,
      corsOrigin
    );
  } catch {
    return scopedErrorResponse(
      'MEDIA_UPLOAD_ERROR',
      'ছবি আপলোডের সময় সার্ভারে সমস্যা হয়েছে। অনুগ্রহ করে আবার চেষ্টা করুন।',
      500,
      corsOrigin
    );
  }
}

async function handleMediaDeleteWorker(
  request: Request,
  env: Env,
  corsOrigin: string | null,
  rawKeyFromPath?: string
): Promise<Response> {
  try {
    const auth = await authenticateR2StoreAdminWorker(request, env, corsOrigin);
    if (auth.ok === false) return auth.response;

    const hasCatalogPerm =
      auth.staff.isSuperAdmin ||
      (auth.staff.hasExplicitPermissions
        ? CATALOG_UPLOAD_PERMISSIONS.some((perm) => auth.staff.permissions.includes(perm))
        : CATALOG_UPLOAD_STAFF_ROLES.has(auth.staff.role));
    if (!hasCatalogPerm) {
      return scopedErrorResponse(
        'PERMISSION_DENIED',
        'ছবি মুছে ফেলার জন্য আপনার পর্যাপ্ত প্রশাসনিক অনুমতি নেই।',
        403,
        corsOrigin
      );
    }

    let objectKey: string | null = rawKeyFromPath ? validateR2ReadKey(rawKeyFromPath) : null;
    if (!objectKey) {
      const body = (await request.json().catch(() => ({}))) as {
        storagePath?: string;
        imageKey?: string;
        downloadUrl?: string;
        imageUrl?: string;
      };
      objectKey = extractR2KeyFromInput(
        body,
        env.R2_PUBLIC_URL || DEFAULT_R2_PUBLIC_DOMAIN
      );
    }

    if (!objectKey) {
      return scopedErrorResponse(
        'INVALID_OBJECT_KEY',
        'বৈধ R2 object key প্রদান করা হয়নি।',
        400,
        corsOrigin
      );
    }

    const s3Creds = inspectR2S3Credentials(env);
    if (env.PRODUCT_IMAGES) {
      await env.PRODUCT_IMAGES.delete(objectKey);
    } else if (s3Creds.configured) {
      const delRes = await deleteObjectFromR2S3({
        creds: s3Creds.creds,
        objectKey,
      });
      if (delRes.ok === false) {
        return scopedErrorResponse(
          'R2_DELETE_FAILED',
          'Cloudflare R2 থেকে ছবিটি মুছে ফেলা যায়নি।',
          502,
          corsOrigin
        );
      }
    } else {
      return scopedErrorResponse(
        'R2_NOT_CONFIGURED',
        `Cloudflare R2 বাকেট (${DEFAULT_R2_BUCKET_NAME}) Worker-এর PRODUCT_IMAGES বাইন্ডিংয়ে পাওয়া যায়নি।`,
        503,
        corsOrigin
      );
    }

    return scopedJsonResponse(
      {
        success: true,
        ok: true,
        deletedKey: objectKey,
        storageProvider: 'cloudflare-r2',
      },
      200,
      corsOrigin
    );
  } catch {
    return scopedErrorResponse(
      'MEDIA_DELETE_ERROR',
      'ছবি মুছে ফেলার সময় সার্ভারে সমস্যা হয়েছে।',
      500,
      corsOrigin
    );
  }
}

async function handleMediaFileGetWorker(
  request: Request,
  env: Env,
  rawKeyPath: string
): Promise<Response> {
  const objectKey = validateR2ReadKey(rawKeyPath);
  if (!objectKey) {
    return new Response('Not found', { status: 404 });
  }

  const isHead = request.method === 'HEAD';

  if (env.PRODUCT_IMAGES) {
    const obj =
      isHead && typeof env.PRODUCT_IMAGES.head === 'function'
        ? await env.PRODUCT_IMAGES.head(objectKey)
        : await env.PRODUCT_IMAGES.get(objectKey);
    const hasBody = obj && 'body' in obj ? Boolean(obj.body) : Boolean(obj);
    if (!obj || (!isHead && !hasBody)) {
      return new Response('Image not found', { status: 404 });
    }

    const etag = obj.httpEtag || (obj.etag ? `"${obj.etag}"` : '');
    const ifNoneMatch = request.headers.get('if-none-match');
    if (etag && ifNoneMatch && ifNoneMatch === etag) {
      return new Response(null, {
        status: 304,
        headers: {
          ETag: etag,
          'Cache-Control': 'public, max-age=31536000, immutable',
        },
      });
    }

    const rawMime = (obj.httpMetadata?.contentType || '').toLowerCase();
    const safeMime = (ALLOWED_MEDIA_MIME_TYPES as readonly string[]).includes(rawMime)
      ? rawMime
      : objectKey.endsWith('.png')
      ? 'image/png'
      : objectKey.endsWith('.webp')
      ? 'image/webp'
      : objectKey.endsWith('.gif')
      ? 'image/gif'
      : 'image/jpeg';

    const headers: Record<string, string> = {
      'Content-Type': safeMime,
      'Cache-Control': 'public, max-age=31536000, immutable',
      'X-Content-Type-Options': 'nosniff',
    };
    if (typeof obj.size === 'number' && Number.isFinite(obj.size)) {
      headers['Content-Length'] = String(obj.size);
    }
    if (etag) {
      headers.ETag = etag;
    }

    if (isHead) {
      return new Response(null, { status: 200, headers });
    }

    return new Response((obj as R2ObjectBodyBinding).body, { status: 200, headers });
  }

  const s3Creds = inspectR2S3Credentials(env);
  if (s3Creds.configured) {
    const s3Resp = isHead
      ? await headObjectFromR2S3({
          creds: s3Creds.creds,
          objectKey,
        })
      : await getObjectFromR2S3({
          creds: s3Creds.creds,
          objectKey,
        });
    if (!s3Resp.ok || (!isHead && !s3Resp.body)) {
      return new Response('Image not found', { status: s3Resp.status === 404 ? 404 : 502 });
    }
    const contentType = s3Resp.headers.get('content-type') || 'image/jpeg';
    const headers: Record<string, string> = {
      'Content-Type': contentType,
      'Cache-Control': 'public, max-age=31536000, immutable',
      'X-Content-Type-Options': 'nosniff',
    };
    const contentLength = s3Resp.headers.get('content-length');
    if (contentLength) {
      headers['Content-Length'] = contentLength;
    }
    if (isHead) {
      return new Response(null, { status: 200, headers });
    }
    return new Response(s3Resp.body, {
      status: 200,
      headers,
    });
  }

  return new Response('Media bucket not configured', { status: 503 });
}

async function handleRecruitmentUploadWorker(
  request: Request,
  env: Env,
  url: URL,
  corsOrigin: string | null
): Promise<Response> {
  try {
    const rawKind = (
      url.searchParams.get('kind') ||
      request.headers.get('x-upload-kind') ||
      'doc'
    )
      .trim()
      .toLowerCase();
    const kind: 'photo' | 'doc' = rawKind === 'photo' ? 'photo' : 'doc';

    const rawAppCode = (
      url.searchParams.get('applicationCode') ||
      request.headers.get('x-application-code') ||
      ''
    ).trim();
    if (!/^[a-zA-Z0-9_-]{4,64}$/.test(rawAppCode)) {
      return scopedErrorResponse(
        'INVALID_APPLICATION_CODE',
        'Valid application code is required for recruitment upload.',
        400,
        corsOrigin
      );
    }

    const contentLengthHeader = Number(request.headers.get('content-length') || '0');
    if (Number.isFinite(contentLengthHeader) && contentLengthHeader > MAX_RECRUITMENT_DOC_BYTES + 65536) {
      return scopedErrorResponse(
        'FILE_TOO_LARGE',
        'File exceeds maximum allowed upload limit (5 MB).',
        413,
        corsOrigin
      );
    }

    let rawFileName =
      url.searchParams.get('filename') ||
      request.headers.get('x-file-name') ||
      (kind === 'photo' ? 'photo.jpg' : 'document.pdf');
    let bytes: Uint8Array;
    let declaredMime = request.headers.get('content-type') || undefined;
    const lowerCt = (declaredMime || '').toLowerCase();

    if (lowerCt.includes('multipart/form-data')) {
      const form = await request.formData();
      const candidateFile = form.get('file') || form.get('document') || form.get('photo');
      if (!candidateFile || typeof candidateFile === 'string') {
        return scopedErrorResponse(
          'MISSING_FILE',
          'Please select a valid recruitment file.',
          400,
          corsOrigin
        );
      }
      rawFileName = candidateFile.name || rawFileName;
      declaredMime = candidateFile.type || undefined;
      bytes = new Uint8Array(await candidateFile.arrayBuffer());
    } else {
      const arrayBuffer = await request.arrayBuffer();
      bytes = new Uint8Array(arrayBuffer);
    }

    const inspection = inspectRecruitmentFileBytes(bytes, kind, declaredMime);
    if (inspection.ok === false) {
      return scopedErrorResponse(
        inspection.code,
        inspection.message,
        inspection.status,
        corsOrigin
      );
    }

    const objectKey = buildRecruitmentR2ObjectKey({
      applicationCode: rawAppCode,
      fileName: rawFileName,
      ext: inspection.ext,
    });

    const s3Creds = inspectR2S3Credentials(env);
    if (env.PRODUCT_IMAGES) {
      await env.PRODUCT_IMAGES.put(objectKey, bytes, {
        httpMetadata: {
          contentType: inspection.contentType,
          cacheControl: 'private, max-age=31536000',
        },
        customMetadata: {
          applicationCode: rawAppCode,
          kind,
        },
      });
    } else if (s3Creds.configured) {
      const s3Result = await putObjectToR2S3({
        creds: s3Creds.creds,
        objectKey,
        body: bytes,
        contentType: inspection.contentType,
        cacheControl: 'private, max-age=31536000',
      });
      if (s3Result.ok === false) {
        return scopedErrorResponse(
          'R2_UPLOAD_FAILED',
          'Failed to store recruitment file in Cloudflare R2.',
          502,
          corsOrigin
        );
      }
    } else {
      return scopedErrorResponse(
        'R2_NOT_CONFIGURED',
        `Cloudflare R2 bucket (${DEFAULT_R2_BUCKET_NAME}) is not configured in this environment.`,
        503,
        corsOrigin
      );
    }

    return scopedJsonResponse(
      {
        success: true,
        ok: true,
        key: objectKey,
        url: `/api/recruitment/file/${objectKey}`,
        contentType: inspection.contentType,
        sizeBytes: bytes.byteLength,
        storageProvider: 'cloudflare-r2',
      },
      201,
      corsOrigin
    );
  } catch {
    return scopedErrorResponse(
      'RECRUITMENT_UPLOAD_ERROR',
      'Unexpected server error while uploading recruitment file.',
      500,
      corsOrigin
    );
  }
}

async function handleRecruitmentFileGetWorker(
  request: Request,
  env: Env,
  rawKeyPath: string
): Promise<Response> {
  const objectKey = validateRecruitmentReadKey(rawKeyPath);
  if (!objectKey) {
    return new Response('Not found', { status: 404 });
  }

  const isHead = request.method === 'HEAD';

  const inferRecruitmentMime = (rawMime: string, key: string): string => {
    const clean = rawMime.split(';')[0].trim().toLowerCase();
    if ((ALLOWED_RECRUITMENT_MIME_TYPES as readonly string[]).includes(clean)) {
      return clean;
    }
    if (key.endsWith('.png')) return 'image/png';
    if (key.endsWith('.webp')) return 'image/webp';
    if (key.endsWith('.pdf')) return 'application/pdf';
    if (key.endsWith('.doc')) return 'application/msword';
    if (key.endsWith('.docx')) {
      return 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';
    }
    return 'image/jpeg';
  };

  if (env.PRODUCT_IMAGES) {
    const obj =
      isHead && typeof env.PRODUCT_IMAGES.head === 'function'
        ? await env.PRODUCT_IMAGES.head(objectKey)
        : await env.PRODUCT_IMAGES.get(objectKey);
    const hasBody = obj && 'body' in obj ? Boolean(obj.body) : Boolean(obj);
    if (!obj || (!isHead && !hasBody)) {
      return new Response('File not found', { status: 404 });
    }

    const safeMime = inferRecruitmentMime(obj.httpMetadata?.contentType || '', objectKey);
    const headers: Record<string, string> = {
      'Content-Type': safeMime,
      'Cache-Control': 'private, max-age=31536000',
      'X-Content-Type-Options': 'nosniff',
    };
    if (typeof obj.size === 'number' && Number.isFinite(obj.size)) {
      headers['Content-Length'] = String(obj.size);
    }
    if (isHead) {
      return new Response(null, { status: 200, headers });
    }
    return new Response((obj as R2ObjectBodyBinding).body, { status: 200, headers });
  }

  const s3Creds = inspectR2S3Credentials(env);
  if (s3Creds.configured) {
    const s3Resp = isHead
      ? await headObjectFromR2S3({ creds: s3Creds.creds, objectKey })
      : await getObjectFromR2S3({ creds: s3Creds.creds, objectKey });
    if (!s3Resp.ok || (!isHead && !s3Resp.body)) {
      return new Response('File not found', { status: s3Resp.status === 404 ? 404 : 502 });
    }
    const safeMime = inferRecruitmentMime(s3Resp.headers.get('content-type') || '', objectKey);
    const headers: Record<string, string> = {
      'Content-Type': safeMime,
      'Cache-Control': 'private, max-age=31536000',
      'X-Content-Type-Options': 'nosniff',
    };
    const contentLength = s3Resp.headers.get('content-length');
    if (contentLength) {
      headers['Content-Length'] = contentLength;
    }
    if (isHead) {
      return new Response(null, { status: 200, headers });
    }
    return new Response(s3Resp.body, { status: 200, headers });
  }

  return new Response('Media bucket not configured', { status: 503 });
}

async function readR2StoreEnvelopeWorker(
  env: Env,
  collection: R2StoreCollection
): Promise<{ ok: true; envelope: R2StoreCollectionEnvelope } | { ok: false; code: string; message: string; status: number }> {
  const objectKey = buildR2StoreObjectKey(collection);
  if (env.PRODUCT_IMAGES) {
    try {
      const obj = await env.PRODUCT_IMAGES.get(objectKey);
      if (!obj || !obj.body) {
        return { ok: true, envelope: createEmptyR2StoreEnvelope(collection) };
      }
      const rawText = await new Response(obj.body).text();
      return { ok: true, envelope: parseR2StoreEnvelope(collection, rawText) };
    } catch {
      return {
        ok: false,
        code: 'R2_STORE_READ_FAILED',
        message: `Failed to read ${collection} from Cloudflare R2.`,
        status: 502,
      };
    }
  }

  const s3Creds = inspectR2S3Credentials(env);
  if (s3Creds.configured) {
    const s3Resp = await getObjectFromR2S3({ creds: s3Creds.creds, objectKey });
    if (s3Resp.status === 404) {
      return { ok: true, envelope: createEmptyR2StoreEnvelope(collection) };
    }
    if (!s3Resp.ok) {
      return {
        ok: false,
        code: 'R2_STORE_READ_FAILED',
        message: `Failed to read ${collection} from Cloudflare R2 S3.`,
        status: 502,
      };
    }
    const rawText = await s3Resp.text();
    return { ok: true, envelope: parseR2StoreEnvelope(collection, rawText) };
  }

  return {
    ok: false,
    code: 'R2_NOT_CONFIGURED',
    message: `Cloudflare R2 bucket (${DEFAULT_R2_BUCKET_NAME}) is not bound.`,
    status: 503,
  };
}

async function writeR2StoreEnvelopeWorker(
  env: Env,
  collection: R2StoreCollection,
  envelope: R2StoreCollectionEnvelope
): Promise<{ ok: true } | { ok: false; code: string; message: string; status: number }> {
  const objectKey = buildR2StoreObjectKey(collection);
  const payload = JSON.stringify(envelope);

  if (env.PRODUCT_IMAGES) {
    try {
      await env.PRODUCT_IMAGES.put(objectKey, payload, {
        httpMetadata: {
          contentType: 'application/json; charset=utf-8',
          cacheControl: 'no-store',
        },
        customMetadata: {
          collection,
          version: String(envelope.version),
          updatedAt: envelope.updatedAt,
        },
      });
      return { ok: true };
    } catch {
      return {
        ok: false,
        code: 'R2_STORE_WRITE_FAILED',
        message: `Failed to save ${collection} into Cloudflare R2.`,
        status: 502,
      };
    }
  }

  const s3Creds = inspectR2S3Credentials(env);
  if (s3Creds.configured) {
    const bytes = new TextEncoder().encode(payload);
    const s3Res = await putObjectToR2S3({
      creds: s3Creds.creds,
      objectKey,
      body: bytes,
      contentType: 'application/json; charset=utf-8',
      cacheControl: 'no-store',
    });
    if (s3Res.ok === false) {
      return {
        ok: false,
        code: 'R2_STORE_WRITE_FAILED',
        message: `Failed to save ${collection} into Cloudflare R2 S3.`,
        status: 502,
      };
    }
    return { ok: true };
  }

  return {
    ok: false,
    code: 'R2_NOT_CONFIGURED',
    message: `Cloudflare R2 bucket (${DEFAULT_R2_BUCKET_NAME}) is not configured.`,
    status: 503,
  };
}

async function authenticateR2StoreAdminWorker(
  request: Request,
  env: Env,
  corsOrigin: string | null
): Promise<
  | { ok: true; staff: R2StoreStaffVerificationResult }
  | { ok: false; response: Response }
> {
  // 1. Cloudflare D1 HttpOnly session cookie (with Origin/Sec-Fetch-Site CSRF guard on mutations)
  if (env.DB && env.SESSION_SECRET) {
    try {
      await ensureWorkerD1Schema(env.DB);
      const d1Session = await authenticateSessionCookieD1({
        db: env.DB,
        cookieHeader: request.headers.get('cookie'),
        sessionSecret: env.SESSION_SECRET,
      });
      if (d1Session) {
        const isMutation = ['POST', 'PATCH', 'PUT', 'DELETE'].includes(request.method);
        const reqOrigin = request.headers.get('origin');
        const fetchSite = request.headers.get('sec-fetch-site');
        if (isMutation) {
          if (reqOrigin) {
            const allowedOrigin = resolveAllowedApiCorsOrigin(
              reqOrigin,
              new URL(request.url).origin,
              env.APP_URL
            );
            if (!allowedOrigin) {
              return {
                ok: false,
                response: scopedErrorResponse(
                  'CSRF_ORIGIN_DENIED',
                  'Untrusted cross-origin request rejected.',
                  403,
                  corsOrigin
                ),
              };
            }
          } else if (fetchSite === 'cross-site') {
            return {
              ok: false,
              response: scopedErrorResponse(
                'CSRF_SITE_DENIED',
                'Cross-site cookie mutation rejected.',
                403,
                corsOrigin
              ),
            };
          }
        }
        return {
          ok: true,
          staff: {
            ...d1Session.identity,
            adminDocExists: true,
          },
        };
      }
    } catch {
      // Fall through to Bearer token verification
    }
  }

  // 2. Bearer Firebase ID Token verified against D1 first, then Firestore fallback
  const authHeader = request.headers.get('authorization') || '';
  const idToken = authHeader.startsWith('Bearer ') ? authHeader.slice(7).trim() : '';
  if (!idToken) {
    return {
      ok: false,
      response: scopedErrorResponse(
        'UNAUTHORIZED',
        'অ্যাডমিন অ্যাকাউন্টে লগইন ছাড়া এই পরিবর্তন করা যাবে না।',
        401,
        corsOrigin
      ),
    };
  }

  const { projectId, firestoreDatabaseId } = getFirebaseRuntimeConfig(env);
  let decoded: VerifiedFirebaseToken;
  try {
    decoded = await verifyFirebaseIdTokenWorker(idToken, projectId);
  } catch {
    return {
      ok: false,
      response: scopedErrorResponse(
        'UNAUTHORIZED',
        'আপনার লগইন সেশন শেষ হয়ে গেছে। অনুগ্রহ করে পুনরায় লগইন করুন।',
        401,
        corsOrigin
      ),
    };
  }

  if (!decoded.email || !decoded.emailVerified) {
    return {
      ok: false,
      response: scopedErrorResponse(
        'UNVERIFIED_ADMIN',
        'ইমেইল ভেরিফায়েড না হলে এই পরিবর্তন সংরক্ষণ করা যাবে না।',
        403,
        corsOrigin
      ),
    };
  }

  if (env.DB) {
    try {
      await ensureWorkerD1Schema(env.DB);
      const d1Staff = await getActiveStaffFromD1(env.DB, {
        uid: decoded.uid,
        email: decoded.email,
      });
      if (d1Staff) {
        return {
          ok: true,
          staff: {
            ...d1Staff,
            adminDocExists: true,
          },
        };
      }
    } catch {
      // Fall back to Firestore authority resolver
    }
  }

  const staff = await resolveUnifiedStaffAuthorityWorker({
    idToken,
    callerUid: decoded.uid,
    callerEmail: decoded.email,
    projectId,
    firestoreDatabaseId,
    claimsRole: decoded.claimsRole,
    hrfStaffClaim: decoded.hrfStaffClaim,
    staffStatusClaim: decoded.staffStatusClaim,
  });

  if (staff.quotaExceeded) {
    return {
      ok: false,
      response: scopedErrorResponse(
        'FIRESTORE_QUOTA_UNAVAILABLE',
        'Firebase কোটা সীমার কারণে সাময়িকভাবে স্টাফ যাচাই সম্পন্ন হয়নি। অনুগ্রহ করে একটু পরে চেষ্টা করুন।',
        503,
        corsOrigin
      ),
    };
  }

  if (!staff.allowed) {
    return {
      ok: false,
      response: scopedErrorResponse(
        'PERMISSION_DENIED',
        'আপনার সক্রিয় অ্যাডমিন বা স্টাফ অনুমতি পাওয়া যায়নি।',
        403,
        corsOrigin
      ),
    };
  }

  return { ok: true, staff };
}

async function readStoreEnvelopePreferD1(
  env: Env,
  collection: R2StoreCollection
): Promise<
  | { ok: true; envelope: R2StoreCollectionEnvelope; provider: 'cloudflare-d1' | 'cloudflare-r2' }
  | { ok: false; code: string; message: string; status: number }
> {
  if (env.DB) {
    try {
      await ensureWorkerD1Schema(env.DB);
      const d1Env = await getD1StoreCollectionEnvelope(env.DB, collection);
      if (Object.keys(d1Env.items).length > 0) {
        return { ok: true, envelope: d1Env, provider: 'cloudflare-d1' };
      }
    } catch {
      // Fall back cleanly to R2 JSON envelope if D1 tables aren't migrated yet
    }
  }

  const r2Res = await readR2StoreEnvelopeWorker(env, collection);
  if (!r2Res.ok) {
    return r2Res;
  }
  return { ok: true, envelope: r2Res.envelope, provider: 'cloudflare-r2' };
}

async function mirrorItemsToD1BestEffort(
  env: Env,
  collection: R2StoreCollection,
  items: Array<{ id: string; data: Record<string, unknown> }>,
  actorEmail: string
): Promise<void> {
  if (!env.DB) return;
  try {
    await ensureWorkerD1Schema(env.DB);
  } catch {
    return;
  }
  for (const entry of items) {
    try {
      switch (collection) {
        case 'products':
          await upsertProductD1(env.DB, entry.id, entry.data, actorEmail);
          break;
        case 'categories':
          await upsertCategoryD1(env.DB, entry.id, entry.data);
          break;
        case 'occasions':
          await upsertOccasionD1(env.DB, entry.id, entry.data);
          break;
        case 'showrooms':
          await upsertOutletD1(env.DB, entry.id, entry.data);
          break;
        case 'hero_banners':
          await upsertHeroBannerD1(env.DB, entry.id, entry.data);
          break;
        case 'homepage_sections':
          await upsertHomepageSectionD1(env.DB, entry.id, entry.data);
          break;
        case 'greetings':
          await upsertGreetingD1(env.DB, entry.id, entry.data);
          break;
        case 'site_settings':
          await upsertSiteSettingsD1(env.DB, entry.data, entry.id);
          break;
        case 'seo_settings':
          await upsertSeoSettingsD1(env.DB, entry.id, entry.data);
          break;
        case 'ai_knowledge':
          await upsertAiKnowledgeD1(env.DB, entry.id, entry.data);
          break;
        case 'media':
          await upsertMediaItemD1(env.DB, entry.id, entry.data, actorEmail);
          break;
      }
    } catch {
      // Best-effort D1 mirror when updating R2 store envelope
    }
  }
}

async function handlePublicStoreSnapshotWorker(env: Env): Promise<Response> {
  const results = await Promise.all(
    R2_STORE_COLLECTIONS.map(async (col) => ({
      col,
      res: await readStoreEnvelopePreferD1(env, col),
    }))
  );

  const failed = results.find((entry) => entry.res.ok === false);
  if (failed && failed.res.ok === false) {
    return errorResponse(failed.res.code, failed.res.message, failed.res.status);
  }

  const collections = {} as Record<R2StoreCollection, R2StoreCollectionEnvelope>;
  let latestUpdatedAt = '';
  let usedD1 = false;
  for (const entry of results) {
    if (entry.res.ok) {
      collections[entry.col] = entry.res.envelope;
      if (entry.res.provider === 'cloudflare-d1') usedD1 = true;
      if (entry.res.envelope.updatedAt && entry.res.envelope.updatedAt > latestUpdatedAt) {
        latestUpdatedAt = entry.res.envelope.updatedAt;
      }
    }
  }

  return jsonResponse({
    ok: true,
    storageProvider: usedD1 ? 'cloudflare-d1+r2' : 'cloudflare-r2',
    updatedAt: latestUpdatedAt,
    collections,
  });
}

async function handlePublicStoreCollectionWorker(
  env: Env,
  rawCollection: string
): Promise<Response> {
  if (!isAllowedR2StoreCollection(rawCollection)) {
    return errorResponse(
      'INVALID_COLLECTION',
      `Collection "${rawCollection}" is not accessible via R2 store.`,
      404
    );
  }
  const readRes = await readStoreEnvelopePreferD1(env, rawCollection);
  if (readRes.ok === false) {
    return errorResponse(readRes.code, readRes.message, readRes.status);
  }
  return jsonResponse({
    ok: true,
    storageProvider: readRes.provider,
    collection: rawCollection,
    version: readRes.envelope.version,
    updatedAt: readRes.envelope.updatedAt,
    items: readRes.envelope.items,
    tombstones: readRes.envelope.tombstones,
  });
}

async function handleAdminStoreUpsertWorker(
  request: Request,
  env: Env,
  corsOrigin: string | null,
  rawCollection: string
): Promise<Response> {
  if (!isAllowedR2StoreCollection(rawCollection)) {
    return scopedErrorResponse(
      'INVALID_COLLECTION',
      `Collection "${rawCollection}" is not permitted for R2 store mutations.`,
      400,
      corsOrigin
    );
  }

  const auth = await authenticateR2StoreAdminWorker(request, env, corsOrigin);
  if (auth.ok === false) return auth.response;

  let body: {
    item?: Record<string, unknown>;
    items?: Array<Record<string, unknown>>;
    id?: string;
  };
  try {
    body = (await request.json()) as typeof body;
  } catch {
    return scopedErrorResponse('INVALID_REQUEST', 'Invalid JSON body.', 400, corsOrigin);
  }

  const rawList: Array<Record<string, unknown>> = Array.isArray(body?.items)
    ? body.items
    : body?.item && typeof body.item === 'object'
    ? [body.item]
    : [];

  if (rawList.length === 0) {
    return scopedErrorResponse(
      'MISSING_ITEMS',
      'সংরক্ষণের জন্য কমপক্ষে একটি বৈধ আইটেম পাঠাতে হবে।',
      400,
      corsOrigin
    );
  }
  if (rawList.length > 500) {
    return scopedErrorResponse(
      'TOO_MANY_ITEMS',
      'একসাথে সর্বোচ্চ ৫০০টি আইটেম সংরক্ষণ করা যাবে।',
      400,
      corsOrigin
    );
  }

  const readRes = await readR2StoreEnvelopeWorker(env, rawCollection);
  if (readRes.ok === false) {
    return scopedErrorResponse(readRes.code, readRes.message, readRes.status, corsOrigin);
  }

  const entries: Array<{ id: string; data: Record<string, unknown> }> = [];
  for (let i = 0; i < rawList.length; i++) {
    const rawItem = rawList[i];
    if (!rawItem || typeof rawItem !== 'object' || Array.isArray(rawItem)) {
      return scopedErrorResponse('INVALID_ITEM', 'Invalid item object.', 400, corsOrigin);
    }
    const candidateId =
      typeof rawItem.id === 'string' && rawItem.id.trim()
        ? rawItem.id.trim()
        : i === 0 && typeof body.id === 'string'
        ? body.id.trim()
        : '';
    if (!validateR2StoreId(candidateId)) {
      return scopedErrorResponse(
        'INVALID_RECORD_ID',
        `অবৈধ রেকর্ড আইডি: "${String(candidateId)}"`,
        400,
        corsOrigin
      );
    }

    const existingItem = readRes.envelope.items[candidateId];
    const permCheck = canMutateR2StoreRecord({
      staff: auth.staff,
      collection: rawCollection,
      action: existingItem ? 'update' : 'create',
      itemId: candidateId,
      incomingPatch: rawItem,
      existingItem,
    });
    if (!permCheck.ok) {
      return scopedErrorResponse(
        'PERMISSION_DENIED',
        permCheck.reason || 'এই পরিবর্তন করার অনুমতি নেই।',
        403,
        corsOrigin
      );
    }
    entries.push({ id: candidateId, data: rawItem });
  }

  try {
    const nextEnvelope = applyUpsertToR2Envelope(readRes.envelope, entries, {
      actorEmail: auth.staff.email,
    });
    const writeRes = await writeR2StoreEnvelopeWorker(env, rawCollection, nextEnvelope);
    if (writeRes.ok === false) {
      return scopedErrorResponse(writeRes.code, writeRes.message, writeRes.status, corsOrigin);
    }
    await mirrorItemsToD1BestEffort(
      env,
      rawCollection,
      entries.map((e) => ({ id: e.id, data: nextEnvelope.items[e.id] || e.data })),
      auth.staff.email
    );
    return scopedJsonResponse(
      {
        ok: true,
        storageProvider: env.DB ? 'cloudflare-d1+r2' : 'cloudflare-r2',
        collection: rawCollection,
        version: nextEnvelope.version,
        updatedAt: nextEnvelope.updatedAt,
        savedIds: entries.map((e) => e.id),
        envelope: nextEnvelope,
      },
      200,
      corsOrigin
    );
  } catch (err) {
    return scopedErrorResponse(
      'INVALID_ITEM_PAYLOAD',
      err instanceof Error ? err.message : 'আইটেম সংরক্ষণে ডেটা যাচাই ব্যর্থ হয়েছে।',
      400,
      corsOrigin
    );
  }
}

async function handleAdminStorePatchWorker(
  request: Request,
  env: Env,
  corsOrigin: string | null,
  rawCollection: string,
  rawId: string
): Promise<Response> {
  if (!isAllowedR2StoreCollection(rawCollection)) {
    return scopedErrorResponse('INVALID_COLLECTION', 'Unsupported R2 collection.', 400, corsOrigin);
  }
  if (!validateR2StoreId(rawId)) {
    return scopedErrorResponse('INVALID_RECORD_ID', 'Invalid record ID.', 400, corsOrigin);
  }

  const auth = await authenticateR2StoreAdminWorker(request, env, corsOrigin);
  if (auth.ok === false) return auth.response;

  let patch: Record<string, unknown>;
  try {
    patch = (await request.json()) as Record<string, unknown>;
  } catch {
    return scopedErrorResponse('INVALID_REQUEST', 'Invalid JSON body.', 400, corsOrigin);
  }

  if (!patch || typeof patch !== 'object' || Array.isArray(patch)) {
    return scopedErrorResponse('INVALID_ITEM_PAYLOAD', 'Patch body must be an object.', 400, corsOrigin);
  }

  const readRes = await readR2StoreEnvelopeWorker(env, rawCollection);
  if (readRes.ok === false) {
    return scopedErrorResponse(readRes.code, readRes.message, readRes.status, corsOrigin);
  }

  const existingItem = readRes.envelope.items[rawId];
  const permCheck = canMutateR2StoreRecord({
    staff: auth.staff,
    collection: rawCollection,
    action: existingItem ? 'update' : 'create',
    itemId: rawId,
    incomingPatch: patch,
    existingItem,
  });
  if (!permCheck.ok) {
    return scopedErrorResponse(
      'PERMISSION_DENIED',
      permCheck.reason || 'এই পরিবর্তন করার অনুমতি নেই।',
      403,
      corsOrigin
    );
  }

  try {
    const nextEnvelope = existingItem
      ? applyPatchToR2Envelope(readRes.envelope, rawId, patch, { actorEmail: auth.staff.email })
      : applyUpsertToR2Envelope(readRes.envelope, [{ id: rawId, data: { ...patch, id: rawId } }], {
          actorEmail: auth.staff.email,
        });
    const writeRes = await writeR2StoreEnvelopeWorker(env, rawCollection, nextEnvelope);
    if (writeRes.ok === false) {
      return scopedErrorResponse(writeRes.code, writeRes.message, writeRes.status, corsOrigin);
    }
    await mirrorItemsToD1BestEffort(
      env,
      rawCollection,
      [{ id: rawId, data: nextEnvelope.items[rawId] || patch }],
      auth.staff.email
    );
    return scopedJsonResponse(
      {
        ok: true,
        storageProvider: env.DB ? 'cloudflare-d1+r2' : 'cloudflare-r2',
        collection: rawCollection,
        id: rawId,
        version: nextEnvelope.version,
        updatedAt: nextEnvelope.updatedAt,
        envelope: nextEnvelope,
      },
      200,
      corsOrigin
    );
  } catch (err) {
    return scopedErrorResponse(
      'INVALID_ITEM_PAYLOAD',
      err instanceof Error ? err.message : 'আইটেম আপডেটে ডেটা যাচাই ব্যর্থ হয়েছে।',
      400,
      corsOrigin
    );
  }
}

async function handleAdminStoreDeleteWorker(
  request: Request,
  env: Env,
  corsOrigin: string | null,
  rawCollection: string,
  rawId: string
): Promise<Response> {
  if (!isAllowedR2StoreCollection(rawCollection)) {
    return scopedErrorResponse('INVALID_COLLECTION', 'Unsupported R2 collection.', 400, corsOrigin);
  }
  if (!validateR2StoreId(rawId)) {
    return scopedErrorResponse('INVALID_RECORD_ID', 'Invalid record ID.', 400, corsOrigin);
  }

  const auth = await authenticateR2StoreAdminWorker(request, env, corsOrigin);
  if (auth.ok === false) return auth.response;

  const permCheck = canMutateR2StoreRecord({
    staff: auth.staff,
    collection: rawCollection,
    action: 'delete',
    itemId: rawId,
  });
  if (!permCheck.ok) {
    return scopedErrorResponse(
      'PERMISSION_DENIED',
      permCheck.reason || 'এই রেকর্ড মুছে ফেলার অনুমতি নেই।',
      403,
      corsOrigin
    );
  }

  const readRes = await readR2StoreEnvelopeWorker(env, rawCollection);
  if (readRes.ok === false) {
    return scopedErrorResponse(readRes.code, readRes.message, readRes.status, corsOrigin);
  }

  const nextEnvelope = applyDeleteToR2Envelope(readRes.envelope, rawId);
  const writeRes = await writeR2StoreEnvelopeWorker(env, rawCollection, nextEnvelope);
  if (writeRes.ok === false) {
    return scopedErrorResponse(writeRes.code, writeRes.message, writeRes.status, corsOrigin);
  }
  if (env.DB) {
    try {
      switch (rawCollection) {
        case 'products':
          await deleteProductD1(env.DB, rawId);
          break;
        case 'categories':
          await deleteCategoryD1(env.DB, rawId);
          break;
        case 'occasions':
          await deleteOccasionD1(env.DB, rawId);
          break;
        case 'showrooms':
          await deleteOutletD1(env.DB, rawId);
          break;
        case 'hero_banners':
          await deleteHeroBannerD1(env.DB, rawId);
          break;
        case 'homepage_sections':
          await deleteHomepageSectionD1(env.DB, rawId);
          break;
        case 'greetings':
          await deleteGreetingD1(env.DB, rawId);
          break;
        case 'seo_settings':
          await deleteSeoSettingsD1(env.DB, rawId);
          break;
        case 'ai_knowledge':
          await deleteAiKnowledgeD1(env.DB, rawId);
          break;
        case 'media':
          await deleteMediaItemD1(env.DB, rawId);
          break;
      }
    } catch {
      // Best-effort D1 sync
    }
  }

  return scopedJsonResponse(
    {
      ok: true,
      storageProvider: env.DB ? 'cloudflare-d1+r2' : 'cloudflare-r2',
      collection: rawCollection,
      deletedId: rawId,
      version: nextEnvelope.version,
      updatedAt: nextEnvelope.updatedAt,
      envelope: nextEnvelope,
    },
    200,
    corsOrigin
  );
}

async function handleAdminStoreSyncWorker(
  request: Request,
  env: Env,
  corsOrigin: string | null
): Promise<Response> {
  const auth = await authenticateR2StoreAdminWorker(request, env, corsOrigin);
  if (auth.ok === false) return auth.response;

  let body: { collections?: Record<string, Array<Record<string, unknown>>> };
  try {
    body = (await request.json()) as typeof body;
  } catch {
    return scopedErrorResponse('INVALID_REQUEST', 'Invalid JSON body.', 400, corsOrigin);
  }

  if (!body?.collections || typeof body.collections !== 'object') {
    return scopedErrorResponse('MISSING_COLLECTIONS', 'Missing collections payload.', 400, corsOrigin);
  }

  const syncedCounts: Partial<Record<R2StoreCollection, number>> = {};
  const updatedEnvelopes: Partial<Record<R2StoreCollection, R2StoreCollectionEnvelope>> = {};

  for (const [colName, rawItems] of Object.entries(body.collections)) {
    if (!isAllowedR2StoreCollection(colName) || !Array.isArray(rawItems) || rawItems.length === 0) {
      continue;
    }
    const permCheck = canMutateR2StoreRecord({
      staff: auth.staff,
      collection: colName,
      action: 'create',
      itemId: String(rawItems[0]?.id || 'sync-item'),
      incomingPatch: rawItems[0],
    });
    if (!permCheck.ok) {
      continue;
    }
    const readRes = await readR2StoreEnvelopeWorker(env, colName);
    if (readRes.ok === false) {
      return scopedErrorResponse(readRes.code, readRes.message, readRes.status, corsOrigin);
    }

    const entries: Array<{ id: string; data: Record<string, unknown> }> = [];
    for (const item of rawItems.slice(0, 1000)) {
      if (item && typeof item === 'object' && validateR2StoreId(item.id)) {
        entries.push({ id: item.id, data: item });
      }
    }

    try {
      const merged = applyMergeMissingToR2Envelope(readRes.envelope, entries, {
        actorEmail: auth.staff.email,
      });
      if (merged.addedCount > 0 || !readRes.envelope.updatedAt) {
        const writeRes = await writeR2StoreEnvelopeWorker(env, colName, merged.envelope);
        if (writeRes.ok === false) {
          return scopedErrorResponse(writeRes.code, writeRes.message, writeRes.status, corsOrigin);
        }
        await mirrorItemsToD1BestEffort(env, colName, entries, auth.staff.email);
      }
      syncedCounts[colName] = merged.addedCount;
      updatedEnvelopes[colName] = merged.envelope;
    } catch {
      // Skip invalid sync record gracefully
    }
  }

  return scopedJsonResponse(
    {
      ok: true,
      storageProvider: env.DB ? 'cloudflare-d1+r2' : 'cloudflare-r2',
      syncedCounts,
      collections: updatedEnvelopes,
    },
    200,
    corsOrigin
  );
}

async function handleD1RestRoutesWorker(
  request: Request,
  env: Env,
  url: URL,
  corsOrigin: string | null
): Promise<Response | null> {
  try {
    return await handleD1RestRoutesWorkerInner(request, env, url, corsOrigin);
  } catch (err) {
    if (env.DB) {
      workerD1SchemaByDb.delete(env.DB);
    }
    const rawMsg = err instanceof Error ? err.message.slice(0, 220) : 'Database operation failed.';
    return scopedErrorResponse(
      'D1_QUERY_ERROR',
      rawMsg || 'Database operation failed.',
      500,
      corsOrigin
    );
  }
}

async function handleD1RestRoutesWorkerInner(
  request: Request,
  env: Env,
  url: URL,
  corsOrigin: string | null
): Promise<Response | null> {
  const path = url.pathname;
  const method = request.method;

  const requireD1 = async () => {
    if (!env.DB) {
      return scopedErrorResponse(
        'D1_NOT_CONFIGURED',
        'Cloudflare D1 database binding (DB) is not configured yet.',
        503,
        corsOrigin
      );
    }
    await ensureWorkerD1Schema(env.DB);
    return null;
  };

  const requirePerm = async (perm?: PermissionKey, superOnly = false) => {
    const auth = await authenticateR2StoreAdminWorker(request, env, corsOrigin);
    if (auth.ok === false) return auth;
    if (superOnly && !auth.staff.isSuperAdmin) {
      return {
        ok: false as const,
        response: scopedErrorResponse(
          'PERMISSION_DENIED',
          'Only a verified Super Admin can perform this action.',
          403,
          corsOrigin
        ),
      };
    }
    if (perm && !hasD1Permission(auth.staff, perm)) {
      return {
        ok: false as const,
        response: scopedErrorResponse(
          'PERMISSION_DENIED',
          'Insufficient administrative permission.',
          403,
          corsOrigin
        ),
      };
    }
    return auth;
  };

  // Fixed-folder upload routes
  if (path === '/api/uploads/product' && method === 'POST') {
    return handleMediaUploadWorker(request, env, url, corsOrigin, { folder: 'products' });
  }
  if (path === '/api/uploads/outlet' && method === 'POST') {
    return handleMediaUploadWorker(request, env, url, corsOrigin, { folder: 'showrooms' });
  }
  if (path === '/api/uploads/category' && method === 'POST') {
    return handleMediaUploadWorker(request, env, url, corsOrigin, { folder: 'categories' });
  }
  if (path === '/api/uploads/banner' && method === 'POST') {
    return handleMediaUploadWorker(request, env, url, corsOrigin, { folder: 'banners' });
  }

  // Auth routes
  if (path === '/api/auth/login' && method === 'POST') {
    const missing = await requireD1();
    if (missing) return missing;
    if (!env.SESSION_SECRET || env.SESSION_SECRET.trim().length < 16) {
      return scopedErrorResponse(
        'SESSION_SECRET_MISSING',
        'Worker SESSION_SECRET is not configured.',
        503,
        corsOrigin
      );
    }
    const clientIp =
      request.headers.get('cf-connecting-ip')?.trim() ||
      request.headers.get('x-forwarded-for')?.split(',')[0]?.trim() ||
      'worker-ip';
    const rate = checkAdminRateLimit(`login:${clientIp}`);
    if (rate.allowed === false) {
      return scopedErrorResponse(rate.code, rate.message, rate.status, corsOrigin, {
        retryAfterSec: rate.retryAfterSec,
      });
    }
    const body = (await request.json().catch(() => ({}))) as {
      identifier?: string;
      email?: string;
      username?: string;
      password?: string;
    };
    const identifier = String(body.identifier || body.email || body.username || '').trim();
    const password = String(body.password || '');
    const loginRes = await loginAdminWithPasswordD1({
      db: env.DB!,
      identifier,
      password,
      sessionSecret: env.SESSION_SECRET,
    });
    if (loginRes.ok === false) {
      return scopedErrorResponse(loginRes.code, loginRes.message, loginRes.status, corsOrigin);
    }
    const isHttps = url.protocol === 'https:';
    return scopedJsonResponse(
      {
        ok: true,
        user: {
          uid: loginRes.identity.uid,
          email: loginRes.identity.email,
          username: loginRes.identity.username,
          displayName: loginRes.identity.displayName,
          role: loginRes.identity.role,
          permissions: loginRes.identity.permissions,
        },
        expiresAt: loginRes.expiresAt,
      },
      200,
      corsOrigin,
      { 'Set-Cookie': buildSessionCookieHeader(loginRes.token, isHttps) }
    );
  }

  if (path === '/api/auth/logout' && method === 'POST') {
    if (env.DB && env.SESSION_SECRET) {
      await ensureWorkerD1Schema(env.DB).catch(() => undefined);
      await revokeAdminSessionD1({
        db: env.DB,
        cookieHeader: request.headers.get('cookie'),
        sessionSecret: env.SESSION_SECRET,
      }).catch(() => false);
    }
    const isHttps = url.protocol === 'https:';
    return scopedJsonResponse({ ok: true }, 200, corsOrigin, {
      'Set-Cookie': buildLogoutCookieHeader(isHttps),
    });
  }

  if (path === '/api/auth/me' && method === 'GET') {
    const auth = await authenticateR2StoreAdminWorker(request, env, corsOrigin);
    if (auth.ok === false) return auth.response;
    const extraInfo =
      env.DB
        ? await (async () => {
            await ensureWorkerD1Schema(env.DB!);
            return getActiveStaffFromD1(env.DB!, {
              uid: auth.staff.uid,
              email: auth.staff.email,
            });
          })().catch(() => null)
        : null;
    return scopedJsonResponse(
      {
        ok: true,
        user: {
          uid: auth.staff.uid,
          email: auth.staff.email,
          username: extraInfo?.username || '',
          displayName: extraInfo?.displayName || auth.staff.email,
          role: auth.staff.role,
          permissions: auth.staff.permissions,
          isSuperAdmin: auth.staff.isSuperAdmin,
          isPrimarySuperAdmin: auth.staff.isPrimarySuperAdmin,
        },
      },
      200,
      corsOrigin
    );
  }

  if (path === '/api/auth/set-password' && method === 'POST') {
    const missing = await requireD1();
    if (missing) return missing;
    const auth = await authenticateR2StoreAdminWorker(request, env, corsOrigin);
    if (auth.ok === false) return auth.response;
    const body = (await request.json().catch(() => ({}))) as {
      targetUidOrEmail?: string;
      newPassword?: string;
    };
    const target = (body.targetUidOrEmail || auth.staff.email).trim();
    if (target.toLowerCase() !== auth.staff.email.toLowerCase() && !auth.staff.isSuperAdmin) {
      return scopedErrorResponse('PERMISSION_DENIED', 'Cannot change another account password.', 403, corsOrigin);
    }
    const res = await setAdminPasswordD1({
      db: env.DB!,
      targetUidOrEmail: target,
      newPassword: String(body.newPassword || ''),
    });
    if (!res.ok) {
      return scopedErrorResponse('VALIDATION_ERROR', res.message || 'Password update failed.', 400, corsOrigin);
    }
    return scopedJsonResponse({ ok: true }, 200, corsOrigin);
  }

  // Products CRUD
  if (path === '/api/products') {
    if (method === 'GET') {
      const includeHidden = url.searchParams.get('includeHidden') === '1';
      if (includeHidden) {
        const auth = await requirePerm('products_view');
        if (auth.ok === false) return auth.response;
      }
      if (env.DB) {
        await ensureWorkerD1Schema(env.DB);
        const items = await queryProductsD1(env.DB, {
          includeHidden,
          category: url.searchParams.get('category') || undefined,
          search: url.searchParams.get('search') || undefined,
          limit: Number(url.searchParams.get('limit') || 500),
          offset: Number(url.searchParams.get('offset') || 0),
        });
        return scopedJsonResponse({ ok: true, items, total: items.length }, 200, corsOrigin);
      }
      const r2Res = await readR2StoreEnvelopeWorker(env, 'products');
      if (r2Res.ok === false) return scopedErrorResponse(r2Res.code, r2Res.message, r2Res.status, corsOrigin);
      const all = Object.values(r2Res.envelope.items);
      const filtered = includeHidden ? all : all.filter((p) => p.deleted !== true && p.visible !== false);
      return scopedJsonResponse({ ok: true, items: filtered, total: filtered.length }, 200, corsOrigin);
    }
    if (method === 'POST') {
      const missing = await requireD1();
      if (missing) return missing;
      const auth = await requirePerm('products_add');
      if (auth.ok === false) return auth.response;
      const body = (await request.json().catch(() => ({}))) as Record<string, unknown>;
      const id = String(body.id || `prod-${Date.now()}`).trim();
      if (!isValidD1RecordId(id)) {
        return scopedErrorResponse('INVALID_RECORD_ID', 'Invalid product ID.', 400, corsOrigin);
      }
      const saved = await upsertProductD1(env.DB!, id, body, auth.staff.email);
      await recordActivityLogD1(env.DB!, {
        adminUid: auth.staff.uid,
        adminEmail: auth.staff.email,
        action: 'create',
        module: 'products',
        recordId: id,
      });
      return scopedJsonResponse({ ok: true, item: saved }, 201, corsOrigin);
    }
  }

  const productMatch = path.match(/^\/api\/products\/([a-zA-Z0-9_-]{1,128})$/);
  if (productMatch) {
    const id = productMatch[1];
    if (method === 'GET') {
      if (env.DB) {
        await ensureWorkerD1Schema(env.DB);
        const item = await getProductByIdD1(env.DB, id);
        if (!item) return scopedErrorResponse('NOT_FOUND', 'Product not found.', 404, corsOrigin);
        return scopedJsonResponse({ ok: true, item }, 200, corsOrigin);
      }
      const r2Res = await readR2StoreEnvelopeWorker(env, 'products');
      if (r2Res.ok === false) return scopedErrorResponse(r2Res.code, r2Res.message, r2Res.status, corsOrigin);
      const found = r2Res.envelope.items[id] || Object.values(r2Res.envelope.items).find((p) => p.slug === id);
      if (!found) return scopedErrorResponse('NOT_FOUND', 'Product not found.', 404, corsOrigin);
      return scopedJsonResponse({ ok: true, item: found }, 200, corsOrigin);
    }
    if (method === 'PATCH') {
      const missing = await requireD1();
      if (missing) return missing;
      const auth = await requirePerm('products_edit');
      if (auth.ok === false) return auth.response;
      const body = (await request.json().catch(() => ({}))) as Record<string, unknown>;
      const saved = await upsertProductD1(env.DB!, id, body, auth.staff.email);
      await recordActivityLogD1(env.DB!, {
        adminUid: auth.staff.uid,
        adminEmail: auth.staff.email,
        action: 'update',
        module: 'products',
        recordId: id,
      });
      return scopedJsonResponse({ ok: true, item: saved }, 200, corsOrigin);
    }
    if (method === 'DELETE') {
      const missing = await requireD1();
      if (missing) return missing;
      const auth = await requirePerm('products_delete');
      if (auth.ok === false) return auth.response;
      const deleted = await deleteProductD1(env.DB!, id);
      if (!deleted) return scopedErrorResponse('NOT_FOUND', 'Product not found.', 404, corsOrigin);
      await recordActivityLogD1(env.DB!, {
        adminUid: auth.staff.uid,
        adminEmail: auth.staff.email,
        action: 'delete',
        module: 'products',
        recordId: id,
      });
      return scopedJsonResponse({ ok: true, deletedId: id }, 200, corsOrigin);
    }
  }

  // Categories CRUD
  if (path === '/api/categories') {
    if (method === 'GET') {
      const missing = await requireD1();
      if (missing) return missing;
      const includeHidden = url.searchParams.get('includeHidden') === '1';
      if (includeHidden) {
        const auth = await requirePerm('categories_manage');
        if (auth.ok === false) return auth.response;
      }
      const items = await queryCategoriesD1(env.DB!, includeHidden);
      return scopedJsonResponse({ ok: true, items }, 200, corsOrigin);
    }
    if (method === 'POST') {
      const missing = await requireD1();
      if (missing) return missing;
      const auth = await requirePerm('categories_manage');
      if (auth.ok === false) return auth.response;
      const body = (await request.json().catch(() => ({}))) as Record<string, unknown>;
      const id = String(body.id || body.slug || `cat-${Date.now()}`).trim();
      await upsertCategoryD1(env.DB!, id, body);
      return scopedJsonResponse({ ok: true, id }, 201, corsOrigin);
    }
  }
  const catMatch = path.match(/^\/api\/categories\/([a-zA-Z0-9_-]{1,128})$/);
  if (catMatch) {
    const missing = await requireD1();
    if (missing) return missing;
    const id = catMatch[1];
    if (method === 'PATCH') {
      const auth = await requirePerm('categories_manage');
      if (auth.ok === false) return auth.response;
      const body = (await request.json().catch(() => ({}))) as Record<string, unknown>;
      await upsertCategoryD1(env.DB!, id, body);
      return scopedJsonResponse({ ok: true, id }, 200, corsOrigin);
    }
    if (method === 'DELETE') {
      const auth = await requirePerm('categories_manage');
      if (auth.ok === false) return auth.response;
      const deleted = await deleteCategoryD1(env.DB!, id);
      return scopedJsonResponse({ ok: true, deleted }, 200, corsOrigin);
    }
  }

  // Outlets CRUD
  if (path === '/api/outlets') {
    if (method === 'GET') {
      const missing = await requireD1();
      if (missing) return missing;
      const includeHidden = url.searchParams.get('includeHidden') === '1';
      if (includeHidden) {
        const auth = await requirePerm('showrooms_manage');
        if (auth.ok === false) return auth.response;
      }
      const items = await queryOutletsD1(env.DB!, includeHidden);
      return scopedJsonResponse({ ok: true, items }, 200, corsOrigin);
    }
    if (method === 'POST') {
      const missing = await requireD1();
      if (missing) return missing;
      const auth = await requirePerm('showrooms_manage');
      if (auth.ok === false) return auth.response;
      const body = (await request.json().catch(() => ({}))) as Record<string, unknown>;
      const id = String(body.id || `sr-${Date.now()}`).trim();
      await upsertOutletD1(env.DB!, id, body);
      return scopedJsonResponse({ ok: true, id }, 201, corsOrigin);
    }
  }
  const outletMatch = path.match(/^\/api\/outlets\/([a-zA-Z0-9_-]{1,128})$/);
  if (outletMatch) {
    const missing = await requireD1();
    if (missing) return missing;
    const id = outletMatch[1];
    if (method === 'PATCH') {
      const auth = await requirePerm('showrooms_manage');
      if (auth.ok === false) return auth.response;
      const body = (await request.json().catch(() => ({}))) as Record<string, unknown>;
      await upsertOutletD1(env.DB!, id, body);
      return scopedJsonResponse({ ok: true, id }, 200, corsOrigin);
    }
    if (method === 'DELETE') {
      const auth = await requirePerm('showrooms_manage');
      if (auth.ok === false) return auth.response;
      const deleted = await deleteOutletD1(env.DB!, id);
      return scopedJsonResponse({ ok: true, deleted }, 200, corsOrigin);
    }
  }

  // Settings & Banners
  if (path === '/api/settings') {
    const missing = await requireD1();
    if (missing) return missing;
    if (method === 'GET') {
      const settings = await getSiteSettingsD1(env.DB!);
      return scopedJsonResponse({ ok: true, settings }, 200, corsOrigin);
    }
    if (method === 'PATCH') {
      const auth = await requirePerm('settings_view');
      if (auth.ok === false) return auth.response;
      const body = (await request.json().catch(() => ({}))) as Record<string, unknown>;
      await upsertSiteSettingsD1(env.DB!, body);
      return scopedJsonResponse({ ok: true }, 200, corsOrigin);
    }
  }

  if (path === '/api/banners') {
    const missing = await requireD1();
    if (missing) return missing;
    if (method === 'GET') {
      const includeHidden = url.searchParams.get('includeHidden') === '1';
      if (includeHidden) {
        const auth = await requirePerm('banners_manage');
        if (auth.ok === false) return auth.response;
      }
      const items = await queryHeroBannersD1(env.DB!, includeHidden);
      return scopedJsonResponse({ ok: true, items }, 200, corsOrigin);
    }
  }

  // Jobs, Applications, Status Tracker & Exam Templates
  if (path === '/api/jobs') {
    const missing = await requireD1();
    if (missing) return missing;
    if (method === 'GET') {
      const includeHidden = url.searchParams.get('includeHidden') === '1';
      if (includeHidden) {
        const auth = await requirePerm('recruitment_manage');
        if (auth.ok === false) return auth.response;
      }
      const items = await queryJobsD1(env.DB!, includeHidden);
      const inactiveIds = includeHidden ? [] : await queryInactiveJobIdsD1(env.DB!);
      return scopedJsonResponse({ ok: true, items, inactiveIds }, 200, corsOrigin);
    }
    if (method === 'POST') {
      const auth = await requirePerm('recruitment_manage');
      if (auth.ok === false) return auth.response;
      const body = (await request.json().catch(() => ({}))) as Record<string, unknown>;
      const id = String(body.id || `job_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`).trim();
      if (!isValidD1RecordId(id)) {
        return scopedErrorResponse('INVALID_RECORD_ID', 'Invalid job circular ID.', 400, corsOrigin);
      }
      const fallbackJob =
        body.fallbackJob && typeof body.fallbackJob === 'object'
          ? (body.fallbackJob as Record<string, unknown>)
          : undefined;
      const jobData = { ...body };
      delete jobData.fallbackJob;
      const item = await upsertJobD1(env.DB!, id, jobData, auth.staff.email, fallbackJob);
      await recordActivityLogD1(env.DB!, {
        adminUid: auth.staff.uid,
        adminEmail: auth.staff.email,
        action: 'create',
        module: 'jobPostings',
        recordId: id,
        details: { title: item.title, status: item.status },
      });
      return scopedJsonResponse({ ok: true, id, item }, 201, corsOrigin);
    }
  }
  const jobMatch = path.match(/^\/api\/jobs\/([a-zA-Z0-9_-]{1,128})$/);
  if (jobMatch) {
    const missing = await requireD1();
    if (missing) return missing;
    const idOrSlug = jobMatch[1];
    if (method === 'GET') {
      const includeHidden = url.searchParams.get('includeHidden') === '1';
      if (includeHidden) {
        const auth = await requirePerm('recruitment_manage');
        if (auth.ok === false) return auth.response;
      }
      const item = await getJobBySlugOrIdD1(env.DB!, idOrSlug, includeHidden);
      if (!item) {
        const inactive = !includeHidden && (await isJobInactiveInD1(env.DB!, idOrSlug));
        return scopedErrorResponse(
          inactive ? 'JOB_INACTIVE' : 'NOT_FOUND',
          inactive ? 'This job circular is no longer active.' : 'Job circular not found.',
          404,
          corsOrigin
        );
      }
      return scopedJsonResponse({ ok: true, item }, 200, corsOrigin);
    }
    if (method === 'PATCH') {
      const auth = await requirePerm('recruitment_manage');
      if (auth.ok === false) return auth.response;
      const body = (await request.json().catch(() => ({}))) as Record<string, unknown>;
      const fallbackJob =
        body.fallbackJob && typeof body.fallbackJob === 'object'
          ? (body.fallbackJob as Record<string, unknown>)
          : undefined;
      const patchData = { ...body };
      delete patchData.fallbackJob;
      const item = await upsertJobD1(env.DB!, idOrSlug, patchData, auth.staff.email, fallbackJob);
      await recordActivityLogD1(env.DB!, {
        adminUid: auth.staff.uid,
        adminEmail: auth.staff.email,
        action: 'update',
        module: 'jobPostings',
        recordId: idOrSlug,
        details: { status: item.status, deleted: item.deleted },
      });
      return scopedJsonResponse({ ok: true, id: idOrSlug, item }, 200, corsOrigin);
    }
    if (method === 'DELETE') {
      const hardDelete = url.searchParams.get('hard') === '1';
      const auth = await requirePerm('recruitment_manage', hardDelete);
      if (auth.ok === false) return auth.response;
      const body = (await request.json().catch(() => ({}))) as Record<string, unknown>;
      const fallbackJob =
        body.fallbackJob && typeof body.fallbackJob === 'object'
          ? (body.fallbackJob as Record<string, unknown>)
          : undefined;
      const res = await deleteJobD1(env.DB!, idOrSlug, hardDelete, fallbackJob);
      await recordActivityLogD1(env.DB!, {
        adminUid: auth.staff.uid,
        adminEmail: auth.staff.email,
        action: res.mode === 'deleted' ? 'delete' : 'archive',
        module: 'jobPostings',
        recordId: idOrSlug,
      });
      return scopedJsonResponse({ ok: true, deletedId: idOrSlug, mode: res.mode }, 200, corsOrigin);
    }
  }

  if (path === '/api/applications/status' && (method === 'GET' || method === 'POST')) {
    const missing = await requireD1();
    if (missing) return missing;
    const clientIp =
      request.headers.get('cf-connecting-ip')?.trim() ||
      request.headers.get('x-forwarded-for')?.split(',')[0]?.trim() ||
      'worker-ip';
    const rate = checkAdminRateLimit(`app_status:${clientIp}`);
    if (rate.allowed === false) {
      return scopedErrorResponse(rate.code, rate.message, rate.status, corsOrigin);
    }
    const body =
      method === 'POST'
        ? ((await request.json().catch(() => ({}))) as Record<string, unknown>)
        : {};
    const code = String(url.searchParams.get('code') || body.code || '').trim().toUpperCase();
    const mobile = String(url.searchParams.get('mobile') || body.mobile || '').trim();
    if (!code || !mobile) {
      return scopedErrorResponse(
        'VALIDATION_ERROR',
        'Application ID and mobile number are required.',
        400,
        corsOrigin
      );
    }
    const lookup = await lookupApplicationStatusD1(env.DB!, code, mobile);
    if (lookup.ok === false) {
      if (lookup.code === 'MOBILE_MISMATCH') {
        return scopedErrorResponse(
          'MOBILE_MISMATCH',
          'Application ID and mobile number do not match.',
          403,
          corsOrigin
        );
      }
      return scopedErrorResponse(
        'NOT_FOUND',
        'Application ID not found.',
        404,
        corsOrigin
      );
    }
    return scopedJsonResponse({ ok: true, summary: lookup.summary }, 200, corsOrigin);
  }

  if (path === '/api/applications') {
    const missing = await requireD1();
    if (missing) return missing;
    if (method === 'GET') {
      const auth = await requirePerm('recruitment_manage');
      if (auth.ok === false) return auth.response;
      const items = await queryApplicationsD1(env.DB!);
      return scopedJsonResponse({ ok: true, items }, 200, corsOrigin);
    }
    if (method === 'POST') {
      const clientIp =
        request.headers.get('cf-connecting-ip')?.trim() ||
        request.headers.get('x-forwarded-for')?.split(',')[0]?.trim() ||
        'worker-ip';
      const rate = checkAdminRateLimit(`apply:${clientIp}`);
      if (rate.allowed === false) {
        return scopedErrorResponse(rate.code, rate.message, rate.status, corsOrigin);
      }
      const body = (await request.json().catch(() => ({}))) as Record<string, unknown>;
      try {
        const result = await submitApplicationD1(env.DB!, body);
        return scopedJsonResponse(
          {
            ok: true,
            id: result.id,
            applicationCode: result.applicationCode,
            item: result.item,
          },
          201,
          corsOrigin
        );
      } catch (err) {
        if (err instanceof RecruitmentD1Error) {
          return scopedErrorResponse(err.code, err.message, err.status, corsOrigin);
        }
        throw err;
      }
    }
  }

  const appMatch = path.match(/^\/api\/applications\/([a-zA-Z0-9_-]{1,128})$/);
  if (appMatch) {
    const missing = await requireD1();
    if (missing) return missing;
    const appId = appMatch[1];
    if (method === 'PATCH') {
      const auth = await requirePerm('recruitment_manage');
      if (auth.ok === false) return auth.response;
      const body = (await request.json().catch(() => ({}))) as Record<string, unknown>;
      const fallbackApplication =
        body.fallbackApplication && typeof body.fallbackApplication === 'object'
          ? (body.fallbackApplication as Record<string, unknown>)
          : undefined;
      const updated = await updateApplicationD1(env.DB!, appId, {
        status: typeof body.status === 'string' ? body.status : undefined,
        shortlisted: typeof body.shortlisted === 'boolean' ? body.shortlisted : undefined,
        adminNotes: typeof body.adminNotes === 'string' ? body.adminNotes : undefined,
        notes: typeof body.notes === 'string' ? body.notes : undefined,
        reviewedBy:
          typeof body.reviewedBy === 'string' ? body.reviewedBy : auth.staff.email,
        reviewedAt:
          typeof body.reviewedAt === 'string' ? body.reviewedAt : new Date().toISOString(),
        statusHistory: Array.isArray(body.statusHistory) ? body.statusHistory : undefined,
        exam:
          body.exam && typeof body.exam === 'object'
            ? (body.exam as Record<string, unknown>)
            : body.exam === null
            ? null
            : undefined,
        interview:
          body.interview && typeof body.interview === 'object'
            ? (body.interview as Record<string, unknown>)
            : body.interview === null
            ? null
            : undefined,
        archived: typeof body.archived === 'boolean' ? body.archived : undefined,
        deleted: typeof body.deleted === 'boolean' ? body.deleted : undefined,
        fallbackApplication,
      });
      if (!updated) {
        return scopedErrorResponse('NOT_FOUND', 'Application record not found.', 404, corsOrigin);
      }
      await recordActivityLogD1(env.DB!, {
        adminUid: auth.staff.uid,
        adminEmail: auth.staff.email,
        action: 'update',
        module: 'jobApplications',
        recordId: appId,
        details: { status: updated.status },
      });
      return scopedJsonResponse({ ok: true, id: appId, item: updated }, 200, corsOrigin);
    }
    if (method === 'DELETE') {
      const auth = await requirePerm('recruitment_manage', true);
      if (auth.ok === false) return auth.response;
      const body = (await request.json().catch(() => ({}))) as {
        applicationCode?: string;
        jobId?: string;
        mobile?: string;
        nidNumber?: string;
      };
      await deleteApplicationD1(env.DB!, appId, body);
      await recordActivityLogD1(env.DB!, {
        adminUid: auth.staff.uid,
        adminEmail: auth.staff.email,
        action: 'delete',
        module: 'jobApplications',
        recordId: appId,
      });
      return scopedJsonResponse({ ok: true, deletedId: appId }, 200, corsOrigin);
    }
  }

  if (path === '/api/job-exams') {
    const missing = await requireD1();
    if (missing) return missing;
    if (method === 'GET') {
      const auth = await requirePerm('recruitment_manage');
      if (auth.ok === false) return auth.response;
      const items = await queryJobExamsD1(env.DB!);
      return scopedJsonResponse({ ok: true, items }, 200, corsOrigin);
    }
    if (method === 'POST') {
      const auth = await requirePerm('recruitment_manage');
      if (auth.ok === false) return auth.response;
      const body = (await request.json().catch(() => ({}))) as Record<string, unknown>;
      const id = String(
        body.id || `exam_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`
      ).trim();
      if (!isValidD1RecordId(id)) {
        return scopedErrorResponse('INVALID_RECORD_ID', 'Invalid exam ID.', 400, corsOrigin);
      }
      const item = await upsertJobExamD1(env.DB!, id, body, auth.staff.email);
      await recordActivityLogD1(env.DB!, {
        adminUid: auth.staff.uid,
        adminEmail: auth.staff.email,
        action: 'create',
        module: 'jobExams',
        recordId: id,
        details: { title: item.title, jobId: item.jobId },
      });
      return scopedJsonResponse({ ok: true, id, item }, 201, corsOrigin);
    }
  }
  const examMatch = path.match(/^\/api\/job-exams\/([a-zA-Z0-9_-]{1,128})$/);
  if (examMatch && method === 'DELETE') {
    const missing = await requireD1();
    if (missing) return missing;
    const auth = await requirePerm('recruitment_manage', true);
    if (auth.ok === false) return auth.response;
    const examId = examMatch[1];
    await deleteJobExamD1(env.DB!, examId);
    await recordActivityLogD1(env.DB!, {
      adminUid: auth.staff.uid,
      adminEmail: auth.staff.email,
      action: 'delete',
      module: 'jobExams',
      recordId: examId,
    });
    return scopedJsonResponse({ ok: true, deletedId: examId }, 200, corsOrigin);
  }

  // Complaints & Contact
  if (path === '/api/complaints') {
    const missing = await requireD1();
    if (missing) return missing;
    if (method === 'GET') {
      const auth = await requirePerm('complaints_manage');
      if (auth.ok === false) return auth.response;
      const items = await queryComplaintsD1(env.DB!);
      return scopedJsonResponse({ ok: true, items }, 200, corsOrigin);
    }
    if (method === 'POST') {
      const clientIp =
        request.headers.get('cf-connecting-ip')?.trim() ||
        request.headers.get('x-forwarded-for')?.split(',')[0]?.trim() ||
        'worker-ip';
      const rate = checkAdminRateLimit(`complaint:${clientIp}`);
      if (rate.allowed === false) {
        return scopedErrorResponse(rate.code, rate.message, rate.status, corsOrigin);
      }
      const body = (await request.json().catch(() => ({}))) as Record<string, unknown>;
      const customerName = String(body.customerName || body.name || '').trim();
      const phone = String(body.phone || '').trim();
      const message = String(body.message || '').trim();
      if (!customerName || !phone || !message) {
        return scopedErrorResponse('VALIDATION_ERROR', 'Name, phone, and message are required.', 400, corsOrigin);
      }
      const requestedId = typeof body.id === 'string' ? body.id.trim() : '';
      const id =
        requestedId && isValidD1RecordId(requestedId)
          ? requestedId
          : `cmp_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
      const rawRef = typeof body.referenceCode === 'string' ? body.referenceCode.trim() : '';
      const referenceCode =
        rawRef && /^[A-Z0-9-]{4,32}$/.test(rawRef)
          ? rawRef
          : `HRF-${Math.random().toString(36).slice(2, 8).toUpperCase()}`;
      await createComplaintD1(env.DB!, {
        id,
        referenceCode,
        customerName,
        phone,
        email: String(body.email || '').trim(),
        category: String(body.category || 'General'),
        showroomId: String(body.showroomId || 'general'),
        showroomName: String(body.showroomName || 'General'),
        message,
        attachmentImage: String(body.attachmentImage || ''),
      });
      return scopedJsonResponse({ ok: true, id, referenceCode }, 201, corsOrigin);
    }
  }
  const cmpMatch = path.match(/^\/api\/complaints\/([a-zA-Z0-9_-]{1,128})$/);
  if (cmpMatch) {
    const complaintId = cmpMatch[1];
    if (method === 'PATCH') {
      const missing = await requireD1();
      if (missing) return missing;
      const auth = await requirePerm('complaints_manage');
      if (auth.ok === false) return auth.response;
      const body = (await request.json().catch(() => ({}))) as {
        status?: string;
        priority?: string;
        adminNote?: string;
        complaint?: Record<string, unknown>;
      };
      const fb = body.complaint && typeof body.complaint === 'object' ? body.complaint : undefined;
      const updated = await updateComplaintD1(env.DB!, complaintId, {
        status: typeof body.status === 'string' ? body.status : undefined,
        priority: typeof body.priority === 'string' ? body.priority : undefined,
        adminNote: typeof body.adminNote === 'string' ? body.adminNote : undefined,
        fallbackComplaint: fb
          ? {
              referenceCode: typeof fb.referenceCode === 'string' ? fb.referenceCode : undefined,
              customerName: typeof fb.customerName === 'string' ? fb.customerName : undefined,
              phone: typeof fb.phone === 'string' ? fb.phone : undefined,
              email: typeof fb.email === 'string' ? fb.email : undefined,
              category: typeof fb.category === 'string' ? fb.category : undefined,
              showroomId: typeof fb.showroomId === 'string' ? fb.showroomId : undefined,
              showroomName: typeof fb.showroomName === 'string' ? fb.showroomName : undefined,
              message: typeof fb.message === 'string' ? fb.message : undefined,
              attachmentImage:
                typeof fb.attachmentImage === 'string' ? fb.attachmentImage : undefined,
              createdAt: typeof fb.createdAt === 'string' ? fb.createdAt : undefined,
            }
          : undefined,
      });
      if (!updated) return scopedErrorResponse('NOT_FOUND', 'Complaint not found.', 404, corsOrigin);
      await recordActivityLogD1(env.DB!, {
        adminUid: auth.staff.uid,
        adminEmail: auth.staff.email,
        action: 'update',
        module: 'complaints',
        recordId: complaintId,
        details: {
          status: body.status,
          priority: body.priority,
        },
      });
      return scopedJsonResponse({ ok: true, id: complaintId }, 200, corsOrigin);
    }
    if (method === 'DELETE') {
      const missing = await requireD1();
      if (missing) return missing;
      const auth = await requirePerm(undefined, true);
      if (auth.ok === false) return auth.response;
      await deleteComplaintD1(env.DB!, complaintId);
      await recordActivityLogD1(env.DB!, {
        adminUid: auth.staff.uid,
        adminEmail: auth.staff.email,
        action: 'delete',
        module: 'complaints',
        recordId: complaintId,
      });
      return scopedJsonResponse({ ok: true, deletedId: complaintId }, 200, corsOrigin);
    }
  }

  if (path === '/api/contact' && method === 'POST') {
    const missing = await requireD1();
    if (missing) return missing;
    const clientIp =
      request.headers.get('cf-connecting-ip')?.trim() ||
      request.headers.get('x-forwarded-for')?.split(',')[0]?.trim() ||
      'worker-ip';
    const rate = checkAdminRateLimit(`contact:${clientIp}`);
    if (rate.allowed === false) {
      return scopedErrorResponse(rate.code, rate.message, rate.status, corsOrigin);
    }
    const body = (await request.json().catch(() => ({}))) as Record<string, unknown>;
    const customerName = String(body.name || body.customerName || '').trim();
    const phone = String(body.phone || '').trim();
    const message = String(body.message || '').trim();
    if (!customerName || !message) {
      return scopedErrorResponse('VALIDATION_ERROR', 'Name and message are required.', 400, corsOrigin);
    }
    const id = `cnt_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
    const referenceCode = `HRF-CNT-${Math.floor(100000 + Math.random() * 900000)}`;
    await createComplaintD1(env.DB!, {
      id,
      referenceCode,
      customerName,
      phone: phone || 'N/A',
      email: String(body.email || '').trim(),
      category: 'Contact Inquiry',
      showroomId: 'general',
      showroomName: 'General',
      message,
    });
    return scopedJsonResponse({ ok: true, id, referenceCode }, 201, corsOrigin);
  }

  // Admins RBAC management in D1
  if (path === '/api/admins') {
    const missing = await requireD1();
    if (missing) return missing;
    if (method === 'GET') {
      const auth = await authenticateR2StoreAdminWorker(request, env, corsOrigin);
      if (auth.ok === false) return auth.response;
      if (
        !auth.staff.isSuperAdmin &&
        !hasD1Permission(auth.staff, 'admin_manage') &&
        !hasD1Permission(auth.staff, 'manager_manage')
      ) {
        return scopedErrorResponse(
          'PERMISSION_DENIED',
          'Insufficient administrative permission.',
          403,
          corsOrigin
        );
      }
      const allItems = await queryAdminsD1(env.DB!);
      const items = auth.staff.isSuperAdmin || hasD1Permission(auth.staff, 'admin_manage')
        ? allItems
        : allItems.filter((item) => item.role === 'manager' || item.email === auth.staff.email);
      return scopedJsonResponse({ ok: true, items }, 200, corsOrigin);
    }
    if (method === 'POST') {
      const auth = await requirePerm(undefined, true);
      if (auth.ok === false) return auth.response;
      const body = (await request.json().catch(() => ({}))) as {
        uid?: string;
        email?: string;
        username?: string;
        name?: string;
        displayName?: string;
        phone?: string;
        managerId?: string;
        managerTitle?: string;
        role?: StaffRole;
        permissions?: string[];
        status?: 'active' | 'suspended' | 'disabled';
        password?: string;
        allowSuperAdminCreation?: boolean;
      };
      const cleanEmail = String(body.email || '').trim().toLowerCase();
      if (!cleanEmail || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(cleanEmail)) {
        return scopedErrorResponse('INVALID_EMAIL', 'Valid email is required.', 400, corsOrigin);
      }
      const role = (body.role || 'admin') as StaffRole;
      if (role === 'super_admin' || role === 'primary_super_admin') {
        if (!auth.staff.isPrimarySuperAdmin || body.allowSuperAdminCreation !== true) {
          return scopedErrorResponse(
            'PERMISSION_DENIED',
            'Only Primary Super Admin can authorize creating a Super Admin.',
            403,
            corsOrigin
          );
        }
      }
      const cleanUsername = String(body.username || '')
        .trim()
        .toLowerCase()
        .replace(/[^a-z0-9_-]/g, '')
        .slice(0, 64);
      if (cleanUsername === 'mahmud') {
        return scopedErrorResponse('VALIDATION_ERROR', 'Username "mahmud" is reserved.', 400, corsOrigin);
      }
      const uid = String(
        body.uid || `adm_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`
      ).trim();
      await upsertAdminWithRbacD1({
        db: env.DB!,
        uid,
        email: cleanEmail,
        username: cleanUsername || undefined,
        name: body.name,
        displayName: String(body.displayName || body.name || cleanEmail),
        phone: body.phone,
        managerId: body.managerId,
        managerTitle: body.managerTitle,
        role,
        permissions: Array.isArray(body.permissions)
          ? body.permissions
          : DEFAULT_ROLE_PERMISSIONS[role] || [],
        status: body.status === 'suspended' || body.status === 'disabled' ? body.status : 'active',
        creatorEmail: auth.staff.email,
      });
      if (typeof body.password === 'string' && body.password.length >= 8) {
        await setAdminPasswordD1({ db: env.DB!, targetUidOrEmail: cleanEmail, newPassword: body.password });
      }
      return scopedJsonResponse({ ok: true, uid, email: cleanEmail }, 201, corsOrigin);
    }
  }

  const adminMatch = path.match(/^\/api\/admins\/([a-zA-Z0-9_.@%+-]{1,200})$/);
  if (adminMatch) {
    const targetId = decodeURIComponent(adminMatch[1]);
    if (method === 'PATCH') {
      const missing = await requireD1();
      if (missing) return missing;
      const auth = await authenticateR2StoreAdminWorker(request, env, corsOrigin);
      if (auth.ok === false) return auth.response;

      const body = (await request.json().catch(() => ({}))) as {
        uid?: string;
        email?: string;
        username?: string;
        name?: string;
        displayName?: string;
        phone?: string;
        managerId?: string;
        managerTitle?: string;
        role?: StaffRole;
        permissions?: string[];
        status?: 'active' | 'suspended' | 'disabled';
        newPassword?: string;
      };

      const targetEmailLower = (body.email || (targetId.includes('@') ? targetId : '')).trim().toLowerCase();
      if (
        PROTECTED_SUPER_ADMIN_EMAILS.has(targetId.toLowerCase()) ||
        PROTECTED_SUPER_ADMIN_EMAILS.has(targetEmailLower) ||
        targetId === auth.staff.uid ||
        (targetEmailLower && targetEmailLower === auth.staff.email.toLowerCase())
      ) {
        return scopedErrorResponse(
          'PERMISSION_DENIED',
          'Protected Super Admin or current self account cannot be modified here.',
          403,
          corsOrigin
        );
      }

      const existingAdmins = await queryAdminsD1(env.DB!);
      const existing = existingAdmins.find(
        (a) =>
          String(a.uid || '') === targetId ||
          String(a.email || '').toLowerCase() === targetId.toLowerCase() ||
          (targetEmailLower && String(a.email || '').toLowerCase() === targetEmailLower)
      );

      const nextRole = (body.role || existing?.role || 'admin') as StaffRole;
      if (!auth.staff.isSuperAdmin && !(hasD1Permission(auth.staff, 'manager_manage') && nextRole === 'manager')) {
        return scopedErrorResponse(
          'PERMISSION_DENIED',
          'Only a Super Admin can modify non-manager accounts.',
          403,
          corsOrigin
        );
      }

      if (
        (nextRole === 'super_admin' || nextRole === 'primary_super_admin') &&
        !auth.staff.isPrimarySuperAdmin
      ) {
        return scopedErrorResponse(
          'PERMISSION_DENIED',
          'Only Primary Super Admin can assign Super Admin role.',
          403,
          corsOrigin
        );
      }

      const nextStatus: 'active' | 'suspended' | 'disabled' =
        body.status === 'suspended' || body.status === 'disabled'
          ? body.status
          : body.status === 'active'
          ? 'active'
          : (String(existing?.status || 'active') as 'active' | 'suspended' | 'disabled');

      // Status-only quick toggle when no profile/role edit fields are supplied
      const hasProfileEdit =
        body.email !== undefined ||
        body.name !== undefined ||
        body.displayName !== undefined ||
        body.role !== undefined ||
        body.permissions !== undefined ||
        body.username !== undefined ||
        body.phone !== undefined ||
        body.managerId !== undefined ||
        body.managerTitle !== undefined;

      if (!hasProfileEdit) {
        const updated = await updateAdminStatusD1({
          db: env.DB!,
          uidOrEmail: targetId,
          status: nextStatus,
        });
        if (!updated) return scopedErrorResponse('NOT_FOUND', 'Admin record not found.', 404, corsOrigin);
      } else {
        const resolvedEmail = (
          body.email ||
          String(existing?.email || (targetId.includes('@') ? targetId : ''))
        )
          .trim()
          .toLowerCase();
        if (!resolvedEmail || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(resolvedEmail)) {
          return scopedErrorResponse('INVALID_EMAIL', 'Valid email address is required.', 400, corsOrigin);
        }
        const resolvedUid = String(body.uid || existing?.uid || (!targetId.includes('@') ? targetId : `adm_${Date.now()}`)).trim();
        const cleanUsername =
          body.username !== undefined
            ? String(body.username)
                .trim()
                .toLowerCase()
                .replace(/[^a-z0-9_-]/g, '')
                .slice(0, 64)
            : String(existing?.username || '').trim().toLowerCase();
        if (cleanUsername === 'mahmud') {
          return scopedErrorResponse('VALIDATION_ERROR', 'Username "mahmud" is reserved.', 400, corsOrigin);
        }

        const collision = await adminIdentityExistsD1(env.DB!, {
          username: cleanUsername || undefined,
          managerId: nextRole === 'manager' ? String(body.managerId ?? existing?.managerId ?? '') : undefined,
          excludeUid: resolvedUid,
          excludeEmail: resolvedEmail,
        });
        if (collision.usernameExists) {
          return scopedErrorResponse(
            'USERNAME_EXISTS',
            `Username "@${cleanUsername}" is already in use.`,
            409,
            corsOrigin
          );
        }
        if (collision.managerIdExists) {
          return scopedErrorResponse(
            'MANAGER_ID_EXISTS',
            'Manager ID is already assigned.',
            409,
            corsOrigin
          );
        }

        const validPermSet = new Set<string>(VALID_PERMISSIONS);
        const permissions = Array.isArray(body.permissions)
          ? body.permissions.filter((p): p is string => typeof p === 'string' && validPermSet.has(p))
          : Array.isArray(existing?.permissions)
          ? (existing.permissions as string[])
          : DEFAULT_ROLE_PERMISSIONS[nextRole] || [];
        const displayName = String(
          body.displayName ?? body.name ?? existing?.displayName ?? existing?.name ?? resolvedEmail
        ).trim();

        await upsertAdminWithRbacD1({
          db: env.DB!,
          uid: resolvedUid,
          email: resolvedEmail,
          username: cleanUsername || undefined,
          name: String(body.name ?? displayName).trim(),
          displayName: displayName || resolvedEmail,
          phone: String(body.phone ?? existing?.phone ?? '').trim(),
          managerId:
            nextRole === 'manager'
              ? String(body.managerId ?? existing?.managerId ?? generateManagerId()).trim().toUpperCase()
              : '',
          managerTitle:
            nextRole === 'manager'
              ? String(body.managerTitle ?? existing?.managerTitle ?? 'Store Manager').trim()
              : '',
          role: nextRole,
          permissions:
            nextRole === 'super_admin' || nextRole === 'primary_super_admin'
              ? [...VALID_PERMISSIONS]
              : Array.from(new Set(permissions)),
          status: nextStatus,
          creatorEmail: auth.staff.email,
        });
        if (nextStatus !== 'active') {
          await updateAdminStatusD1({ db: env.DB!, uidOrEmail: resolvedUid, status: nextStatus });
        }
      }

      if (typeof body.newPassword === 'string' && body.newPassword.length >= 8) {
        const pwEmail = targetEmailLower || String(existing?.email || targetId).trim().toLowerCase();
        await setAdminPasswordD1({
          db: env.DB!,
          targetUidOrEmail: pwEmail,
          newPassword: body.newPassword,
        });
        // Also sync Firebase Auth password when Admin SDK is configured so Firebase & D1 passwords match
        try {
          const { projectId } = getFirebaseRuntimeConfig(env);
          const saCheck = inspectSharedServiceAccountConfig(
            env.FIREBASE_SERVICE_ACCOUNT_JSON,
            SHARED_EXPECTED_FIREBASE_PROJECT_ID || projectId
          );
          if (saCheck.ok) {
            const adminToken = await getGoogleAdminAccessTokenWorker(saCheck.config);
            let fbUid =
              typeof existing?.uid === 'string' && existing.uid && !existing.uid.startsWith('adm_')
                ? existing.uid
                : !targetId.includes('@') && !targetId.startsWith('adm_')
                ? targetId
                : '';
            if (!fbUid && pwEmail.includes('@')) {
              const lookup = await lookupFirebaseAuthUserByEmailWorker({
                adminToken,
                projectId: saCheck.config.project_id,
                email: pwEmail,
              });
              if (lookup.ok) fbUid = lookup.uid;
            }
            if (fbUid) {
              await fetch(
                `https://identitytoolkit.googleapis.com/v1/projects/${encodeURIComponent(
                  saCheck.config.project_id
                )}/accounts:update`,
                {
                  method: 'POST',
                  headers: {
                    'Content-Type': 'application/json',
                    Authorization: `Bearer ${adminToken}`,
                  },
                  body: JSON.stringify({
                    localId: fbUid,
                    password: body.newPassword,
                  }),
                }
              );
            }
          }
        } catch {
          // Non-blocking Firebase Auth password sync
        }
      }

      await recordActivityLogD1(env.DB!, {
        adminUid: auth.staff.uid,
        adminEmail: auth.staff.email,
        action: 'update',
        module: 'admins',
        recordId: targetId,
        details: { status: nextStatus, role: nextRole },
      });

      return scopedJsonResponse({ ok: true, id: targetId, status: nextStatus }, 200, corsOrigin);
    }

    if (method === 'DELETE') {
      const missing = await requireD1();
      if (missing) return missing;
      const auth = await requirePerm(undefined, true);
      if (auth.ok === false) return auth.response;

      if (
        PROTECTED_SUPER_ADMIN_EMAILS.has(targetId.toLowerCase()) ||
        targetId === auth.staff.uid ||
        targetId.toLowerCase() === auth.staff.email.toLowerCase()
      ) {
        return scopedErrorResponse(
          'PERMISSION_DENIED',
          'Protected Super Admin or current account cannot be deleted.',
          403,
          corsOrigin
        );
      }

      const del = await deleteAdminD1({ db: env.DB!, uidOrEmail: targetId });
      await recordActivityLogD1(env.DB!, {
        adminUid: auth.staff.uid,
        adminEmail: auth.staff.email,
        action: 'delete',
        module: 'admins',
        recordId: del.uid || targetId,
      });
      return scopedJsonResponse({ ok: true, deleted: del.deleted, id: targetId }, 200, corsOrigin);
    }
  }

  return null;
}

export default {
  async fetch(request: Request, rawEnv: Env): Promise<Response> {
    const resolvedD1 = resolveD1Binding(rawEnv as unknown as Record<string, unknown>);
    const env: Env = {
      ...rawEnv,
      DB: resolvedD1.db ?? undefined,
    };
    const url = new URL(request.url);

    if (url.pathname.startsWith('/api/')) {
      const corsOrigin = resolveAllowedApiCorsOrigin(
        request.headers.get('origin'),
        url.origin,
        env.APP_URL
      );
      try {

      if (url.pathname.startsWith('/api/media/file/')) {
        const rawKey = url.pathname.slice('/api/media/file/'.length);
        if (request.method === 'GET' || request.method === 'HEAD') {
          return handleMediaFileGetWorker(request, env, rawKey);
        }
        if (request.method === 'OPTIONS') {
          return new Response(null, {
            status: 204,
            headers: buildScopedCorsHeaders(corsOrigin),
          });
        }
        if (request.method === 'DELETE') {
          return handleMediaDeleteWorker(request, env, corsOrigin, rawKey);
        }
      }

      if (url.pathname === '/api/media/upload') {
        if (request.method === 'OPTIONS') {
          return new Response(null, {
            status: 204,
            headers: buildScopedCorsHeaders(corsOrigin),
          });
        }
        if (request.method === 'POST') {
          return handleMediaUploadWorker(request, env, url, corsOrigin);
        }
      }

      if (url.pathname === '/api/media/delete') {
        if (request.method === 'OPTIONS') {
          return new Response(null, {
            status: 204,
            headers: buildScopedCorsHeaders(corsOrigin),
          });
        }
        if (request.method === 'POST' || request.method === 'DELETE') {
          return handleMediaDeleteWorker(request, env, corsOrigin);
        }
      }

      const adminProductImageMatch = url.pathname.match(
        /^\/api\/admin\/products\/([a-zA-Z0-9_-]{1,128})\/image$/
      );
      if (adminProductImageMatch) {
        const productId = adminProductImageMatch[1];
        if (request.method === 'OPTIONS') {
          return new Response(null, {
            status: 204,
            headers: buildScopedCorsHeaders(corsOrigin),
          });
        }
        if (request.method === 'POST') {
          return handleMediaUploadWorker(request, env, url, corsOrigin, {
            folder: 'products',
            entityId: productId,
          });
        }
        if (request.method === 'DELETE') {
          return handleMediaDeleteWorker(request, env, corsOrigin);
        }
      }

      if (url.pathname.startsWith('/api/recruitment/file/')) {
        const rawKey = url.pathname.slice('/api/recruitment/file/'.length);
        if (request.method === 'GET' || request.method === 'HEAD') {
          return handleRecruitmentFileGetWorker(request, env, rawKey);
        }
        if (request.method === 'OPTIONS') {
          return new Response(null, {
            status: 204,
            headers: buildScopedCorsHeaders(corsOrigin),
          });
        }
      }

      if (url.pathname === '/api/recruitment/upload') {
        if (request.method === 'OPTIONS') {
          return new Response(null, {
            status: 204,
            headers: buildScopedCorsHeaders(corsOrigin),
          });
        }
        if (request.method === 'POST') {
          return handleRecruitmentUploadWorker(request, env, url, corsOrigin);
        }
      }

      if (url.pathname === '/api/media/health' && request.method === 'GET') {
        const s3Configured = inspectR2S3Credentials(env).configured;
        return scopedJsonResponse(
          {
            success: true,
            ok: Boolean(env.PRODUCT_IMAGES || s3Configured),
            provider: 'cloudflare-r2',
            bindingName: 'PRODUCT_IMAGES',
            bucketName: DEFAULT_R2_BUCKET_NAME,
            publicDomain: env.R2_PUBLIC_URL || DEFAULT_R2_PUBLIC_DOMAIN,
            bindingActive: Boolean(env.PRODUCT_IMAGES),
            s3FallbackActive: s3Configured,
          },
          200,
          corsOrigin
        );
      }

      if (request.method === 'OPTIONS') {
        return new Response(null, {
          status: 204,
          headers: buildScopedCorsHeaders(corsOrigin),
        });
      }

      if (url.pathname === '/api/health' && request.method === 'GET') {
        return scopedJsonResponse(
          {
            success: true,
            ok: true,
            brand: 'Home Recipe Foods',
            runtime: 'cloudflare-worker',
            firebaseProjectId: getFirebaseRuntimeConfig(env).projectId,
            d1Bound: Boolean(env.DB),
            d1BindingName: resolvedD1.bindingName,
            sessionSecretSet: Boolean(env.SESSION_SECRET && env.SESSION_SECRET.trim().length >= 16),
            r2MediaBound: Boolean(env.PRODUCT_IMAGES),
            r2BindingName: 'PRODUCT_IMAGES',
            r2BucketName: DEFAULT_R2_BUCKET_NAME,
          },
          200,
          corsOrigin
        );
      }

      const d1RestResponse = await handleD1RestRoutesWorker(request, env, url, corsOrigin);
      if (d1RestResponse) {
        return d1RestResponse;
      }

      if (url.pathname === '/api/store/snapshot' && request.method === 'GET') {
        return handlePublicStoreSnapshotWorker(env);
      }

      const publicStoreMatch = url.pathname.match(/^\/api\/store\/([a-z0-9_]{1,40})$/);
      if (publicStoreMatch && request.method === 'GET') {
        return handlePublicStoreCollectionWorker(env, publicStoreMatch[1]);
      }

      if (url.pathname === '/api/admin/store/sync') {
        if (request.method === 'POST') {
          return handleAdminStoreSyncWorker(request, env, corsOrigin);
        }
      }

      const adminStoreUpsertMatch = url.pathname.match(
        /^\/api\/admin\/store\/([a-z0-9_]{1,40})\/upsert$/
      );
      if (adminStoreUpsertMatch) {
        if (request.method === 'POST') {
          return handleAdminStoreUpsertWorker(request, env, corsOrigin, adminStoreUpsertMatch[1]);
        }
      }

      const adminStoreRecordMatch = url.pathname.match(
        /^\/api\/admin\/store\/([a-z0-9_]{1,40})\/([a-zA-Z0-9_-]{1,128})$/
      );
      if (adminStoreRecordMatch) {
        const [, colName, recId] = adminStoreRecordMatch;
        if (request.method === 'PATCH') {
          return handleAdminStorePatchWorker(request, env, corsOrigin, colName, recId);
        }
        if (request.method === 'DELETE') {
          return handleAdminStoreDeleteWorker(request, env, corsOrigin, colName, recId);
        }
      }

      if (url.pathname === '/api/auth/session-init' && request.method === 'POST') {
        return handleSessionInit(request, env, corsOrigin);
      }

      if (
        (url.pathname === '/api/admin/users' ||
          url.pathname === '/api/admin/create-user' ||
          url.pathname === '/api/admin/create' ||
          url.pathname === '/api/admin/assign-user') &&
        request.method === 'POST'
      ) {
        return handleAdminCreateUser(
          request,
          env,
          corsOrigin,
          url.pathname === '/api/admin/assign-user' ? 'existing_auth' : 'new_auth'
        );
      }

      if (url.pathname === '/api/admin/rollback-user' && request.method === 'POST') {
        return handleAdminRollbackUser(request, env, corsOrigin);
      }

      if (url.pathname === '/api/admin/update-user-status' && request.method === 'POST') {
        return handleAdminUpdateUserStatus(request, env, corsOrigin);
      }

      if (url.pathname === '/api/admin/reset-password' && request.method === 'POST') {
        return handleAdminResetPassword(request, env, corsOrigin);
      }

      if (url.pathname === '/api/admin/delete-user' && request.method === 'POST') {
        return handleAdminDeleteUser(request, env, corsOrigin);
      }

      if (
        (url.pathname === '/api/chat/ai' ||
          url.pathname === '/api/ai-assistant' ||
          url.pathname === '/api/ai') &&
        request.method === 'POST'
      ) {
        return handleAiChat(request, env, url, corsOrigin);
      }

      if (url.pathname.startsWith('/api/admin/') || url.pathname.startsWith('/api/auth/')) {
        return scopedErrorResponse(
          'API_ROUTE_NOT_FOUND',
          `API endpoint ${url.pathname} not found.`,
          404,
          corsOrigin
        );
      }

      return scopedErrorResponse(
        'API_ROUTE_NOT_FOUND',
        `API endpoint ${url.pathname} not found.`,
        404,
        corsOrigin
      );
      } catch (err) {
        const msg = err instanceof Error ? err.message.slice(0, 220) : 'Unexpected API error.';
        return scopedErrorResponse('INTERNAL_SERVER_ERROR', msg || 'Unexpected API error.', 500, corsOrigin);
      }
    }

    if (url.pathname === '/robots.txt') {
      const origin = url.origin || env.APP_URL;
      return new Response(
        `User-agent: *\nAllow: /\nDisallow: /mahmud\nDisallow: /admin\nSitemap: ${origin}/sitemap.xml\n`,
        {
          headers: { 'Content-Type': 'text/plain; charset=utf-8' },
        }
      );
    }

    if (url.pathname === '/sitemap.xml') {
      const origin = url.origin || env.APP_URL;
      const routes = [
        '/',
        '/products',
        '/outlets',
        '/showrooms',
        '/jobs',
        '/career',
        '/application-status',
        '/complaint',
        '/about',
        '/contact',
      ];
      const xml = `<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
${routes
  .map(
    (route) => `  <url>
    <loc>${origin}${route}</loc>
    <changefreq>weekly</changefreq>
  </url>`
  )
  .join('\n')}
</urlset>`;
      return new Response(xml, {
        headers: { 'Content-Type': 'application/xml; charset=utf-8' },
      });
    }

    return env.ASSETS.fetch(request);
  },
};
