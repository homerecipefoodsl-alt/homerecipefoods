import firebaseConfig from '../firebase-applet-config.json';
import {
  acquireAiRateLimitSlot,
  processAiChatRequest,
  type AiChatRequestBody,
} from '../shared/aiChat';
import { checkAdminRateLimit } from '../shared/adminRateLimit';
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
  PRODUCT_IMAGES?: R2BucketBinding;
  GEMINI_API_KEY?: string;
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
    'Access-Control-Allow-Methods': 'GET, HEAD, POST, DELETE, OPTIONS',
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
  adminDocExists: boolean;
}> {
  const emailLower = callerEmail.trim().toLowerCase();

  try {
    // 1. Primary Authority: /admins/{uid}
    if (callerUid) {
      const adminUrl = `https://firestore.googleapis.com/v1/projects/${encodeURIComponent(
        projectId
      )}/databases/${encodeURIComponent(
        firestoreDatabaseId
      )}/documents/admins/${encodeURIComponent(callerUid)}`;
      const adminResp = await fetch(adminUrl, {
        headers: { Authorization: `Bearer ${idToken}` },
      });

      if (adminResp.ok) {
        const adminData = (await adminResp.json()) as {
          fields?: {
            email?: { stringValue?: string };
            role?: { stringValue?: string };
            active?: { booleanValue?: boolean };
            isActive?: { booleanValue?: boolean };
            status?: { stringValue?: string };
            permissions?: { arrayValue?: { values?: Array<{ stringValue?: string }> } };
          };
        };
        const docEmail = (adminData.fields?.email?.stringValue || '').trim().toLowerCase();
        const role = adminData.fields?.role?.stringValue || '';
        const status = adminData.fields?.status?.stringValue || '';
        const hasActiveField = Boolean(adminData.fields && 'active' in adminData.fields);
        const hasIsActiveField = Boolean(adminData.fields && 'isActive' in adminData.fields);
        const activeFlag = adminData.fields?.active?.booleanValue;
        const isActiveFlag = adminData.fields?.isActive?.booleanValue;
        const emailMatches = !docEmail || docEmail === emailLower;
        const explicitlyInactive =
          activeFlag === false ||
          isActiveFlag === false ||
          status === 'disabled' ||
          status === 'suspended';
        const explicitlyActive =
          (hasActiveField && activeFlag === true) ||
          (hasIsActiveField && isActiveFlag === true) ||
          status === 'active';
        const isActive = emailMatches && !explicitlyInactive && explicitlyActive;

        const permissions = (adminData.fields?.permissions?.arrayValue?.values || [])
          .map((v) => v.stringValue || '')
          .filter(Boolean);
        const isSuper = isActive && isSuperAdminRole(role);
        const canManageManagers =
          isActive && (isSuper || permissions.includes('manager_manage'));
        return {
          allowed: isSuper || canManageManagers,
          isPrimarySuperAdmin: isSuper && emailLower === PRIMARY_SUPER_ADMIN_EMAIL,
          isSuperAdmin: isSuper,
          canManageManagers,
          role: role || 'customer',
          status: isActive ? 'active' : status || 'disabled',
          adminDocExists: true,
        };
      }

      if (adminResp.status !== 404) {
        return {
          allowed: false,
          isPrimarySuperAdmin: false,
          isSuperAdmin: false,
          canManageManagers: false,
          role: 'customer',
          status: 'disabled',
          adminDocExists: false,
        };
      }
    }

    // 2. Fallback Authority: /rbac_roles/{email} ONLY when /admins/{uid} does not exist (404)
    const docUrl = `https://firestore.googleapis.com/v1/projects/${encodeURIComponent(
      projectId
    )}/databases/${encodeURIComponent(
      firestoreDatabaseId
    )}/documents/rbac_roles/${encodeURIComponent(emailLower)}`;
    const resp = await fetch(docUrl, {
      headers: { Authorization: `Bearer ${idToken}` },
    });
    if (resp.ok) {
      const docData = (await resp.json()) as {
        fields?: {
          email?: { stringValue?: string };
          role?: { stringValue?: string };
          status?: { stringValue?: string };
          permissions?: { arrayValue?: { values?: Array<{ stringValue?: string }> } };
        };
      };
      const docEmail = (docData.fields?.email?.stringValue || '').trim().toLowerCase();
      const role = docData.fields?.role?.stringValue || '';
      const status = docData.fields?.status?.stringValue || '';
      const permissions = (docData.fields?.permissions?.arrayValue?.values || [])
        .map((v) => v.stringValue || '')
        .filter(Boolean);

      const isActive = (!docEmail || docEmail === emailLower) && status === 'active';
      const isSuper = isActive && isSuperAdminRole(role);
      const canManageManagers = isActive && (isSuper || permissions.includes('manager_manage'));
      return {
        allowed: isSuper || canManageManagers,
        isPrimarySuperAdmin: isSuper && emailLower === PRIMARY_SUPER_ADMIN_EMAIL,
        isSuperAdmin: isSuper,
        canManageManagers,
        role: role || 'customer',
        status: isActive ? 'active' : status || 'disabled',
        adminDocExists: false,
      };
    }

    return {
      allowed: false,
      isPrimarySuperAdmin: false,
      isSuperAdmin: false,
      canManageManagers: false,
      role: 'customer',
      status: 'disabled',
      adminDocExists: false,
    };
  } catch {
    return {
      allowed: false,
      isPrimarySuperAdmin: false,
      isSuperAdmin: false,
      canManageManagers: false,
      role: 'customer',
      status: 'disabled',
      adminDocExists: false,
    };
  }
}

async function verifyCatalogUploadAuthorityWorker(
  idToken: string,
  callerUid: string,
  callerEmail: string,
  projectId: string,
  firestoreDatabaseId: string
): Promise<{ allowed: boolean; role: string }> {
  const emailLower = callerEmail.trim().toLowerCase();

  try {
    // 1. Primary Authority: /admins/{uid}
    if (callerUid) {
      const adminUrl = `https://firestore.googleapis.com/v1/projects/${encodeURIComponent(
        projectId
      )}/databases/${encodeURIComponent(
        firestoreDatabaseId
      )}/documents/admins/${encodeURIComponent(callerUid)}`;
      const adminResp = await fetch(adminUrl, {
        headers: { Authorization: `Bearer ${idToken}` },
      });

      if (adminResp.ok) {
        const adminData = (await adminResp.json()) as {
          fields?: {
            email?: { stringValue?: string };
            role?: { stringValue?: string };
            active?: { booleanValue?: boolean };
            isActive?: { booleanValue?: boolean };
            status?: { stringValue?: string };
            permissions?: { arrayValue?: { values?: Array<{ stringValue?: string }> } };
          };
        };
        const docEmail = (adminData.fields?.email?.stringValue || '').trim().toLowerCase();
        const role = adminData.fields?.role?.stringValue || '';
        const status = adminData.fields?.status?.stringValue || '';
        const hasActiveField = Boolean(adminData.fields && 'active' in adminData.fields);
        const hasIsActiveField = Boolean(adminData.fields && 'isActive' in adminData.fields);
        const activeFlag = adminData.fields?.active?.booleanValue;
        const isActiveFlag = adminData.fields?.isActive?.booleanValue;
        const emailMatches = !docEmail || docEmail === emailLower;
        const explicitlyInactive =
          activeFlag === false ||
          isActiveFlag === false ||
          status === 'disabled' ||
          status === 'suspended';
        const explicitlyActive =
          (hasActiveField && activeFlag === true) ||
          (hasIsActiveField && isActiveFlag === true) ||
          status === 'active';
        const isActive = emailMatches && !explicitlyInactive && explicitlyActive;

        const hasExplicitPermissions = Boolean(adminData.fields && 'permissions' in adminData.fields);
        const permissions = (adminData.fields?.permissions?.arrayValue?.values || [])
          .map((v) => v.stringValue || '')
          .filter(Boolean);
        const hasCatalogPerm =
          isSuperAdminRole(role) ||
          (hasExplicitPermissions
            ? CATALOG_UPLOAD_PERMISSIONS.some((perm) => permissions.includes(perm))
            : CATALOG_UPLOAD_STAFF_ROLES.has(role));
        return { allowed: isActive && hasCatalogPerm, role: role || 'customer' };
      }

      if (adminResp.status !== 404) {
        return { allowed: false, role: 'customer' };
      }
    }

    // 2. Fallback Authority: /rbac_roles/{email} ONLY when /admins/{uid} is missing (404)
    const rbacUrl = `https://firestore.googleapis.com/v1/projects/${encodeURIComponent(
      projectId
    )}/databases/${encodeURIComponent(
      firestoreDatabaseId
    )}/documents/rbac_roles/${encodeURIComponent(emailLower)}`;
    const rbacResp = await fetch(rbacUrl, {
      headers: { Authorization: `Bearer ${idToken}` },
    });

    if (rbacResp.ok) {
      const docData = (await rbacResp.json()) as {
        fields?: {
          email?: { stringValue?: string };
          role?: { stringValue?: string };
          status?: { stringValue?: string };
          permissions?: { arrayValue?: { values?: Array<{ stringValue?: string }> } };
        };
      };
      const docEmail = (docData.fields?.email?.stringValue || '').trim().toLowerCase();
      const role = docData.fields?.role?.stringValue || '';
      const status = docData.fields?.status?.stringValue || '';
      const hasExplicitPermissions = Boolean(docData.fields && 'permissions' in docData.fields);
      const permissions = (docData.fields?.permissions?.arrayValue?.values || [])
        .map((v) => v.stringValue || '')
        .filter(Boolean);
      const isActive = (!docEmail || docEmail === emailLower) && status === 'active';
      const hasCatalogPerm =
        isSuperAdminRole(role) ||
        (hasExplicitPermissions
          ? CATALOG_UPLOAD_PERMISSIONS.some((perm) => permissions.includes(perm))
          : CATALOG_UPLOAD_STAFF_ROLES.has(role));
      return { allowed: isActive && hasCatalogPerm, role: role || 'customer' };
    }
  } catch {
    // Deny on verification failure
  }

  return { allowed: false, role: 'customer' };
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

async function handleAiChat(request: Request, env: Env): Promise<Response> {
  let payload: AiChatRequestBody;
  try {
    const parsed = await request.json();
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return errorResponse('INVALID_REQUEST', 'Request body must be a JSON object.', 400);
    }
    payload = parsed as AiChatRequestBody;
  } catch {
    return errorResponse('INVALID_REQUEST', 'Invalid JSON request payload.', 400);
  }

  const clientIp =
    request.headers.get('cf-connecting-ip')?.trim() ||
    request.headers.get('x-forwarded-for')?.split(',')[0]?.trim() ||
    'worker-ip';
  const headerClientId = request.headers.get('x-chat-client-id')?.trim() || '';
  const rateLimitKey = headerClientId ? `${clientIp}:${headerClientId}` : clientIp;

  const slot = acquireAiRateLimitSlot(rateLimitKey);
  if (slot.allowed === false) {
    return errorResponse(
      slot.code,
      slot.message,
      slot.status,
      {
        upstreamStatus: 429,
        retryAfterSec: slot.retryAfterSec,
        reason: slot.reason,
      },
      { 'Retry-After': String(slot.retryAfterSec) }
    );
  }

  try {
    const result = await processAiChatRequest(payload, env.GEMINI_API_KEY);
    if (!result.ok) {
      const retryHeaders =
        result.status === 429
          ? { 'Retry-After': String(result.retryAfterSec ?? 10) }
          : undefined;
      return errorResponse(
        result.code,
        result.message,
        result.status,
        {
          ...(result.upstreamStatus ? { upstreamStatus: result.upstreamStatus } : {}),
          ...(result.retryAfterSec ? { retryAfterSec: result.retryAfterSec } : {}),
        },
        retryHeaders
      );
    }
    return jsonResponse({
      success: true,
      ok: true,
      reply: result.reply,
      ...(result.disabled ? { disabled: true } : {}),
    });
  } catch {
    return errorResponse(
      'worker_internal_error',
      'Unexpected server error while processing AI Assistant request.',
      500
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
    if (!token) {
      return scopedErrorResponse('UNAUTHORIZED', 'Missing Bearer token.', 401, corsOrigin);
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
    const saCheck = inspectSharedServiceAccountConfig(
      env.FIREBASE_SERVICE_ACCOUNT_JSON,
      SHARED_EXPECTED_FIREBASE_PROJECT_ID || projectId
    );
    let cryptoInitialized = saCheck.ok;
    if (saCheck.ok) {
      cryptoInitialized = await verifyWebCryptoServiceAccountKey(saCheck.config.private_key);
    }

    const serviceAccountStatus = !saCheck.ok
      ? saCheck.diagnosticStatus
      : cryptoInitialized
      ? 'Ready'
      : 'initialization_error';

    const serviceAccountMessage = !saCheck.ok
      ? saCheck.message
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
        hasAdminCredentials: saCheck.ok && cryptoInitialized,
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
      corsOrigin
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
    const authHeader = request.headers.get('authorization') || '';
    const idToken = authHeader.startsWith('Bearer ') ? authHeader.slice(7).trim() : '';
    if (!idToken) {
      return scopedErrorResponse('UNAUTHORIZED', 'Missing Authorization Bearer token.', 401, corsOrigin);
    }

    const { projectId, firestoreDatabaseId } = getFirebaseRuntimeConfig(env);
    let decoded: VerifiedFirebaseToken;
    try {
      decoded = await verifyFirebaseIdTokenWorker(idToken, projectId);
    } catch {
      return scopedErrorResponse('UNAUTHORIZED', 'Invalid or expired Firebase ID token.', 401, corsOrigin);
    }
    if (!decoded.email || !decoded.emailVerified) {
      return scopedErrorResponse(
        'UNVERIFIED_ADMIN',
        'Verified administrator token required.',
        403,
        corsOrigin
      );
    }

    const clientIp =
      request.headers.get('cf-connecting-ip')?.trim() ||
      request.headers.get('x-forwarded-for')?.split(',')[0]?.trim() ||
      'worker-ip';
    const rateCheck = checkAdminRateLimit(`${clientIp}:${decoded.uid}`);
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

    const authority = await verifyCallerStaffAuthorityWorker(
      idToken,
      decoded.email,
      projectId,
      firestoreDatabaseId,
      decoded.uid
    );
    if (!authority.isSuperAdmin) {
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
      if (!authority.isPrimarySuperAdmin || body.allowSuperAdminCreation !== true) {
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

    const saCheck = inspectSharedServiceAccountConfig(
      env.FIREBASE_SERVICE_ACCOUNT_JSON,
      SHARED_EXPECTED_FIREBASE_PROJECT_ID || projectId
    );
    if (!saCheck.ok) {
      return scopedErrorResponse(saCheck.errorCode, saCheck.message, saCheck.status, corsOrigin);
    }

    let adminToken: string;
    try {
      adminToken = await getGoogleAdminAccessTokenWorker(saCheck.config);
    } catch {
      return scopedErrorResponse(
        'FIREBASE_ADMIN_INIT_FAILED',
        'Firebase Admin SDK initialization failed. Verify the FIREBASE_SERVICE_ACCOUNT_JSON secret.',
        500,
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
      if (lookup.uid === decoded.uid) {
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
      creatorEmail: decoded.email,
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
        authMode: 'admin_sdk',
        mode,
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
    const authHeader = request.headers.get('authorization') || '';
    const idToken = authHeader.startsWith('Bearer ') ? authHeader.slice(7).trim() : '';
    if (!idToken) {
      return scopedErrorResponse('UNAUTHORIZED', 'Missing Authorization Bearer token.', 401, corsOrigin);
    }

    const { projectId, firestoreDatabaseId } = getFirebaseRuntimeConfig(env);
    let decoded: VerifiedFirebaseToken;
    try {
      decoded = await verifyFirebaseIdTokenWorker(idToken, projectId);
    } catch {
      return scopedErrorResponse('UNAUTHORIZED', 'Invalid or expired Firebase ID token.', 401, corsOrigin);
    }
    if (!decoded.email || !decoded.emailVerified) {
      return scopedErrorResponse(
        'UNVERIFIED_ADMIN',
        'Verified administrator token required.',
        403,
        corsOrigin
      );
    }

    const authority = await verifyCallerStaffAuthorityWorker(
      idToken,
      decoded.email,
      projectId,
      firestoreDatabaseId,
      decoded.uid
    );
    if (!authority.isSuperAdmin) {
      return scopedErrorResponse('PERMISSION_DENIED', 'Unauthorized rollback request.', 403, corsOrigin);
    }

    const body = (await request.json()) as { uid?: string };
    const targetUid = typeof body.uid === 'string' ? body.uid.trim() : '';
    if (!targetUid || targetUid === decoded.uid) {
      return scopedErrorResponse('INVALID_REQUEST', 'Invalid rollback target UID.', 400, corsOrigin);
    }

    const saCheck = inspectSharedServiceAccountConfig(
      env.FIREBASE_SERVICE_ACCOUNT_JSON,
      SHARED_EXPECTED_FIREBASE_PROJECT_ID || projectId
    );
    if (!saCheck.ok) {
      return scopedErrorResponse(saCheck.errorCode, saCheck.message, saCheck.status, corsOrigin);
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
    const authHeader = request.headers.get('authorization') || '';
    const idToken = authHeader.startsWith('Bearer ') ? authHeader.slice(7).trim() : '';
    if (!idToken) {
      return scopedErrorResponse('UNAUTHORIZED', 'Missing Authorization Bearer token.', 401, corsOrigin);
    }

    const { projectId, firestoreDatabaseId } = getFirebaseRuntimeConfig(env);
    let decoded: VerifiedFirebaseToken;
    try {
      decoded = await verifyFirebaseIdTokenWorker(idToken, projectId);
    } catch {
      return scopedErrorResponse('UNAUTHORIZED', 'Invalid or expired Firebase ID token.', 401, corsOrigin);
    }
    if (!decoded.email || !decoded.emailVerified) {
      return scopedErrorResponse(
        'UNVERIFIED_ADMIN',
        'Verified administrator token required.',
        403,
        corsOrigin
      );
    }

    const clientIp =
      request.headers.get('cf-connecting-ip')?.trim() ||
      request.headers.get('x-forwarded-for')?.split(',')[0]?.trim() ||
      'worker-ip';
    const rateCheck = checkAdminRateLimit(`${clientIp}:${decoded.uid}`);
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

    const authority = await verifyCallerStaffAuthorityWorker(
      idToken,
      decoded.email,
      projectId,
      firestoreDatabaseId,
      decoded.uid
    );
    if (!authority.allowed) {
      return scopedErrorResponse('PERMISSION_DENIED', 'Insufficient privileges.', 403, corsOrigin);
    }

    const body = (await request.json()) as {
      uid?: string;
      email?: string;
      role?: string;
      disabled?: boolean;
    };
    const cleanEmail = typeof body.email === 'string' ? body.email.trim().toLowerCase() : '';
    const cleanUid = typeof body.uid === 'string' ? body.uid.trim() : '';

    if (PROTECTED_SUPER_ADMIN_EMAILS.has(cleanEmail) || (cleanUid && cleanUid === decoded.uid)) {
      return scopedErrorResponse(
        'PERMISSION_DENIED',
        'Protected Super Admin or current session cannot be disabled.',
        403,
        corsOrigin
      );
    }
    if (!authority.isSuperAdmin && body.role !== 'manager') {
      return scopedErrorResponse(
        'PERMISSION_DENIED',
        'Only a Super Admin can modify non-manager accounts.',
        403,
        corsOrigin
      );
    }

    const saCheck = inspectSharedServiceAccountConfig(
      env.FIREBASE_SERVICE_ACCOUNT_JSON,
      SHARED_EXPECTED_FIREBASE_PROJECT_ID || projectId
    );
    if (!saCheck.ok || !cleanUid) {
      return scopedJsonResponse({ success: true, ok: true, authSynced: false }, 200, corsOrigin);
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
          disableUser: Boolean(body.disabled),
          ...(typeof body.role === 'string' && body.role
            ? {
                customAttributes: JSON.stringify({
                  hrf_staff:
                    !Boolean(body.disabled) &&
                    ['primary_super_admin', 'super_admin', 'admin', 'manager', 'editor'].includes(body.role),
                  role: body.role,
                  staff_status: Boolean(body.disabled) ? 'disabled' : 'active',
                }),
              }
            : {}),
        }),
      }
    );

    if (!updateResp.ok) {
      const errJson = (await updateResp.json()) as { error?: { message?: string } };
      return scopedErrorResponse(
        'AUTH_UPDATE_FAILED',
        errJson.error?.message || 'Failed to update Firebase Auth user status.',
        400,
        corsOrigin
      );
    }

    return scopedJsonResponse({ success: true, ok: true, authSynced: true }, 200, corsOrigin);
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
    const authHeader = request.headers.get('authorization') || '';
    const idToken = authHeader.startsWith('Bearer ') ? authHeader.slice(7).trim() : '';
    if (!idToken) {
      return scopedErrorResponse('UNAUTHORIZED', 'Missing Authorization Bearer token.', 401, corsOrigin);
    }

    const { projectId, apiKey, firestoreDatabaseId } = getFirebaseRuntimeConfig(env);
    let decoded: VerifiedFirebaseToken;
    try {
      decoded = await verifyFirebaseIdTokenWorker(idToken, projectId);
    } catch {
      return scopedErrorResponse('UNAUTHORIZED', 'Invalid or expired Firebase ID token.', 401, corsOrigin);
    }
    if (!decoded.email || !decoded.emailVerified) {
      return scopedErrorResponse(
        'UNVERIFIED_ADMIN',
        'Verified administrator token required.',
        403,
        corsOrigin
      );
    }

    const clientIp =
      request.headers.get('cf-connecting-ip')?.trim() ||
      request.headers.get('x-forwarded-for')?.split(',')[0]?.trim() ||
      'worker-ip';
    const rateCheck = checkAdminRateLimit(`${clientIp}:${decoded.uid}`);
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

    const authority = await verifyCallerStaffAuthorityWorker(
      idToken,
      decoded.email,
      projectId,
      firestoreDatabaseId,
      decoded.uid
    );
    if (!authority.isSuperAdmin) {
      return scopedErrorResponse(
        'PERMISSION_DENIED',
        'Only a Super Admin can send user password resets.',
        403,
        corsOrigin
      );
    }

    const body = (await request.json()) as { email?: string };
    const cleanEmail = typeof body.email === 'string' ? body.email.trim().toLowerCase() : '';
    if (!cleanEmail || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(cleanEmail)) {
      return scopedErrorResponse(
        'VALIDATION_ERROR',
        'Valid target email address is required.',
        400,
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
      'Failed to send password reset email.',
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
    const authHeader = request.headers.get('authorization') || '';
    const idToken = authHeader.startsWith('Bearer ') ? authHeader.slice(7).trim() : '';
    if (!idToken) {
      return scopedErrorResponse('UNAUTHORIZED', 'Missing Authorization Bearer token.', 401, corsOrigin);
    }

    const { projectId, firestoreDatabaseId } = getFirebaseRuntimeConfig(env);
    let decoded: VerifiedFirebaseToken;
    try {
      decoded = await verifyFirebaseIdTokenWorker(idToken, projectId);
    } catch {
      return scopedErrorResponse('UNAUTHORIZED', 'Invalid or expired Firebase ID token.', 401, corsOrigin);
    }
    if (!decoded.email || !decoded.emailVerified) {
      return scopedErrorResponse(
        'UNVERIFIED_ADMIN',
        'Verified administrator token required.',
        403,
        corsOrigin
      );
    }

    const clientIp =
      request.headers.get('cf-connecting-ip')?.trim() ||
      request.headers.get('x-forwarded-for')?.split(',')[0]?.trim() ||
      'worker-ip';
    const rateCheck = checkAdminRateLimit(`${clientIp}:${decoded.uid}`);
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

    const authority = await verifyCallerStaffAuthorityWorker(
      idToken,
      decoded.email,
      projectId,
      firestoreDatabaseId,
      decoded.uid
    );
    if (!authority.isSuperAdmin) {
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

    if (PROTECTED_SUPER_ADMIN_EMAILS.has(cleanEmail) || (cleanUid && cleanUid === decoded.uid)) {
      return scopedErrorResponse(
        'PERMISSION_DENIED',
        'Protected Super Admin or current account cannot be deleted.',
        403,
        corsOrigin
      );
    }

    const saCheck = inspectSharedServiceAccountConfig(
      env.FIREBASE_SERVICE_ACCOUNT_JSON,
      SHARED_EXPECTED_FIREBASE_PROJECT_ID || projectId
    );
    if (!saCheck.ok || !cleanUid) {
      return scopedJsonResponse({ success: true, ok: true, authDeleted: false }, 200, corsOrigin);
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

    return scopedJsonResponse({ success: true, ok: true, authDeleted: true }, 200, corsOrigin);
  } catch {
    return scopedErrorResponse('INTERNAL_SERVER_ERROR', 'Failed to delete Firebase Auth user.', 500, corsOrigin);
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
    const authHeader = request.headers.get('authorization') || '';
    const idToken = authHeader.startsWith('Bearer ') ? authHeader.slice(7).trim() : '';
    if (!idToken) {
      return scopedErrorResponse(
        'UNAUTHORIZED',
        'ছবি আপলোড করতে অ্যাডমিন অ্যাকাউন্টে লগইন থাকতে হবে।',
        401,
        corsOrigin
      );
    }

    const { projectId, firestoreDatabaseId } = getFirebaseRuntimeConfig(env);
    let decoded: VerifiedFirebaseToken;
    try {
      decoded = await verifyFirebaseIdTokenWorker(idToken, projectId);
    } catch {
      return scopedErrorResponse(
        'UNAUTHORIZED',
        'আপনার লগইন সেশন শেষ হয়ে গেছে। অনুগ্রহ করে আবার লগইন করুন।',
        401,
        corsOrigin
      );
    }

    if (!decoded.email || !decoded.emailVerified) {
      return scopedErrorResponse(
        'UNVERIFIED_ADMIN',
        'অ্যাডমিন ইমেইল যাচাইকৃত না হলে ছবি আপলোড করা যাবে না।',
        403,
        corsOrigin
      );
    }

    const authority = await verifyCatalogUploadAuthorityWorker(
      idToken,
      decoded.uid,
      decoded.email,
      projectId,
      firestoreDatabaseId
    );
    if (!authority.allowed) {
      return scopedErrorResponse(
        'PERMISSION_DENIED',
        'ছবি আপলোডের জন্য আপনার পর্যাপ্ত প্রশাসনিক অনুমতি নেই।',
        403,
        corsOrigin
      );
    }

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
    const authHeader = request.headers.get('authorization') || '';
    const idToken = authHeader.startsWith('Bearer ') ? authHeader.slice(7).trim() : '';
    if (!idToken) {
      return scopedErrorResponse(
        'UNAUTHORIZED',
        'ছবি মুছতে অ্যাডমিন অ্যাকাউন্টে লগইন থাকতে হবে।',
        401,
        corsOrigin
      );
    }

    const { projectId, firestoreDatabaseId } = getFirebaseRuntimeConfig(env);
    let decoded: VerifiedFirebaseToken;
    try {
      decoded = await verifyFirebaseIdTokenWorker(idToken, projectId);
    } catch {
      return scopedErrorResponse(
        'UNAUTHORIZED',
        'আপনার লগইন সেশন শেষ হয়ে গেছে। অনুগ্রহ করে আবার লগইন করুন।',
        401,
        corsOrigin
      );
    }

    if (!decoded.email || !decoded.emailVerified) {
      return scopedErrorResponse(
        'UNVERIFIED_ADMIN',
        'অ্যাডমিন ইমেইল যাচাইকৃত না হলে ছবি মুছা যাবে না।',
        403,
        corsOrigin
      );
    }

    const authority = await verifyCatalogUploadAuthorityWorker(
      idToken,
      decoded.uid,
      decoded.email,
      projectId,
      firestoreDatabaseId
    );
    if (!authority.allowed) {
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

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);

    if (url.pathname.startsWith('/api/')) {
      const corsOrigin = resolveAllowedApiCorsOrigin(
        request.headers.get('origin'),
        url.origin,
        env.APP_URL
      );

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
        return jsonResponse({
          success: true,
          ok: true,
          brand: 'Home Recipe Foods',
          runtime: 'cloudflare-worker',
          firebaseProjectId: getFirebaseRuntimeConfig(env).projectId,
          r2MediaBound: Boolean(env.PRODUCT_IMAGES),
          r2BindingName: 'PRODUCT_IMAGES',
        });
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
        (url.pathname === '/api/chat/ai' || url.pathname === '/api/ai-assistant') &&
        request.method === 'POST'
      ) {
        return handleAiChat(request, env);
      }

      if (url.pathname.startsWith('/api/admin/') || url.pathname.startsWith('/api/auth/')) {
        return scopedErrorResponse(
          'API_ROUTE_NOT_FOUND',
          `API endpoint ${url.pathname} not found.`,
          404,
          corsOrigin
        );
      }

      return errorResponse(
        'API_ROUTE_NOT_FOUND',
        `API endpoint ${url.pathname} not found.`,
        404
      );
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
