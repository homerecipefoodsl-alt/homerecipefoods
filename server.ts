import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import express, { type NextFunction, type Request, type Response } from 'express';
import dotenv from 'dotenv';
import {
  acquireAiRateLimitSlot,
  processAiChatRequest,
  streamAiChatRequest,
  type AiChatRequestBody,
} from './shared/aiChat';
import { selectAiContextFromRecords } from './shared/aiContext';
import { CANONICAL_OUTLET_SHOWROOMS } from './src/data/outletsData';
import { MASTER_CATEGORY_DEFINITIONS, PRODUCT_MASTER_LIST } from './src/data/productMasterList';
import { checkAdminRateLimit } from './shared/adminRateLimit';
import {
  EXPECTED_FIREBASE_PROJECT_ID as SHARED_EXPECTED_FIREBASE_PROJECT_ID,
  inspectServiceAccountConfig,
  type ServiceAccountConfig,
} from './shared/firebaseServiceAccount';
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
} from './shared/r2Media';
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
} from './shared/r2CatalogStore';
import {
  buildLogoutCookieHeader,
  buildSessionCookieHeader,
  createSignedSessionToken,
  hashPasswordPbkdf2,
  isValidD1RecordId,
  parseCookieHeader,
  SESSION_COOKIE_NAME,
  SESSION_TTL_SECONDS,
  verifyPasswordPbkdf2,
  verifySignedSessionToken,
} from './shared/d1Store';

dotenv.config();

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

interface FirebaseAppletConfig {
  projectId?: string;
  apiKey?: string;
  firestoreDatabaseId?: string;
}

function loadFirebaseAppletConfig(): FirebaseAppletConfig {
  try {
    const raw = fs.readFileSync(path.join(__dirname, 'firebase-applet-config.json'), 'utf-8');
    return JSON.parse(raw) as FirebaseAppletConfig;
  } catch {
    return {};
  }
}

const appletConfig = loadFirebaseAppletConfig();

const app = express();
const PORT = 3000;

app.use(express.json({ limit: '6mb' }));
app.use((err: unknown, req: Request, res: Response, next: NextFunction) => {
  if (
    req.path.startsWith('/api/') &&
    err &&
    typeof err === 'object' &&
    'type' in err &&
    (err as { type?: unknown }).type === 'entity.parse.failed'
  ) {
    res.status(400).json({
      success: false,
      ok: false,
      error: 'INVALID_REQUEST',
      code: 'INVALID_REQUEST',
      message: 'Invalid JSON request payload.',
    });
    return;
  }
  next(err);
});

// Ensure CORS & preflight headers on all /api/* routes and prevent caching
app.use('/api', (req, res, next) => {
  const host = req.get('host') || `localhost:${PORT}`;
  const proto = req.headers['x-forwarded-proto']
    ? String(req.headers['x-forwarded-proto']).split(',')[0].trim()
    : req.protocol;
  const currentOrigin = `${proto}://${host}`;
  const corsOrigin = resolveAllowedApiCorsOrigin(
    req.headers.origin,
    currentOrigin,
    process.env.APP_URL
  );
  res.setHeader('Vary', 'Origin');
  if (
    req.path === '/media/upload' ||
    req.path === '/media/delete' ||
    req.method === 'DELETE' ||
    req.method === 'PATCH' ||
    req.path.startsWith('/admin/') ||
    req.path.startsWith('/auth/')
  ) {
    if (corsOrigin) {
      res.setHeader('Access-Control-Allow-Origin', corsOrigin);
    }
  } else {
    res.setHeader('Access-Control-Allow-Origin', corsOrigin || '*');
  }
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, PATCH, DELETE, OPTIONS');
  res.setHeader(
    'Access-Control-Allow-Headers',
    'Content-Type, Authorization, X-Chat-Client-Id, X-Upload-Folder, X-Entity-Id, X-File-Name, X-Is-Primary, X-Upload-Kind, X-Application-Code'
  );
  res.setHeader('Cache-Control', 'no-store');
  if (req.method === 'OPTIONS') {
    res.status(204).end();
    return;
  }
  next();
});

const PRIMARY_SUPER_ADMIN_EMAIL = 'homerecipefoods.l@gmail.com';
const LEGACY_PROTECTED_SUPER_ADMIN_EMAIL = 'mdmahmudulhashan0@gmail.com';
const PROTECTED_SUPER_ADMIN_EMAILS = new Set<string>([
  PRIMARY_SUPER_ADMIN_EMAIL,
  LEGACY_PROTECTED_SUPER_ADMIN_EMAIL,
]);
const EXPECTED_FIREBASE_PROJECT_ID = 'homerecipefoods';
const FIREBASE_CERTS_URL =
  'https://www.googleapis.com/robot/v1/metadata/x509/securetoken@system.gserviceaccount.com';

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

const useServerAppletConfigFirst =
  (appletConfig.projectId || '').trim() === EXPECTED_FIREBASE_PROJECT_ID;
const envServerDbId = (process.env.VITE_FIREBASE_FIRESTORE_DATABASE_ID || '').trim();
const appletServerDbId = (appletConfig.firestoreDatabaseId || '').trim();

const firebaseProjectId = (
  (useServerAppletConfigFirst ? appletConfig.projectId : '') ||
  process.env.VITE_FIREBASE_PROJECT_ID ||
  appletConfig.projectId ||
  EXPECTED_FIREBASE_PROJECT_ID
).trim();
const firebaseApiKey = (
  (useServerAppletConfigFirst ? appletConfig.apiKey : '') ||
  process.env.VITE_FIREBASE_API_KEY ||
  appletConfig.apiKey ||
  ''
).trim();
const firestoreDatabaseId = (
  useServerAppletConfigFirst && appletServerDbId && appletServerDbId !== '(default)'
    ? appletServerDbId
    : envServerDbId && envServerDbId !== '(default)'
    ? envServerDbId
    : appletServerDbId || envServerDbId || '(default)'
).trim();

function sendError(
  res: Response,
  errorCode: string,
  message: string,
  status = 400,
  extra?: Record<string, unknown>
) {
  res.status(status).json({
    success: false,
    ok: false,
    error: errorCode,
    code: errorCode,
    message,
    ...(extra || {}),
  });
}

let cachedCerts: { keys: Record<string, string>; expiresAt: number } = {
  keys: {},
  expiresAt: 0,
};

async function getFirebasePublicCerts(): Promise<Record<string, string>> {
  const now = Date.now();
  if (now < cachedCerts.expiresAt && Object.keys(cachedCerts.keys).length > 0) {
    return cachedCerts.keys;
  }
  const resp = await fetch(FIREBASE_CERTS_URL);
  if (!resp.ok) {
    throw new Error('Failed to fetch Google Firebase public keys');
  }
  const keys = (await resp.json()) as Record<string, string>;
  const cacheControl = resp.headers.get('cache-control') || '';
  const maxAgeMatch = cacheControl.match(/max-age=(\d+)/);
  const maxAgeSec = maxAgeMatch ? Number(maxAgeMatch[1]) : 3600;
  cachedCerts = {
    keys,
    expiresAt: now + maxAgeSec * 1000,
  };
  return keys;
}

function base64UrlToBuffer(str: string): Buffer {
  const pad = '='.repeat((4 - (str.length % 4)) % 4);
  const b64 = (str + pad).replace(/-/g, '+').replace(/_/g, '/');
  return Buffer.from(b64, 'base64');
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

async function verifyFirebaseIdToken(idToken: string): Promise<VerifiedFirebaseToken> {
  const parts = idToken.split('.');
  if (parts.length !== 3) {
    throw new Error('Invalid JWT structure');
  }

  const [headerB64, payloadB64, sigB64] = parts;
  const header = JSON.parse(base64UrlToBuffer(headerB64).toString('utf-8')) as {
    alg?: string;
    kid?: string;
  };
  const payload = JSON.parse(base64UrlToBuffer(payloadB64).toString('utf-8')) as {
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

  const certs = await getFirebasePublicCerts();
  const certPem = certs[header.kid];
  if (!certPem) {
    throw new Error('Unknown signing key');
  }

  const verifier = crypto.createVerify('RSA-SHA256');
  verifier.update(`${headerB64}.${payloadB64}`);
  verifier.end();
  const isValidSig = verifier.verify(certPem, base64UrlToBuffer(sigB64));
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
  if (firebaseProjectId) {
    if (
      payload.aud !== firebaseProjectId ||
      payload.iss !== `https://securetoken.google.com/${firebaseProjectId}`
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

// Gemini client initialized per request inside shared/aiChat.ts using process.env.GEMINI_API_KEY

// Firebase service account validation & private_key \n handling lives in ./shared/firebaseServiceAccount.ts

let cachedServiceAccountToken: { token: string; expiresAt: number; clientEmail: string } | null =
  null;

function base64UrlEncode(input: Buffer | string): string {
  const buf = typeof input === 'string' ? Buffer.from(input, 'utf-8') : input;
  return buf.toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
}

async function getGoogleAdminAccessToken(sa: ServiceAccountConfig): Promise<string> {
  const now = Date.now();
  if (
    cachedServiceAccountToken &&
    cachedServiceAccountToken.clientEmail === sa.client_email &&
    now < cachedServiceAccountToken.expiresAt - 60_000
  ) {
    return cachedServiceAccountToken.token;
  }

  const iat = Math.floor(now / 1000);
  const exp = iat + 3600;
  const header = base64UrlEncode(JSON.stringify({ alg: 'RS256', typ: 'JWT' }));
  const claimSet = base64UrlEncode(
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
  let signature: string;
  try {
    const signer = crypto.createSign('RSA-SHA256');
    signer.update(signingInput);
    signer.end();
    signature = base64UrlEncode(signer.sign(sa.private_key));
  } catch {
    throw new Error('Firebase Admin private key initialization failed.');
  }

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

  cachedServiceAccountToken = {
    token: tokenJson.access_token,
    expiresAt: now + (tokenJson.expires_in || 3600) * 1000,
    clientEmail: sa.client_email,
  };
  return tokenJson.access_token;
}

interface CallerRbacCheck {
  allowed: boolean;
  isPrimarySuperAdmin: boolean;
  isSuperAdmin: boolean;
  canManageManagers: boolean;
  callerEmail: string;
  role: string;
  status: string;
  adminDocExists: boolean;
}

interface ExpressR2StoreStaffVerification extends R2StaffAuthorityContext {
  canManageManagers: boolean;
  adminDocExists: boolean;
  quotaExceeded?: boolean;
}

const VALID_EXPRESS_STAFF_ROLES = new Set<string>([
  'primary_super_admin',
  'super_admin',
  'admin',
  'manager',
  'editor',
  'moderator',
  'support_agent',
]);

async function resolveUnifiedStaffAuthorityExpress(params: {
  idToken: string;
  callerUid: string;
  callerEmail: string;
  claimsRole?: string;
  hrfStaffClaim?: boolean;
  staffStatusClaim?: string;
}): Promise<ExpressR2StoreStaffVerification> {
  const emailLower = params.callerEmail.trim().toLowerCase();
  const baseDeny = (quotaExceeded = false): ExpressR2StoreStaffVerification => ({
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
          firebaseProjectId
        )}/databases/${encodeURIComponent(
          firestoreDatabaseId
        )}/documents/admins/${encodeURIComponent(params.callerUid)}`
      : '';
    const rbacUrl = `https://firestore.googleapis.com/v1/projects/${encodeURIComponent(
      firebaseProjectId
    )}/databases/${encodeURIComponent(
      firestoreDatabaseId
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
        return { ...baseDeny(false), adminDocExists: true };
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
        return { ...baseDeny(false), adminDocExists };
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
      const rbacActive = Boolean(rbacData && rbacStatus === 'active' && VALID_EXPRESS_STAFF_ROLES.has(rbacRole));

      const effectiveRole = rawRole || rbacRole;
      const isActive = (explicitlyActive && VALID_EXPRESS_STAFF_ROLES.has(rawRole)) || rbacActive;

      if (isActive && VALID_EXPRESS_STAFF_ROLES.has(effectiveRole)) {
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
          source: explicitlyActive && VALID_EXPRESS_STAFF_ROLES.has(rawRole) ? 'admins' : 'rbac_roles',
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
      const isActive = rbacStatus === 'active' && VALID_EXPRESS_STAFF_ROLES.has(rbacRole);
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
        VALID_EXPRESS_STAFF_ROLES.has(params.claimsRole)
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

async function verifyCallerStaffAuthority(
  idToken: string,
  callerEmail: string,
  callerUid = ''
): Promise<CallerRbacCheck> {
  const resolved = await resolveUnifiedStaffAuthorityExpress({
    idToken,
    callerUid,
    callerEmail,
  });
  return {
    allowed: resolved.allowed && (resolved.isSuperAdmin || resolved.canManageManagers),
    isPrimarySuperAdmin: resolved.isPrimarySuperAdmin,
    isSuperAdmin: resolved.isSuperAdmin,
    canManageManagers: resolved.canManageManagers,
    callerEmail: resolved.email,
    role: resolved.role,
    status: resolved.status,
    adminDocExists: resolved.adminDocExists,
  };
}

async function verifyCatalogUploadAuthority(
  idToken: string,
  callerUid: string,
  callerEmail: string
): Promise<{ allowed: boolean; role: string }> {
  const resolved = await resolveUnifiedStaffAuthorityExpress({
    idToken,
    callerUid,
    callerEmail,
  });
  if (!resolved.allowed) {
    return { allowed: false, role: 'customer' };
  }
  const hasCatalogPerm =
    resolved.isSuperAdmin ||
    (resolved.hasExplicitPermissions
      ? CATALOG_UPLOAD_PERMISSIONS.some((perm) => resolved.permissions.includes(perm))
      : CATALOG_UPLOAD_STAFF_ROLES.has(resolved.role));
  return { allowed: hasCatalogPerm, role: resolved.role };
}

async function syncFirebaseStaffCustomClaims(params: {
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

function mapIdentityToolkitError(rawCode: string): {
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
  const rand = crypto.randomBytes(4);
  let suffix = '';
  for (let i = 0; i < 4; i += 1) {
    suffix += chars[rand[i] % chars.length];
  }
  return `MGR-${year}-${suffix}`;
}

async function firestoreDocExists(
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

async function managerIdExists(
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

async function lookupFirebaseAuthUserByEmail(params: {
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

async function commitStaffProfileFirestore(params: {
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

async function rollbackCreatedAuthUser(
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

app.get('/api/health', (_req, res) => {
  res.json({
    success: true,
    ok: true,
    brand: 'Home Recipe Foods',
    runtime: 'express-server',
    firebaseProjectId,
  });
});

app.post('/api/auth/session-init', async (req, res) => {
  try {
    const authHeader = req.headers.authorization || '';
    const token = authHeader.startsWith('Bearer ') ? authHeader.slice(7).trim() : '';
    if (!token) {
      const cookies = parseCookieHeader(req.headers.cookie);
      const rawCookieToken = cookies[SESSION_COOKIE_NAME];
      if (rawCookieToken) {
        const parsed = await verifySignedSessionToken(rawCookieToken, EXPRESS_DEV_SESSION_SECRET);
        if (parsed) {
          const localRecord = readLocalExpressAdmins().find(
            (a) => a.uid === parsed.uid || a.email.toLowerCase() === parsed.email.toLowerCase()
          );
          if (localRecord && localRecord.status === 'active') {
            const saCheck = inspectServiceAccountConfig(
              process.env.FIREBASE_SERVICE_ACCOUNT_JSON,
              SHARED_EXPECTED_FIREBASE_PROJECT_ID || firebaseProjectId
            );
            res.json({
              success: true,
              ok: true,
              verified: true,
              uid: localRecord.uid,
              email: localRecord.email,
              username: localRecord.username || '',
              displayName: localRecord.displayName || localRecord.name || localRecord.email,
              isPrimarySuperAdmin:
                isSuperAdminRole(localRecord.role) &&
                localRecord.email.toLowerCase() === PRIMARY_SUPER_ADMIN_EMAIL,
              authorizedSuperAdmin: isSuperAdminRole(localRecord.role),
              adminDocExists: true,
              adminDocCreated: false,
              adminDocPath: `admins/${localRecord.uid}`,
              adminRole: localRecord.role,
              permissions: localRecord.permissions,
              hasAdminCredentials: true,
              firebaseAdminReady: saCheck.ok,
              d1Ready: true,
              claimsSynced: false,
              serviceAccountStatus: saCheck.ok ? 'Ready' : 'd1_only_ready',
              serviceAccountMessage: saCheck.ok
                ? 'Admin SDK + Local D1 Session: Ready'
                : 'Local D1 Session Active (Firebase Admin SDK optional)',
              role: localRecord.role,
            });
            return;
          }
        }
      }
      sendError(res, 'UNAUTHORIZED', 'Missing Bearer token or active session.', 401);
      return;
    }

    const decoded = await verifyFirebaseIdToken(token);
    if (!decoded.email || !decoded.emailVerified) {
      res.status(403).json({
        success: false,
        verified: false,
        authorizedSuperAdmin: false,
        role: 'customer',
      });
      return;
    }

    let authority = await verifyCallerStaffAuthority(token, decoded.email, decoded.uid);
    const saCheck = inspectServiceAccountConfig(
      process.env.FIREBASE_SERVICE_ACCOUNT_JSON,
      SHARED_EXPECTED_FIREBASE_PROJECT_ID || firebaseProjectId
    );
    let cryptoInitialized = saCheck.ok;
    if (saCheck.ok) {
      try {
        crypto.createPrivateKey(saCheck.config.private_key);
      } catch {
        cryptoInitialized = false;
      }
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
      : 'Firebase Admin private key could not be initialized.';

    let adminDocExists = authority.adminDocExists;
    let adminDocCreated = false;
    const adminDocPath = `admins/${decoded.uid}`;

    let adminToken: string | null = null;
    if (saCheck.ok && cryptoInitialized) {
      try {
        adminToken = await getGoogleAdminAccessToken(saCheck.config);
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
        const targetProject = saCheck.ok ? saCheck.config.project_id : firebaseProjectId;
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
            authority = await verifyCallerStaffAuthority(token, decoded.email, decoded.uid);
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
        claimsSynced = await syncFirebaseStaffCustomClaims({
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

    res.json({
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
      hasAdminCredentials: true,
      firebaseAdminReady: saCheck.ok && cryptoInitialized,
      d1Ready: true,
      claimsSynced,
      serviceAccountStatus: saCheck.ok && cryptoInitialized ? 'Ready' : 'd1_only_ready',
      serviceAccountMessage:
        saCheck.ok && cryptoInitialized
          ? serviceAccountMessage
          : 'Cloudflare D1 / Local Auth Ready (Firebase Admin SDK optional)',
      role: isSuperAdminRole(authority.role) && authority.status === 'active'
        ? authority.role
        : ['admin', 'manager', 'editor', 'moderator', 'support_agent'].includes(authority.role) && authority.status === 'active'
        ? authority.role
        : authority.canManageManagers
        ? 'manager'
        : 'customer',
    });
  } catch {
    sendError(res, 'UNAUTHORIZED', 'Invalid or expired Firebase ID token.', 401);
  }
});

async function handleCreateAdminUser(
  req: Request,
  res: Response,
  defaultMode: 'new_auth' | 'existing_auth' = 'new_auth'
) {
  try {
    const authHeader = req.headers.authorization || '';
    const idToken = authHeader.startsWith('Bearer ') ? authHeader.slice(7).trim() : '';
    if (!idToken) {
      sendError(res, 'UNAUTHORIZED', 'Missing Authorization Bearer token.', 401);
      return;
    }

    let decoded: VerifiedFirebaseToken;
    try {
      decoded = await verifyFirebaseIdToken(idToken);
    } catch {
      sendError(res, 'UNAUTHORIZED', 'Invalid or expired Firebase ID token.', 401);
      return;
    }
    if (!decoded.email || !decoded.emailVerified) {
      sendError(res, 'UNVERIFIED_ADMIN', 'Verified administrator token required.', 403);
      return;
    }

    const clientIp =
      (typeof req.headers['x-forwarded-for'] === 'string'
        ? req.headers['x-forwarded-for'].split(',')[0]?.trim()
        : '') ||
      req.ip ||
      'express-ip';
    const rateCheck = checkAdminRateLimit(`${clientIp}:${decoded.uid}`);
    if (rateCheck.allowed === false) {
      res.setHeader('Retry-After', String(rateCheck.retryAfterSec));
      sendError(res, rateCheck.code, rateCheck.message, rateCheck.status, {
        retryAfterSec: rateCheck.retryAfterSec,
      });
      return;
    }

    const authority = await verifyCallerStaffAuthority(idToken, decoded.email, decoded.uid);
    if (!authority.isSuperAdmin) {
      sendError(
        res,
        'PERMISSION_DENIED',
        'Only a verified Super Admin can create Admin, Manager, or Staff accounts.',
        403
      );
      return;
    }

    const body = (req.body || {}) as {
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
      sendError(res, 'VALIDATION_ERROR', 'Full Name is required.', 400);
      return;
    }
    if (!cleanEmail || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(cleanEmail)) {
      sendError(res, 'INVALID_EMAIL', 'Please enter a valid email address.', 400);
      return;
    }
    if (PROTECTED_SUPER_ADMIN_EMAILS.has(cleanEmail)) {
      sendError(
        res,
        'EMAIL_EXISTS',
        'এই email দিয়ে ইতিমধ্যে একটি সুরক্ষিত Super Admin account রয়েছে।',
        409
      );
      return;
    }
    if (!['super_admin', 'admin', 'manager', 'editor', 'moderator', 'support_agent'].includes(cleanRole)) {
      sendError(res, 'VALIDATION_ERROR', 'Invalid role selected.', 400);
      return;
    }
    const targetRole = cleanRole as StaffRole;

    if (targetRole === 'super_admin') {
      if (!authority.isPrimarySuperAdmin || body.allowSuperAdminCreation !== true) {
        sendError(
          res,
          'PERMISSION_DENIED',
          'Only the primary Super Admin can explicitly authorize creating another Super Admin account.',
          403
        );
        return;
      }
    }
    if (mode === 'new_auth' && (typeof body.password !== 'string' || body.password.length < 8)) {
      sendError(res, 'WEAK_PASSWORD', 'Password must be at least 8 characters.', 400);
      return;
    }
    if (cleanUsername === 'mahmud') {
      sendError(res, 'VALIDATION_ERROR', 'Username "mahmud" is reserved.', 400);
      return;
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
      sendError(
        res,
        'VALIDATION_ERROR',
        'Manager ID must be 3–40 characters using letters, numbers, - or _.',
        400
      );
      return;
    }
    const cleanManagerTitle =
      targetRole === 'manager'
        ? (typeof body.managerTitle === 'string' && body.managerTitle.trim()
            ? body.managerTitle.trim()
            : 'Store Manager'
          ).slice(0, 100)
        : '';

    const saCheck = inspectServiceAccountConfig(
      process.env.FIREBASE_SERVICE_ACCOUNT_JSON,
      SHARED_EXPECTED_FIREBASE_PROJECT_ID || firebaseProjectId
    );

    let adminToken: string | null = null;
    if (saCheck.ok) {
      try {
        adminToken = await getGoogleAdminAccessToken(saCheck.config);
      } catch {
        adminToken = null;
      }
    }

    const localCollisions = checkLocalExpressAdminCollisions({
      email: cleanEmail,
      username: cleanUsername || undefined,
      managerId: cleanManagerId || undefined,
    });
    if (localCollisions.emailExists) {
      sendError(res, 'EMAIL_EXISTS', 'এই email দিয়ে ইতিমধ্যে একটি account রয়েছে।', 409);
      return;
    }
    if (localCollisions.usernameExists) {
      sendError(res, 'USERNAME_EXISTS', `Username "@${cleanUsername}" is already in use.`, 409);
      return;
    }
    if (localCollisions.managerIdExists) {
      sendError(res, 'MANAGER_ID_EXISTS', `Manager ID "${cleanManagerId}" is already assigned.`, 409);
      return;
    }

    const successMessageFallback =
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

    if (!saCheck.ok || !adminToken) {
      const targetUid = `adm_${Date.now()}_${crypto.randomBytes(5).toString('hex')}`;
      await upsertLocalExpressAdmin({
        uid: targetUid,
        email: cleanEmail,
        username: cleanUsername,
        name: cleanName,
        displayName: cleanName,
        phone: cleanPhone,
        managerId: cleanManagerId,
        managerTitle: cleanManagerTitle,
        role: targetRole,
        permissions: sanitizedPermissions,
        status: cleanStatus,
        password: mode === 'new_auth' && typeof body.password === 'string' ? body.password : undefined,
        creatorEmail: decoded.email,
      });
      res.status(201).json({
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
        message: successMessageFallback,
      });
      return;
    }

    const targetProject = saCheck.config.project_id;

    const existingRbacDoc = await firestoreDocExists(
      adminToken,
      targetProject,
      firestoreDatabaseId,
      'rbac_roles',
      cleanEmail
    );
    if (existingRbacDoc) {
      sendError(
        res,
        'EMAIL_EXISTS',
        'এই email দিয়ে ইতিমধ্যে একটি account রয়েছে।',
        409
      );
      return;
    }

    if (cleanUsername) {
      const existingUsernameDoc = await firestoreDocExists(
        adminToken,
        targetProject,
        firestoreDatabaseId,
        'admin_usernames',
        cleanUsername
      );
      if (existingUsernameDoc) {
        sendError(
          res,
          'USERNAME_EXISTS',
          `Username "@${cleanUsername}" is already in use.`,
          409
        );
        return;
      }
    }

    if (targetRole === 'manager' && cleanManagerId) {
      const existingMgrId = await managerIdExists(
        adminToken,
        targetProject,
        firestoreDatabaseId,
        cleanManagerId
      );
      if (existingMgrId) {
        sendError(
          res,
          'MANAGER_ID_EXISTS',
          `Manager ID "${cleanManagerId}" is already assigned.`,
          409
        );
        return;
      }
    }

    let targetUid = '';
    let targetEmail = cleanEmail;
    let existingUserDoc = false;
    let emailVerifiedResult = true;

    if (mode === 'existing_auth') {
      const lookup = await lookupFirebaseAuthUserByEmail({
        adminToken,
        projectId: targetProject,
        email: cleanEmail,
      });
      if (lookup.ok === false) {
        sendError(res, lookup.code, lookup.message, lookup.status);
        return;
      }
      if (lookup.uid === decoded.uid) {
        sendError(
          res,
          'PERMISSION_DENIED',
          'You cannot overwrite your own active Super Admin record.',
          403
        );
        return;
      }
      const existingAdminDoc = await firestoreDocExists(
        adminToken,
        targetProject,
        firestoreDatabaseId,
        'admins',
        lookup.uid
      );
      if (existingAdminDoc) {
        sendError(
          res,
          'EMAIL_EXISTS',
          'এই email দিয়ে ইতিমধ্যে একটি account রয়েছে।',
          409
        );
        return;
      }
      existingUserDoc = await firestoreDocExists(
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
        const mapped = mapIdentityToolkitError(rawCode);
        sendError(res, mapped.code, mapped.message, mapped.status);
        return;
      }

      targetUid = createJson.localId;
      targetEmail = (createJson.email || cleanEmail).toLowerCase();
    }

    const firestoreResult = await commitStaffProfileFirestore({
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
        rolledBack = await rollbackCreatedAuthUser(
          adminToken,
          targetProject,
          targetUid
        );
      }
      sendError(
        res,
        'FIRESTORE_PROFILE_FAILED',
        rolledBack
          ? 'Failed to create Firestore user profile; newly created Auth user was automatically rolled back.'
          : 'Failed to create Firestore user profile.',
        500,
        { rolledBack }
      );
      return;
    }

    await syncFirebaseStaffCustomClaims({
      adminToken,
      projectId: targetProject,
      uid: targetUid,
      role: targetRole,
      status: cleanStatus,
    });

    await upsertLocalExpressAdmin({
      uid: targetUid,
      email: targetEmail,
      username: cleanUsername,
      name: cleanName,
      displayName: cleanName,
      phone: cleanPhone,
      managerId: cleanManagerId,
      managerTitle: cleanManagerTitle,
      role: targetRole,
      permissions: sanitizedPermissions,
      status: cleanStatus,
      password: mode === 'new_auth' && typeof body.password === 'string' ? body.password : undefined,
      creatorEmail: decoded.email,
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

    res.status(201).json({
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
      authMode: 'admin_sdk+d1',
      mode,
      d1Synced: true,
      firestoreSynced: true,
      message: successMessage,
    });
  } catch (err) {
    console.error('Create staff user error:', err instanceof Error ? err.message : 'Unknown error');
    sendError(
      res,
      'INTERNAL_SERVER_ERROR',
      'Unexpected server error while creating administrator account.',
      500
    );
  }
}

app.post('/api/admin/users', (req, res) => handleCreateAdminUser(req, res, 'new_auth'));
app.post('/api/admin/create-user', (req, res) => handleCreateAdminUser(req, res, 'new_auth'));
app.post('/api/admin/create', (req, res) => handleCreateAdminUser(req, res, 'new_auth'));
app.post('/api/admin/assign-user', (req, res) => handleCreateAdminUser(req, res, 'existing_auth'));

app.post('/api/admin/rollback-user', async (req, res) => {
  try {
    const authHeader = req.headers.authorization || '';
    const idToken = authHeader.startsWith('Bearer ') ? authHeader.slice(7).trim() : '';
    if (!idToken) {
      sendError(res, 'UNAUTHORIZED', 'Missing Authorization Bearer token.', 401);
      return;
    }

    let decoded: VerifiedFirebaseToken;
    try {
      decoded = await verifyFirebaseIdToken(idToken);
    } catch {
      sendError(res, 'UNAUTHORIZED', 'Invalid or expired Firebase ID token.', 401);
      return;
    }
    if (!decoded.email || !decoded.emailVerified) {
      sendError(res, 'UNVERIFIED_ADMIN', 'Verified administrator token required.', 403);
      return;
    }

    const authority = await verifyCallerStaffAuthority(idToken, decoded.email, decoded.uid);
    if (!authority.isSuperAdmin) {
      sendError(res, 'PERMISSION_DENIED', 'Unauthorized rollback request.', 403);
      return;
    }

    const { uid } = (req.body || {}) as { uid?: string };
    const targetUid = typeof uid === 'string' ? uid.trim() : '';
    if (!targetUid || targetUid === decoded.uid) {
      sendError(res, 'INVALID_REQUEST', 'Invalid rollback target UID.', 400);
      return;
    }

    const saCheck = inspectServiceAccountConfig(
      process.env.FIREBASE_SERVICE_ACCOUNT_JSON,
      firebaseProjectId
    );
    if (!saCheck.ok) {
      sendError(res, saCheck.errorCode, saCheck.message, saCheck.status);
      return;
    }

    const adminToken = await getGoogleAdminAccessToken(saCheck.config);
    const rolledBack = await rollbackCreatedAuthUser(
      adminToken,
      saCheck.config.project_id,
      targetUid
    );
    if (!rolledBack) {
      sendError(res, 'ROLLBACK_FAILED', 'Admin SDK rollback delete failed.', 500);
      return;
    }
    res.json({ success: true, ok: true });
  } catch {
    sendError(res, 'ROLLBACK_FAILED', 'Rollback failed.', 500);
  }
});

app.post('/api/admin/update-user-status', async (req, res) => {
  try {
    const authHeader = req.headers.authorization || '';
    const idToken = authHeader.startsWith('Bearer ') ? authHeader.slice(7).trim() : '';
    if (!idToken) {
      sendError(res, 'UNAUTHORIZED', 'Missing Authorization Bearer token.', 401);
      return;
    }

    let decoded: VerifiedFirebaseToken;
    try {
      decoded = await verifyFirebaseIdToken(idToken);
    } catch {
      sendError(res, 'UNAUTHORIZED', 'Invalid or expired Firebase ID token.', 401);
      return;
    }
    if (!decoded.email || !decoded.emailVerified) {
      sendError(res, 'UNVERIFIED_ADMIN', 'Verified administrator token required.', 403);
      return;
    }

    const clientIp =
      (typeof req.headers['x-forwarded-for'] === 'string'
        ? req.headers['x-forwarded-for'].split(',')[0]?.trim()
        : '') ||
      req.ip ||
      'express-ip';
    const rateCheck = checkAdminRateLimit(`${clientIp}:${decoded.uid}`);
    if (rateCheck.allowed === false) {
      res.setHeader('Retry-After', String(rateCheck.retryAfterSec));
      sendError(res, rateCheck.code, rateCheck.message, rateCheck.status, {
        retryAfterSec: rateCheck.retryAfterSec,
      });
      return;
    }

    const authority = await verifyCallerStaffAuthority(idToken, decoded.email, decoded.uid);
    if (!authority.allowed) {
      sendError(res, 'PERMISSION_DENIED', 'Insufficient privileges.', 403);
      return;
    }

    const { uid, email, role, disabled } = (req.body || {}) as {
      uid?: string;
      email?: string;
      role?: string;
      disabled?: boolean;
    };

    const cleanEmail = typeof email === 'string' ? email.trim().toLowerCase() : '';
    const cleanUid = typeof uid === 'string' ? uid.trim() : '';

    if (PROTECTED_SUPER_ADMIN_EMAILS.has(cleanEmail) || (cleanUid && cleanUid === decoded.uid)) {
      sendError(
        res,
        'PERMISSION_DENIED',
        'Protected Super Admin or current session cannot be disabled.',
        403
      );
      return;
    }
    if (!authority.isSuperAdmin && role !== 'manager') {
      sendError(
        res,
        'PERMISSION_DENIED',
        'Only a Super Admin can modify non-manager accounts.',
        403
      );
      return;
    }

    const saCheck = inspectServiceAccountConfig(
      process.env.FIREBASE_SERVICE_ACCOUNT_JSON,
      firebaseProjectId
    );
    if (!saCheck.ok || !cleanUid || cleanUid.startsWith('adm_')) {
      res.json({ success: true, ok: true, authSynced: false });
      return;
    }

    const adminToken = await getGoogleAdminAccessToken(saCheck.config);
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
          disableUser: Boolean(disabled),
          ...(typeof role === 'string' && role
            ? {
                customAttributes: JSON.stringify({
                  hrf_staff:
                    !Boolean(disabled) &&
                    ['primary_super_admin', 'super_admin', 'admin', 'manager', 'editor'].includes(role),
                  role,
                  staff_status: Boolean(disabled) ? 'disabled' : 'active',
                }),
              }
            : {}),
        }),
      }
    );

    if (!updateResp.ok) {
      const errJson = (await updateResp.json()) as { error?: { message?: string } };
      sendError(
        res,
        'AUTH_UPDATE_FAILED',
        errJson.error?.message || 'Failed to update Firebase Auth user status.',
        400
      );
      return;
    }

    res.json({ success: true, ok: true, authSynced: true });
  } catch (err) {
    console.error('Update user status error:', err instanceof Error ? err.message : 'Unknown error');
    sendError(res, 'INTERNAL_SERVER_ERROR', 'Failed to update user status.', 500);
  }
});

app.post('/api/admin/reset-password', async (req, res) => {
  try {
    const staff = await authenticateR2StoreAdminExpress(req, res);
    if (!staff) return;
    if (!staff.isSuperAdmin) {
      sendError(res, 'PERMISSION_DENIED', 'Only a Super Admin can reset staff passwords.', 403);
      return;
    }

    const { email, uid, newPassword } = (req.body || {}) as {
      email?: string;
      uid?: string;
      newPassword?: string;
    };
    const cleanEmail = typeof email === 'string' ? email.trim().toLowerCase() : '';
    const cleanUid = typeof uid === 'string' ? uid.trim() : '';
    if (!cleanEmail || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(cleanEmail)) {
      sendError(res, 'VALIDATION_ERROR', 'Valid target email address is required.', 400);
      return;
    }

    if (typeof newPassword === 'string' && newPassword) {
      if (newPassword.length < 8 || newPassword.length > 128) {
        sendError(res, 'WEAK_PASSWORD', 'Password must be between 8 and 128 characters.', 400);
        return;
      }
      await updateLocalExpressAdminPassword(cleanUid || cleanEmail, newPassword);
      res.json({ success: true, ok: true, mode: 'direct_password_reset', d1Synced: true, email: cleanEmail });
      return;
    }

    if (!firebaseApiKey) {
      sendError(res, 'FIREBASE_CONFIG_MISSING', 'Firebase Web API key missing on server.', 500);
      return;
    }

    const resetResp = await fetch(
      `https://identitytoolkit.googleapis.com/v1/accounts:sendOobCode?key=${encodeURIComponent(
        firebaseApiKey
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
      const mapped = mapIdentityToolkitError(errJson.error?.message || 'RESET_FAILED');
      sendError(res, mapped.code, mapped.message, mapped.status);
      return;
    }

    res.json({ success: true, ok: true, email: cleanEmail });
  } catch (err) {
    console.error('Reset password error:', err instanceof Error ? err.message : 'Unknown error');
    sendError(res, 'INTERNAL_SERVER_ERROR', 'Failed to reset password.', 500);
  }
});

app.post('/api/admin/delete-user', async (req, res) => {
  try {
    const staff = await authenticateR2StoreAdminExpress(req, res);
    if (!staff) return;
    if (!staff.isSuperAdmin) {
      sendError(res, 'PERMISSION_DENIED', 'Only a Super Admin can delete user accounts.', 403);
      return;
    }

    const { uid, email } = (req.body || {}) as { uid?: string; email?: string };
    const cleanEmail = typeof email === 'string' ? email.trim().toLowerCase() : '';
    const cleanUid = typeof uid === 'string' ? uid.trim() : '';

    if (PROTECTED_SUPER_ADMIN_EMAILS.has(cleanEmail) || (cleanUid && cleanUid === staff.uid)) {
      sendError(
        res,
        'PERMISSION_DENIED',
        'Protected Super Admin or current account cannot be deleted.',
        403
      );
      return;
    }

    const localDeleted = deleteLocalExpressAdmin(cleanUid || cleanEmail);

    const saCheck = inspectServiceAccountConfig(
      process.env.FIREBASE_SERVICE_ACCOUNT_JSON,
      firebaseProjectId
    );
    if (!saCheck.ok || !cleanUid || cleanUid.startsWith('adm_')) {
      res.json({ success: true, ok: true, d1Deleted: localDeleted, authDeleted: false });
      return;
    }

    const adminToken = await getGoogleAdminAccessToken(saCheck.config);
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
        sendError(
          res,
          code,
          'Failed to delete user from Firebase Authentication.',
          400
        );
        return;
      }
    }

    res.json({ success: true, ok: true, d1Deleted: localDeleted, authDeleted: true });
  } catch (err) {
    console.error('Delete user error:', err instanceof Error ? err.message : 'Unknown error');
    sendError(res, 'INTERNAL_SERVER_ERROR', 'Failed to delete user.', 500);
  }
});

app.get('/robots.txt', (req, res) => {
  const origin = process.env.APP_URL || `${req.protocol}://${req.get('host')}`;
  res.type('text/plain').send(
    `User-agent: *\nAllow: /\nDisallow: /mahmud\nDisallow: /admin\nSitemap: ${origin}/sitemap.xml\n`
  );
});

app.get('/sitemap.xml', (req, res) => {
  const origin = process.env.APP_URL || `${req.protocol}://${req.get('host')}`;
  const staticRoutes = [
    '/',
    '/products',
    '/showrooms',
    '/complaint',
    '/about',
    '/contact',
    '/category/fast-food',
    '/category/bread',
    '/category/pastry',
    '/category/frozen-items',
    '/category/special-sweets',
    '/category/dry-sweets',
    '/category/cookies',
    '/category/custom-cake',
    '/category/akd-box',
    '/occasion/wedding',
    '/occasion/birthday',
    '/occasion/office-party',
    '/occasion/anniversary',
    '/occasion/family-event',
    '/occasion/eid',
    '/occasion/iftar',
    '/occasion/mehedi',
    '/occasion/akd',
    '/occasion/aqiqah',
    '/occasion/gift',
    '/product/chocolate-cake',
    '/product/chicken-burger',
    '/product/akd-luxury-gift-box',
  ];

  const xml = `<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
${staticRoutes
  .map(
    (route) => `  <url>
    <loc>${origin}${route}</loc>
    <changefreq>weekly</changefreq>
  </url>`
  )
  .join('\n')}
</urlset>`;

  res.type('application/xml').send(xml);
});

async function buildSelectiveAiPayloadExpress(
  body: AiChatRequestBody
): Promise<AiChatRequestBody> {
  const cleanMessage = typeof body.message === 'string' ? body.message.trim().slice(0, 1500) : '';
  const history = Array.isArray(body.history)
    ? (body.history as Array<{ role?: string; text?: string }>)
    : undefined;
  if (!cleanMessage) return body;

  let products: Record<string, unknown>[] = [];
  let categories: Record<string, unknown>[] = [];
  let outlets: Record<string, unknown>[] = [];
  let knowledge: Record<string, unknown>[] = [];
  let siteSettings: Record<string, unknown> | null = null;

  try {
    const [prodRes, catRes, outRes, knowRes, setRes] = await Promise.all([
      readR2StoreEnvelopeExpress('products'),
      readR2StoreEnvelopeExpress('categories'),
      readR2StoreEnvelopeExpress('showrooms'),
      readR2StoreEnvelopeExpress('ai_knowledge'),
      readR2StoreEnvelopeExpress('site_settings'),
    ]);
    if (prodRes.ok) products = Object.values(prodRes.envelope.items);
    if (catRes.ok) categories = Object.values(catRes.envelope.items);
    if (outRes.ok) outlets = Object.values(outRes.envelope.items);
    if (knowRes.ok) knowledge = Object.values(knowRes.envelope.items);
    if (setRes.ok) siteSettings = Object.values(setRes.envelope.items)[0] || null;
  } catch {
    // Use canonical seed fallback in local dev without R2 credentials
  }

  if (products.length === 0) {
    products = PRODUCT_MASTER_LIST.map((p) => ({
      id: p.id,
      slug: p.slug,
      name: p.nameBn,
      nameBn: p.nameBn,
      nameEn: p.nameEn,
      category: p.categorySlug,
      categorySlug: p.categorySlug,
      categoryName: p.categoryBn,
      categoryNameEn: p.categoryNameEn,
      unit: p.unit,
      priceUnit: p.unit,
      price: p.price,
      visible: true,
      deleted: false,
    }));
  }
  if (categories.length === 0) {
    categories = MASTER_CATEGORY_DEFINITIONS.map((c) => ({
      id: c.slug,
      slug: c.slug,
      name: c.categoryBn,
      nameEn: c.nameEn,
      visible: true,
      deleted: false,
    }));
  }
  if (outlets.length === 0) {
    outlets = CANONICAL_OUTLET_SHOWROOMS as unknown as Record<string, unknown>[];
  }
  if (!siteSettings) {
    siteSettings = {
      brandName: 'Home Recipe Foods',
      hotline: '+8801826815382',
      supportPhone: '+8801826815382',
      openingHours: '8:00 AM – 10:30 PM',
    };
  }

  const selective = selectAiContextFromRecords({
    query: cleanMessage,
    history,
    products,
    categories,
    outlets,
    knowledge,
    siteSettings,
  });

  return {
    ...body,
    catalogContext: selective,
  };
}

async function handleAiChatEndpoint(req: Request, res: Response) {
  const forwardedFor = req.headers['x-forwarded-for'];
  const forwardedIp = Array.isArray(forwardedFor)
    ? forwardedFor[0]
    : typeof forwardedFor === 'string'
    ? forwardedFor.split(',')[0]?.trim()
    : '';
  const clientIp = forwardedIp || req.ip || 'express-ip';
  const rawHeaderClientId = req.headers['x-chat-client-id'];
  const headerClientId =
    (Array.isArray(rawHeaderClientId) ? rawHeaderClientId[0] : rawHeaderClientId)?.trim() || '';
  const rateLimitKey = headerClientId ? `${clientIp}:${headerClientId}` : clientIp;

  const slot = acquireAiRateLimitSlot(rateLimitKey);
  if (slot.allowed === false) {
    res.setHeader('Retry-After', String(slot.retryAfterSec));
    sendError(res, slot.code, slot.message, slot.status, {
      upstreamStatus: 429,
      retryAfterSec: slot.retryAfterSec,
      reason: slot.reason,
    });
    return;
  }

  try {
    const body = (req.body && typeof req.body === 'object' && !Array.isArray(req.body)
      ? req.body
      : {}) as AiChatRequestBody & { stream?: boolean };
    const selectiveBody = await buildSelectiveAiPayloadExpress(body);
    const wantsStream =
      req.query.stream === '1' ||
      body.stream === true ||
      String(req.headers.accept || '').includes('text/event-stream');

    if (wantsStream) {
      const streamInit = await streamAiChatRequest(selectiveBody, process.env.GEMINI_API_KEY);
      if (!streamInit.ok) {
        if (streamInit.status === 429) {
          res.setHeader('Retry-After', String(streamInit.retryAfterSec ?? 10));
        }
        sendError(res, streamInit.code, streamInit.message, streamInit.status, {
          ...(streamInit.upstreamStatus ? { upstreamStatus: streamInit.upstreamStatus } : {}),
          ...(streamInit.retryAfterSec ? { retryAfterSec: streamInit.retryAfterSec } : {}),
        });
        return;
      }
      if (!('stream' in streamInit)) {
        res.json({ success: true, ok: true, reply: streamInit.reply, disabled: true });
        return;
      }

      res.status(200);
      res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
      res.setHeader('Cache-Control', 'no-cache, no-transform');
      const reader = streamInit.stream.getReader();
      try {
        while (true) {
          const { value, done } = await reader.read();
          if (done) break;
          if (value) res.write(Buffer.from(value));
        }
      } finally {
        res.end();
      }
      return;
    }

    const result = await processAiChatRequest(selectiveBody, process.env.GEMINI_API_KEY);
    if (!result.ok) {
      if (result.status === 429) {
        res.setHeader('Retry-After', String(result.retryAfterSec ?? 10));
      }
      sendError(res, result.code, result.message, result.status, {
        ...(result.upstreamStatus ? { upstreamStatus: result.upstreamStatus } : {}),
        ...(result.retryAfterSec ? { retryAfterSec: result.retryAfterSec } : {}),
      });
      return;
    }

    res.json({
      success: true,
      ok: true,
      reply: result.reply,
      ...(result.disabled ? { disabled: true } : {}),
    });
  } catch {
    sendError(
      res,
      'worker_internal_error',
      'Unexpected server error while processing AI Assistant request.',
      500
    );
  } finally {
    slot.release();
  }
}

app.get('/api/media/health', (_req, res) => {
  const s3Configured = inspectR2S3Credentials(process.env).configured;
  res.json({
    success: true,
    ok: s3Configured,
    provider: 'cloudflare-r2',
    bindingName: 'PRODUCT_IMAGES',
    bucketName: DEFAULT_R2_BUCKET_NAME,
    bindingActive: false,
    s3FallbackActive: s3Configured,
  });
});

app.head('/api/media/file/*', async (req, res) => {
  try {
    const rawKey = req.path.replace(/^\/api\/media\/file\//, '');
    const objectKey = validateR2ReadKey(rawKey);
    if (!objectKey) {
      res.status(404).end();
      return;
    }

    const s3Creds = inspectR2S3Credentials(process.env);
    if (!s3Creds.configured) {
      res.status(503).end();
      return;
    }

    const s3Resp = await headObjectFromR2S3({
      creds: s3Creds.creds,
      objectKey,
    });
    if (!s3Resp.ok) {
      res.status(s3Resp.status === 404 ? 404 : 502).end();
      return;
    }

    const rawMime = (s3Resp.headers.get('content-type') || '').toLowerCase();
    const safeMime = (ALLOWED_MEDIA_MIME_TYPES as readonly string[]).includes(rawMime)
      ? rawMime
      : objectKey.endsWith('.png')
      ? 'image/png'
      : objectKey.endsWith('.webp')
      ? 'image/webp'
      : objectKey.endsWith('.gif')
      ? 'image/gif'
      : 'image/jpeg';

    res.setHeader('Content-Type', safeMime);
    res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    const contentLength = s3Resp.headers.get('content-length');
    if (contentLength) {
      res.setHeader('Content-Length', contentLength);
    }
    res.status(200).end();
  } catch {
    res.status(500).end();
  }
});

app.get('/api/media/file/*', async (req, res) => {
  try {
    const rawKey = req.path.replace(/^\/api\/media\/file\//, '');
    const objectKey = validateR2ReadKey(rawKey);
    if (!objectKey) {
      res.status(404).send('Not found');
      return;
    }

    const s3Creds = inspectR2S3Credentials(process.env);
    if (!s3Creds.configured) {
      res.status(503).send('Cloudflare R2 credentials not configured on Express server.');
      return;
    }

    const s3Resp = await getObjectFromR2S3({
      creds: s3Creds.creds,
      objectKey,
    });
    if (!s3Resp.ok) {
      res.status(s3Resp.status === 404 ? 404 : 502).send('Image not found');
      return;
    }

    const rawMime = (s3Resp.headers.get('content-type') || '').toLowerCase();
    const safeMime = (ALLOWED_MEDIA_MIME_TYPES as readonly string[]).includes(rawMime)
      ? rawMime
      : objectKey.endsWith('.png')
      ? 'image/png'
      : objectKey.endsWith('.webp')
      ? 'image/webp'
      : objectKey.endsWith('.gif')
      ? 'image/gif'
      : 'image/jpeg';

    const buf = Buffer.from(await s3Resp.arrayBuffer());
    res.setHeader('Content-Type', safeMime);
    res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.status(200).send(buf);
  } catch {
    res.status(500).send('Failed to fetch media file');
  }
});

async function handleExpressMediaUpload(
  req: Request,
  res: Response,
  overrides?: {
    folder?: MediaUploadFolder;
    entityId?: string;
    isPrimary?: boolean;
  }
) {
  try {
    const authHeader = req.headers.authorization || '';
    const idToken = authHeader.startsWith('Bearer ') ? authHeader.slice(7).trim() : '';
    if (!idToken) {
      sendError(
        res,
        'UNAUTHORIZED',
        'ছবি আপলোড করতে অ্যাডমিন অ্যাকাউন্টে লগইন থাকতে হবে।',
        401
      );
      return;
    }

    let decoded: VerifiedFirebaseToken;
    try {
      decoded = await verifyFirebaseIdToken(idToken);
    } catch {
      sendError(
        res,
        'UNAUTHORIZED',
        'আপনার লগইন সেশন শেষ হয়ে গেছে। অনুগ্রহ করে আবার লগইন করুন।',
        401
      );
      return;
    }

    if (!decoded.email || !decoded.emailVerified) {
      sendError(
        res,
        'UNVERIFIED_ADMIN',
        'অ্যাডমিন ইমেইল যাচাইকৃত না হলে ছবি আপলোড করা যাবে না।',
        403
      );
      return;
    }

    const authority = await verifyCatalogUploadAuthority(idToken, decoded.uid, decoded.email);
    if (!authority.allowed) {
      sendError(
        res,
        'PERMISSION_DENIED',
        'ছবি আপলোডের জন্য আপনার পর্যাপ্ত প্রশাসনিক অনুমতি নেই।',
        403
      );
      return;
    }

    const rawFolder = String(
      overrides?.folder || req.query.folder || req.headers['x-upload-folder'] || 'products'
    )
      .trim()
      .toLowerCase();
    if (!isAllowedMediaFolder(rawFolder)) {
      sendError(res, 'INVALID_FOLDER', 'অবৈধ মিডিয়া ফোল্ডার নির্বাচিত হয়েছে।', 400);
      return;
    }

    const rawEntityId = String(
      overrides?.entityId ||
        req.query.entityId ||
        req.headers['x-entity-id'] ||
        `item-${Date.now()}`
    );
    let rawFileName = String(
      req.query.filename || req.headers['x-file-name'] || 'image.jpg'
    );
    let isPrimary =
      overrides?.isPrimary ??
      (req.query.isPrimary === 'true' ||
        req.query.slot === 'main' ||
        req.headers['x-is-primary'] === 'true' ||
        req.headers['x-is-primary'] === '1');

    if (!Buffer.isBuffer(req.body)) {
      sendError(
        res,
        'UNSUPPORTED_MEDIA_TYPE',
        'অসমর্থিত ফাইল ফরম্যাট। শুধু JPG, PNG, WEBP অথবা GIF ছবি আপলোড করা যাবে।',
        415
      );
      return;
    }

    let bytes: Uint8Array;
    let declaredMime =
      typeof req.headers['content-type'] === 'string' ? req.headers['content-type'] : undefined;

    if ((declaredMime || '').toLowerCase().includes('multipart/form-data')) {
      const formBuffer = new ArrayBuffer(req.body.byteLength);
      new Uint8Array(formBuffer).set(req.body);
      const parsedForm = await new Response(formBuffer, {
        headers: { 'content-type': declaredMime! },
      }).formData();
      const candidateFile = parsedForm.get('file') || parsedForm.get('image');
      if (!candidateFile || typeof candidateFile === 'string') {
        sendError(
          res,
          'MISSING_IMAGE_FILE',
          'অনুগ্রহ করে একটি বৈধ ছবি ফাইল নির্বাচন করুন।',
          400
        );
        return;
      }
      rawFileName = candidateFile.name || rawFileName;
      declaredMime = candidateFile.type || undefined;
      if (parsedForm.get('isPrimary') === 'true' || parsedForm.get('slot') === 'main') {
        isPrimary = true;
      }
      bytes = new Uint8Array(await candidateFile.arrayBuffer());
    } else {
      bytes = new Uint8Array(req.body.buffer, req.body.byteOffset, req.body.byteLength);
    }

    const inspection = inspectImageBytes(bytes, declaredMime);
    if (inspection.ok === false) {
      sendError(res, inspection.code, inspection.message, inspection.status);
      return;
    }

    const s3Creds = inspectR2S3Credentials(process.env);
    if (!s3Creds.configured) {
      sendError(
        res,
        'R2_NOT_CONFIGURED',
        `প্রিভিউ সার্ভারে Cloudflare R2 S3 টোকেন সেট করা নেই। লাইভ Cloudflare সাইটে (${DEFAULT_R2_BUCKET_NAME}) PRODUCT_IMAGES বাইন্ডিং সরাসরি কাজ করবে, অথবা প্রিভিউতে আপলোড করতে .env/Secrets-এ R2_ACCOUNT_ID, R2_ACCESS_KEY_ID ও R2_SECRET_ACCESS_KEY যোগ করুন।`,
        503
      );
      return;
    }

    const objectKey = buildR2ObjectKey({
      folder: rawFolder,
      entityId: rawEntityId,
      fileName: rawFileName,
      ext: inspection.ext,
      isPrimary,
    });

    const s3Result = await putObjectToR2S3({
      creds: s3Creds.creds,
      objectKey,
      body: bytes,
      contentType: inspection.contentType,
    });
    if (s3Result.ok === false) {
      sendError(
        res,
        'R2_UPLOAD_FAILED',
        'Cloudflare R2-তে ছবি সংরক্ষণ করা যায়নি। অনুগ্রহ করে R2 বাকেট ও অনুমতি যাচাই করুন।',
        502
      );
      return;
    }

    const host = req.get('host') || `localhost:${PORT}`;
    const proto = req.headers['x-forwarded-proto']
      ? String(req.headers['x-forwarded-proto']).split(',')[0].trim()
      : req.protocol;
    const serverOrigin = `${proto}://${host}`;
    const downloadUrl = buildR2MediaPublicUrl({
      objectKey,
      publicBaseUrl: process.env.R2_PUBLIC_URL,
      workerOrigin: serverOrigin,
    });

    res.status(201).json({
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
    });
  } catch {
    sendError(
      res,
      'MEDIA_UPLOAD_ERROR',
      'ছবি আপলোডের সময় সার্ভারে সমস্যা হয়েছে। অনুগ্রহ করে আবার চেষ্টা করুন।',
      500
    );
  }
}

const rawMediaUploadMiddleware = express.raw({
  type: [
    'image/jpeg',
    'image/jpg',
    'image/png',
    'image/webp',
    'image/gif',
    'application/octet-stream',
    'multipart/form-data',
  ],
  limit: MAX_MEDIA_IMAGE_BYTES + 65536,
});

app.post('/api/media/upload', rawMediaUploadMiddleware, (req, res) =>
  handleExpressMediaUpload(req, res)
);

app.post('/api/admin/products/:productId/image', rawMediaUploadMiddleware, (req, res) =>
  handleExpressMediaUpload(req, res, {
    folder: 'products',
    entityId: req.params.productId,
  })
);

function handleRawMediaSizeLimitError(
  err: unknown,
  _req: Request,
  res: Response,
  next: NextFunction
) {
  if (
    err &&
    typeof err === 'object' &&
    'type' in err &&
    (err as { type?: unknown }).type === 'entity.too.large'
  ) {
    sendError(
      res,
      'IMAGE_TOO_LARGE',
      'ছবির আকার অনেক বড়। সর্বোচ্চ ৫ এমবি আকারের ছবি আপলোড করা যাবে।',
      413
    );
    return;
  }
  next(err);
}

app.use('/api/media/upload', handleRawMediaSizeLimitError);
app.use('/api/admin/products/:productId/image', handleRawMediaSizeLimitError);

async function handleExpressMediaDelete(req: Request, res: Response, rawPathKey?: string) {
  try {
    const authHeader = req.headers.authorization || '';
    const idToken = authHeader.startsWith('Bearer ') ? authHeader.slice(7).trim() : '';
    if (!idToken) {
      sendError(res, 'UNAUTHORIZED', 'ছবি মুছতে অ্যাডমিন অ্যাকাউন্টে লগইন থাকতে হবে।', 401);
      return;
    }

    let decoded: VerifiedFirebaseToken;
    try {
      decoded = await verifyFirebaseIdToken(idToken);
    } catch {
      sendError(
        res,
        'UNAUTHORIZED',
        'আপনার লগইন সেশন শেষ হয়ে গেছে। অনুগ্রহ করে আবার লগইন করুন।',
        401
      );
      return;
    }

    if (!decoded.email || !decoded.emailVerified) {
      sendError(
        res,
        'UNVERIFIED_ADMIN',
        'অ্যাডমিন ইমেইল যাচাইকৃত না হলে ছবি মুছা যাবে না।',
        403
      );
      return;
    }

    const authority = await verifyCatalogUploadAuthority(idToken, decoded.uid, decoded.email);
    if (!authority.allowed) {
      sendError(
        res,
        'PERMISSION_DENIED',
        'ছবি মুছে ফেলার জন্য আপনার পর্যাপ্ত প্রশাসনিক অনুমতি নেই।',
        403
      );
      return;
    }

    const objectKey = rawPathKey
      ? validateR2ReadKey(rawPathKey)
      : extractR2KeyFromInput(
          (req.body || {}) as {
            storagePath?: string;
            imageKey?: string;
            downloadUrl?: string;
            imageUrl?: string;
          },
          process.env.R2_PUBLIC_URL || DEFAULT_R2_PUBLIC_DOMAIN
        );

    if (!objectKey) {
      sendError(res, 'INVALID_OBJECT_KEY', 'বৈধ R2 object key প্রদান করা হয়নি।', 400);
      return;
    }

    const s3Creds = inspectR2S3Credentials(process.env);
    if (!s3Creds.configured) {
      sendError(
        res,
        'R2_NOT_CONFIGURED',
        `Cloudflare R2 বাকেট (${DEFAULT_R2_BUCKET_NAME}) সার্ভারে কনফিগার করা নেই।`,
        503
      );
      return;
    }

    const delRes = await deleteObjectFromR2S3({
      creds: s3Creds.creds,
      objectKey,
    });
    if (delRes.ok === false) {
      sendError(res, 'R2_DELETE_FAILED', 'Cloudflare R2 থেকে ছবিটি মুছে ফেলা যায়নি।', 502);
      return;
    }

    res.json({
      success: true,
      ok: true,
      deletedKey: objectKey,
      storageProvider: 'cloudflare-r2',
    });
  } catch {
    sendError(res, 'MEDIA_DELETE_ERROR', 'ছবি মুছে ফেলার সময় সার্ভারে সমস্যা হয়েছে।', 500);
  }
}

app.post('/api/media/delete', (req, res) => handleExpressMediaDelete(req, res));
app.delete('/api/media/delete', (req, res) => handleExpressMediaDelete(req, res));
app.delete('/api/admin/products/:productId/image', (req, res) =>
  handleExpressMediaDelete(req, res)
);
app.delete('/api/media/file/*', (req, res) => {
  const rawKey = req.path.replace(/^\/api\/media\/file\//, '');
  return handleExpressMediaDelete(req, res, rawKey);
});

const rawRecruitmentUploadMiddleware = express.raw({
  type: [
    'image/jpeg',
    'image/jpg',
    'image/png',
    'image/webp',
    'application/pdf',
    'application/msword',
    'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    'application/octet-stream',
    'multipart/form-data',
  ],
  limit: MAX_RECRUITMENT_DOC_BYTES + 65536,
});

app.post('/api/recruitment/upload', rawRecruitmentUploadMiddleware, async (req, res) => {
  try {
    const rawKind = String(req.query.kind || req.headers['x-upload-kind'] || 'doc')
      .trim()
      .toLowerCase();
    const kind: 'photo' | 'doc' = rawKind === 'photo' ? 'photo' : 'doc';
    const rawAppCode = String(
      req.query.applicationCode || req.headers['x-application-code'] || ''
    ).trim();

    if (!/^[a-zA-Z0-9_-]{4,64}$/.test(rawAppCode)) {
      sendError(
        res,
        'INVALID_APPLICATION_CODE',
        'Valid application code is required for recruitment upload.',
        400
      );
      return;
    }

    if (!Buffer.isBuffer(req.body)) {
      sendError(res, 'UNSUPPORTED_FILE_TYPE', 'Invalid upload payload.', 415);
      return;
    }

    let rawFileName = String(
      req.query.filename || req.headers['x-file-name'] || (kind === 'photo' ? 'photo.jpg' : 'doc.pdf')
    );
    let bytes: Uint8Array;
    let declaredMime =
      typeof req.headers['content-type'] === 'string' ? req.headers['content-type'] : undefined;

    if ((declaredMime || '').toLowerCase().includes('multipart/form-data')) {
      const formBuffer = new ArrayBuffer(req.body.byteLength);
      new Uint8Array(formBuffer).set(req.body);
      const parsedForm = await new Response(formBuffer, {
        headers: { 'content-type': declaredMime! },
      }).formData();
      const candidateFile =
        parsedForm.get('file') || parsedForm.get('document') || parsedForm.get('photo');
      if (!candidateFile || typeof candidateFile === 'string') {
        sendError(res, 'MISSING_FILE', 'Please select a valid recruitment file.', 400);
        return;
      }
      rawFileName = candidateFile.name || rawFileName;
      declaredMime = candidateFile.type || undefined;
      bytes = new Uint8Array(await candidateFile.arrayBuffer());
    } else {
      bytes = new Uint8Array(req.body.buffer, req.body.byteOffset, req.body.byteLength);
    }

    const inspection = inspectRecruitmentFileBytes(bytes, kind, declaredMime);
    if (inspection.ok === false) {
      sendError(res, inspection.code, inspection.message, inspection.status);
      return;
    }

    const s3Creds = inspectR2S3Credentials(process.env);
    if (!s3Creds.configured) {
      sendError(
        res,
        'R2_NOT_CONFIGURED',
        `Cloudflare R2 bucket (${DEFAULT_R2_BUCKET_NAME}) S3 credentials are not configured on preview server.`,
        503
      );
      return;
    }

    const objectKey = buildRecruitmentR2ObjectKey({
      applicationCode: rawAppCode,
      fileName: rawFileName,
      ext: inspection.ext,
    });

    const s3Result = await putObjectToR2S3({
      creds: s3Creds.creds,
      objectKey,
      body: bytes,
      contentType: inspection.contentType,
      cacheControl: 'private, max-age=31536000',
    });
    if (s3Result.ok === false) {
      sendError(res, 'R2_UPLOAD_FAILED', 'Failed to store recruitment file in Cloudflare R2.', 502);
      return;
    }

    res.status(201).json({
      success: true,
      ok: true,
      key: objectKey,
      url: `/api/recruitment/file/${objectKey}`,
      contentType: inspection.contentType,
      sizeBytes: bytes.byteLength,
      storageProvider: 'cloudflare-r2',
    });
  } catch {
    sendError(res, 'RECRUITMENT_UPLOAD_ERROR', 'Unexpected server error during upload.', 500);
  }
});

app.use('/api/recruitment/upload', (err: unknown, _req: Request, res: Response, next: NextFunction) => {
  if (
    err &&
    typeof err === 'object' &&
    'type' in err &&
    (err as { type?: unknown }).type === 'entity.too.large'
  ) {
    sendError(res, 'FILE_TOO_LARGE', 'File exceeds maximum allowed upload limit (5 MB).', 413);
    return;
  }
  next(err);
});

const inferRecruitmentExpressMime = (rawMime: string, key: string): string => {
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

app.head('/api/recruitment/file/*', async (req, res) => {
  try {
    const rawKey = req.path.replace(/^\/api\/recruitment\/file\//, '');
    const objectKey = validateRecruitmentReadKey(rawKey);
    if (!objectKey) {
      res.status(404).end();
      return;
    }
    const s3Creds = inspectR2S3Credentials(process.env);
    if (!s3Creds.configured) {
      res.status(503).end();
      return;
    }
    const s3Resp = await headObjectFromR2S3({ creds: s3Creds.creds, objectKey });
    if (!s3Resp.ok) {
      res.status(s3Resp.status === 404 ? 404 : 502).end();
      return;
    }
    res.setHeader(
      'Content-Type',
      inferRecruitmentExpressMime(s3Resp.headers.get('content-type') || '', objectKey)
    );
    res.setHeader('Cache-Control', 'private, max-age=31536000');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    const contentLength = s3Resp.headers.get('content-length');
    if (contentLength) res.setHeader('Content-Length', contentLength);
    res.status(200).end();
  } catch {
    res.status(500).end();
  }
});

app.get('/api/recruitment/file/*', async (req, res) => {
  try {
    const rawKey = req.path.replace(/^\/api\/recruitment\/file\//, '');
    const objectKey = validateRecruitmentReadKey(rawKey);
    if (!objectKey) {
      res.status(404).send('Not found');
      return;
    }
    const s3Creds = inspectR2S3Credentials(process.env);
    if (!s3Creds.configured) {
      res.status(503).send('Cloudflare R2 credentials not configured.');
      return;
    }
    const s3Resp = await getObjectFromR2S3({ creds: s3Creds.creds, objectKey });
    if (!s3Resp.ok) {
      res.status(s3Resp.status === 404 ? 404 : 502).send('File not found');
      return;
    }
    const buf = Buffer.from(await s3Resp.arrayBuffer());
    res.setHeader(
      'Content-Type',
      inferRecruitmentExpressMime(s3Resp.headers.get('content-type') || '', objectKey)
    );
    res.setHeader('Cache-Control', 'private, max-age=31536000');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.status(200).send(buf);
  } catch {
    res.status(500).send('Failed to fetch recruitment file');
  }
});

// ============================================================================
// Cloudflare R2 Catalog & CMS Store Endpoints (with local dev cache fallback)
// ============================================================================
const LOCAL_R2_STORE_DIR = path.resolve(__dirname, '.r2-store-cache');

function resolveLocalStoreCacheFile(collection: R2StoreCollection): string {
  const objectKey = buildR2StoreObjectKey(collection);
  const fileName = path.basename(objectKey);
  const resolved = path.resolve(LOCAL_R2_STORE_DIR, fileName);
  if (!resolved.startsWith(LOCAL_R2_STORE_DIR + path.sep)) {
    throw new Error('Path traversal rejected for R2 store cache');
  }
  return resolved;
}

async function readR2StoreEnvelopeExpress(
  collection: R2StoreCollection
): Promise<
  | { ok: true; envelope: R2StoreCollectionEnvelope; provider: string }
  | { ok: false; code: string; message: string; status: number }
> {
  const objectKey = buildR2StoreObjectKey(collection);
  const s3Creds = inspectR2S3Credentials(process.env);
  if (s3Creds.configured) {
    const s3Resp = await getObjectFromR2S3({ creds: s3Creds.creds, objectKey });
    if (s3Resp.status === 404) {
      return {
        ok: true,
        envelope: createEmptyR2StoreEnvelope(collection),
        provider: 'cloudflare-r2',
      };
    }
    if (!s3Resp.ok) {
      return {
        ok: false,
        code: 'R2_STORE_READ_FAILED',
        message: `Cloudflare R2 থেকে ${collection} পড়া যায়নি।`,
        status: 502,
      };
    }
    const rawText = await s3Resp.text();
    return {
      ok: true,
      envelope: parseR2StoreEnvelope(collection, rawText),
      provider: 'cloudflare-r2',
    };
  }

  try {
    const filePath = resolveLocalStoreCacheFile(collection);
    if (!fs.existsSync(filePath)) {
      return {
        ok: true,
        envelope: createEmptyR2StoreEnvelope(collection),
        provider: 'local-r2-cache',
      };
    }
    const rawText = fs.readFileSync(filePath, 'utf-8');
    return {
      ok: true,
      envelope: parseR2StoreEnvelope(collection, rawText),
      provider: 'local-r2-cache',
    };
  } catch {
    return {
      ok: false,
      code: 'LOCAL_STORE_READ_FAILED',
      message: `Failed to read ${collection} from local store cache.`,
      status: 500,
    };
  }
}

async function writeR2StoreEnvelopeExpress(
  collection: R2StoreCollection,
  envelope: R2StoreCollectionEnvelope
): Promise<{ ok: true; provider: string } | { ok: false; code: string; message: string; status: number }> {
  const objectKey = buildR2StoreObjectKey(collection);
  const payload = JSON.stringify(envelope);
  const s3Creds = inspectR2S3Credentials(process.env);

  if (s3Creds.configured) {
    const s3Res = await putObjectToR2S3({
      creds: s3Creds.creds,
      objectKey,
      body: Buffer.from(payload, 'utf-8'),
      contentType: 'application/json; charset=utf-8',
      cacheControl: 'no-store',
    });
    if (s3Res.ok === false) {
      return {
        ok: false,
        code: 'R2_STORE_WRITE_FAILED',
        message: `Cloudflare R2-তে ${collection} সংরক্ষণ করা যায়নি।`,
        status: 502,
      };
    }
    return { ok: true, provider: 'cloudflare-r2' };
  }

  try {
    fs.mkdirSync(LOCAL_R2_STORE_DIR, { recursive: true });
    const filePath = resolveLocalStoreCacheFile(collection);
    fs.writeFileSync(filePath, payload, 'utf-8');
    return { ok: true, provider: 'local-r2-cache' };
  } catch {
    return {
      ok: false,
      code: 'LOCAL_STORE_WRITE_FAILED',
      message: `Failed to save ${collection} to local R2 cache.`,
      status: 500,
    };
  }
}

interface LocalExpressAdminRecord {
  uid: string;
  email: string;
  username: string;
  name: string;
  displayName: string;
  phone: string;
  managerId: string;
  managerTitle: string;
  role: StaffRole;
  permissions: string[];
  status: 'active' | 'suspended' | 'disabled';
  passwordHash?: string;
  passwordSalt?: string;
  passwordIterations?: number;
  createdBy: string;
  createdAt: string;
  updatedAt: string;
  lastLoginAt?: string;
}

const EXPRESS_DEV_SESSION_SECRET =
  (process.env.SESSION_SECRET && process.env.SESSION_SECRET.trim().length >= 16
    ? process.env.SESSION_SECRET.trim()
    : crypto.randomBytes(32).toString('hex'));

const LOCAL_AUTH_FILE = path.resolve(LOCAL_R2_STORE_DIR, 'local-admin-auth.json');
const LOCAL_COMPLAINTS_FILE = path.resolve(LOCAL_R2_STORE_DIR, 'local-complaints.json');

function readLocalExpressAdmins(): LocalExpressAdminRecord[] {
  try {
    if (!fs.existsSync(LOCAL_AUTH_FILE)) return [];
    const parsed = JSON.parse(fs.readFileSync(LOCAL_AUTH_FILE, 'utf-8'));
    return Array.isArray(parsed) ? (parsed as LocalExpressAdminRecord[]) : [];
  } catch {
    return [];
  }
}

function writeLocalExpressAdmins(list: LocalExpressAdminRecord[]): void {
  fs.mkdirSync(LOCAL_R2_STORE_DIR, { recursive: true });
  fs.writeFileSync(LOCAL_AUTH_FILE, JSON.stringify(list, null, 2), 'utf-8');
}

function checkLocalExpressAdminCollisions(params: {
  email?: string;
  username?: string;
  managerId?: string;
  excludeUid?: string;
  excludeEmail?: string;
}) {
  const list = readLocalExpressAdmins();
  const cleanEmail = (params.email || '').trim().toLowerCase();
  const cleanUsername = (params.username || '').trim().toLowerCase();
  const cleanMgr = (params.managerId || '').trim().toUpperCase();
  const excludeUid = (params.excludeUid || '').trim();
  const excludeEmail = (params.excludeEmail || '').trim().toLowerCase();
  return {
    emailExists: Boolean(
      cleanEmail &&
        list.some(
          (a) => a.email.toLowerCase() === cleanEmail && a.uid !== excludeUid && a.email.toLowerCase() !== excludeEmail
        )
    ),
    usernameExists: Boolean(
      cleanUsername &&
        list.some(
          (a) =>
            a.username.toLowerCase() === cleanUsername &&
            a.uid !== excludeUid &&
            a.email.toLowerCase() !== excludeEmail
        )
    ),
    managerIdExists: Boolean(
      cleanMgr &&
        list.some(
          (a) =>
            a.managerId.toUpperCase() === cleanMgr &&
            a.uid !== excludeUid &&
            a.email.toLowerCase() !== excludeEmail
        )
    ),
  };
}

async function upsertLocalExpressAdmin(params: {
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
  password?: string;
  creatorEmail: string;
}): Promise<LocalExpressAdminRecord> {
  const list = readLocalExpressAdmins();
  const emailLower = params.email.trim().toLowerCase();
  const existingIdx = list.findIndex(
    (a) => a.uid === params.uid || a.email.toLowerCase() === emailLower
  );
  const existing = existingIdx >= 0 ? list[existingIdx] : undefined;
  const nowIso = new Date().toISOString();
  let passwordHash = existing?.passwordHash;
  let passwordSalt = existing?.passwordSalt;
  let passwordIterations = existing?.passwordIterations;
  if (typeof params.password === 'string' && params.password.length >= 8) {
    const hashed = await hashPasswordPbkdf2(params.password);
    passwordHash = hashed.hash;
    passwordSalt = hashed.salt;
    passwordIterations = hashed.iterations;
  }
  const nextRecord: LocalExpressAdminRecord = {
    uid: existing?.uid || params.uid,
    email: emailLower,
    username: (params.username ?? existing?.username ?? '').trim().toLowerCase(),
    name: params.name || params.displayName || existing?.name || emailLower,
    displayName: params.displayName || params.name || existing?.displayName || emailLower,
    phone: params.phone ?? existing?.phone ?? '',
    managerId: params.managerId ?? existing?.managerId ?? '',
    managerTitle: params.managerTitle ?? existing?.managerTitle ?? '',
    role: params.role,
    permissions: params.permissions,
    status: params.status,
    passwordHash,
    passwordSalt,
    passwordIterations,
    createdBy: existing?.createdBy || params.creatorEmail,
    createdAt: existing?.createdAt || nowIso,
    updatedAt: nowIso,
    lastLoginAt: existing?.lastLoginAt || '',
  };
  if (existingIdx >= 0) {
    list[existingIdx] = nextRecord;
  } else {
    list.push(nextRecord);
  }
  writeLocalExpressAdmins(list);
  return nextRecord;
}

async function updateLocalExpressAdminPassword(uidOrEmail: string, newPassword: string): Promise<boolean> {
  const list = readLocalExpressAdmins();
  const key = uidOrEmail.trim();
  const idx = list.findIndex((a) => a.uid === key || a.email.toLowerCase() === key.toLowerCase());
  if (idx < 0) return false;
  const hashed = await hashPasswordPbkdf2(newPassword);
  list[idx] = {
    ...list[idx],
    passwordHash: hashed.hash,
    passwordSalt: hashed.salt,
    passwordIterations: hashed.iterations,
    updatedAt: new Date().toISOString(),
  };
  writeLocalExpressAdmins(list);
  return true;
}

function deleteLocalExpressAdmin(uidOrEmail: string): boolean {
  const list = readLocalExpressAdmins();
  const key = uidOrEmail.trim();
  const keyLower = key.toLowerCase();
  const filtered = list.filter((a) => {
    if (a.email.toLowerCase() === PRIMARY_SUPER_ADMIN_EMAIL || a.username === 'mahmud') return true;
    return a.uid !== key && a.email.toLowerCase() !== keyLower;
  });
  if (filtered.length === list.length) return false;
  writeLocalExpressAdmins(filtered);
  return true;
}

function readLocalExpressComplaints(): Array<Record<string, unknown>> {
  try {
    if (!fs.existsSync(LOCAL_COMPLAINTS_FILE)) return [];
    const parsed = JSON.parse(fs.readFileSync(LOCAL_COMPLAINTS_FILE, 'utf-8'));
    return Array.isArray(parsed) ? (parsed as Array<Record<string, unknown>>) : [];
  } catch {
    return [];
  }
}

function writeLocalExpressComplaints(list: Array<Record<string, unknown>>): void {
  fs.mkdirSync(LOCAL_R2_STORE_DIR, { recursive: true });
  fs.writeFileSync(LOCAL_COMPLAINTS_FILE, JSON.stringify(list, null, 2), 'utf-8');
}

async function authenticateR2StoreAdminExpress(
  req: Request,
  res: Response
): Promise<ExpressR2StoreStaffVerification | null> {
  // 1. Check local HttpOnly session cookie (dev parity with D1 hrf_session)
  const cookies = parseCookieHeader(req.headers.cookie);
  const rawCookieToken = cookies[SESSION_COOKIE_NAME];
  if (rawCookieToken) {
    const parsed = await verifySignedSessionToken(rawCookieToken, EXPRESS_DEV_SESSION_SECRET);
    if (parsed) {
      const localRecord = readLocalExpressAdmins().find(
        (a) => a.uid === parsed.uid || a.email.toLowerCase() === parsed.email.toLowerCase()
      );
      if (localRecord && localRecord.status === 'active') {
        const isSuper = isSuperAdminRole(localRecord.role);
        return {
          allowed: true,
          uid: localRecord.uid,
          email: localRecord.email,
          role: localRecord.role,
          status: localRecord.status,
          isSuperAdmin: isSuper,
          isPrimarySuperAdmin: isSuper && localRecord.email.toLowerCase() === PRIMARY_SUPER_ADMIN_EMAIL,
          canManageManagers: isSuper || localRecord.permissions.includes('manager_manage'),
          permissions: localRecord.permissions,
          hasExplicitPermissions: localRecord.permissions.length > 0,
          adminDocExists: true,
          source: 'admins',
        };
      }
    }
  }

  const authHeader = req.headers.authorization || '';
  const idToken = authHeader.startsWith('Bearer ') ? authHeader.slice(7).trim() : '';
  if (!idToken) {
    sendError(res, 'UNAUTHORIZED', 'অ্যাডমিন অ্যাকাউন্টে লগইন ছাড়া এই পরিবর্তন করা যাবে না।', 401);
    return null;
  }

  let decoded: VerifiedFirebaseToken;
  try {
    decoded = await verifyFirebaseIdToken(idToken);
  } catch {
    sendError(res, 'UNAUTHORIZED', 'আপনার লগইন সেশন শেষ হয়ে গেছে। অনুগ্রহ করে পুনরায় লগইন করুন।', 401);
    return null;
  }

  if (!decoded.email || !decoded.emailVerified) {
    sendError(
      res,
      'UNVERIFIED_ADMIN',
      'ইমেইল ভেরিফায়েড না হলে এই পরিবর্তন সংরক্ষণ করা যাবে না।',
      403
    );
    return null;
  }

  const staff = await resolveUnifiedStaffAuthorityExpress({
    idToken,
    callerUid: decoded.uid,
    callerEmail: decoded.email,
    claimsRole: decoded.claimsRole,
    hrfStaffClaim: decoded.hrfStaffClaim,
    staffStatusClaim: decoded.staffStatusClaim,
  });

  if (staff.quotaExceeded) {
    sendError(
      res,
      'FIRESTORE_QUOTA_UNAVAILABLE',
      'Firebase কোটা সীমার কারণে সাময়িকভাবে স্টাফ যাচাই সম্পন্ন হয়নি। অনুগ্রহ করে একটু পরে চেষ্টা করুন।',
      503
    );
    return null;
  }

  if (!staff.allowed) {
    sendError(
      res,
      'PERMISSION_DENIED',
      'আপনার সক্রিয় অ্যাডমিন বা স্টাফ অনুমতি পাওয়া যায়নি।',
      403
    );
    return null;
  }

  return staff;
}

app.post('/api/auth/login', async (req, res) => {
  try {
    const body = (req.body || {}) as {
      identifier?: string;
      email?: string;
      username?: string;
      password?: string;
    };
    const identifier = String(body.identifier || body.email || body.username || '').trim().toLowerCase();
    const password = String(body.password || '');
    if (!identifier || !password) {
      sendError(res, 'VALIDATION_ERROR', 'Email or username and password are required.', 400);
      return;
    }

    const list = readLocalExpressAdmins();
    const target = list.find(
      (a) => a.email.toLowerCase() === identifier || (a.username && a.username.toLowerCase() === identifier)
    );
    if (!target) {
      sendError(res, 'INVALID_CREDENTIALS', 'Invalid email/username or password.', 401);
      return;
    }
    if (target.status !== 'active') {
      sendError(res, 'ACCOUNT_DISABLED', 'This administrator account is currently disabled.', 403);
      return;
    }
    if (!target.passwordHash || !target.passwordSalt) {
      sendError(
        res,
        'PASSWORD_ENROLLMENT_REQUIRED',
        'Password sign-in has not been enrolled for this migrated account yet.',
        409
      );
      return;
    }
    const valid = await verifyPasswordPbkdf2(
      password,
      target.passwordHash,
      target.passwordSalt,
      target.passwordIterations || 100_000
    );
    if (!valid) {
      sendError(res, 'INVALID_CREDENTIALS', 'Invalid email/username or password.', 401);
      return;
    }

    const sid = `sess_${crypto.randomBytes(12).toString('hex')}`;
    const expSec = Math.floor(Date.now() / 1000) + SESSION_TTL_SECONDS;
    const expiresAt = new Date(expSec * 1000).toISOString();
    const token = await createSignedSessionToken(
      { sid, uid: target.uid, email: target.email, role: target.role, exp: expSec },
      EXPRESS_DEV_SESSION_SECRET
    );
    await sha256HexStringMockSafe(token);
    res.setHeader('Set-Cookie', buildSessionCookieHeader(token, req.protocol === 'https'));
    res.json({
      ok: true,
      user: {
        uid: target.uid,
        email: target.email,
        username: target.username,
        displayName: target.displayName,
        role: target.role,
        permissions: target.permissions,
      },
      expiresAt,
    });
  } catch {
    sendError(res, 'INTERNAL_SERVER_ERROR', 'Login failed.', 500);
  }
});

async function sha256HexStringMockSafe(_v: string): Promise<void> {
  // Placeholder noop matching Worker session shape without persistent SQL table
}

app.post('/api/auth/logout', (req, res) => {
  res.setHeader('Set-Cookie', buildLogoutCookieHeader(req.protocol === 'https'));
  res.json({ ok: true });
});

app.get('/api/auth/me', async (req, res) => {
  const staff = await authenticateR2StoreAdminExpress(req, res);
  if (!staff) return;
  const local = readLocalExpressAdmins().find(
    (a) => a.uid === staff.uid || a.email.toLowerCase() === staff.email.toLowerCase()
  );
  res.json({
    ok: true,
    user: {
      uid: staff.uid,
      email: staff.email,
      username: local?.username || '',
      displayName: local?.displayName || staff.email,
      role: staff.role,
      permissions: staff.permissions,
      isSuperAdmin: staff.isSuperAdmin,
      isPrimarySuperAdmin: staff.isPrimarySuperAdmin,
    },
  });
});

app.post('/api/auth/set-password', async (req, res) => {
  const staff = await authenticateR2StoreAdminExpress(req, res);
  if (!staff) return;
  const body = (req.body || {}) as { targetUidOrEmail?: string; newPassword?: string };
  const target = (body.targetUidOrEmail || staff.email).trim();
  if (target.toLowerCase() !== staff.email.toLowerCase() && !staff.isSuperAdmin) {
    sendError(res, 'PERMISSION_DENIED', 'Cannot change another account password.', 403);
    return;
  }
  const newPassword = String(body.newPassword || '');
  if (newPassword.length < 8 || newPassword.length > 128) {
    sendError(res, 'VALIDATION_ERROR', 'Password must be between 8 and 128 characters.', 400);
    return;
  }
  const updated = await updateLocalExpressAdminPassword(target, newPassword);
  if (!updated) {
    await upsertLocalExpressAdmin({
      uid: staff.uid,
      email: staff.email,
      displayName: staff.email,
      role: (staff.role || 'admin') as StaffRole,
      permissions: staff.permissions,
      status: 'active',
      password: newPassword,
      creatorEmail: staff.email,
    });
  }
  res.json({ ok: true });
});

app.get('/api/admins', async (req, res) => {
  const staff = await authenticateR2StoreAdminExpress(req, res);
  if (!staff) return;
  if (!staff.isSuperAdmin && !staff.permissions.includes('admin_manage') && !staff.permissions.includes('manager_manage')) {
    sendError(res, 'PERMISSION_DENIED', 'Insufficient administrative permission.', 403);
    return;
  }
  const list = readLocalExpressAdmins().map(({ passwordHash: _ph, passwordSalt: _ps, passwordIterations: _pi, ...rest }) => ({
    ...rest,
    id: rest.email,
    active: rest.status === 'active',
    isActive: rest.status === 'active',
    passwordConfigured: Boolean(_ph),
  }));
  res.json({ ok: true, items: list });
});

app.patch('/api/admins/:id', async (req, res) => {
  const staff = await authenticateR2StoreAdminExpress(req, res);
  if (!staff) return;
  const targetId = decodeURIComponent(req.params.id);
  const body = (req.body || {}) as Record<string, unknown>;
  const targetEmailLower = String(body.email || (targetId.includes('@') ? targetId : '')).trim().toLowerCase();
  if (
    PROTECTED_SUPER_ADMIN_EMAILS.has(targetId.toLowerCase()) ||
    PROTECTED_SUPER_ADMIN_EMAILS.has(targetEmailLower) ||
    targetId === staff.uid
  ) {
    sendError(res, 'PERMISSION_DENIED', 'Protected Super Admin or self cannot be modified.', 403);
    return;
  }
  const list = readLocalExpressAdmins();
  const existing = list.find(
    (a) => a.uid === targetId || a.email.toLowerCase() === targetId.toLowerCase() || (targetEmailLower && a.email.toLowerCase() === targetEmailLower)
  );
  const nextRole = String(body.role || existing?.role || 'admin') as StaffRole;
  if (!staff.isSuperAdmin && !(staff.permissions.includes('manager_manage') && nextRole === 'manager')) {
    sendError(res, 'PERMISSION_DENIED', 'Only a Super Admin can modify non-manager accounts.', 403);
    return;
  }
  const resolvedEmail = targetEmailLower || existing?.email || '';
  if (!resolvedEmail) {
    sendError(res, 'NOT_FOUND', 'Admin record not found.', 404);
    return;
  }
  await upsertLocalExpressAdmin({
    uid: String(body.uid || existing?.uid || (!targetId.includes('@') ? targetId : `adm_${Date.now()}`)),
    email: resolvedEmail,
    username: typeof body.username === 'string' ? body.username : existing?.username,
    name: typeof body.name === 'string' ? body.name : existing?.name,
    displayName: String(body.displayName ?? body.name ?? existing?.displayName ?? resolvedEmail),
    phone: typeof body.phone === 'string' ? body.phone : existing?.phone,
    managerId: typeof body.managerId === 'string' ? body.managerId : existing?.managerId,
    managerTitle: typeof body.managerTitle === 'string' ? body.managerTitle : existing?.managerTitle,
    role: nextRole,
    permissions: Array.isArray(body.permissions)
      ? (body.permissions as string[])
      : existing?.permissions || [],
    status:
      body.status === 'suspended' || body.status === 'disabled'
        ? body.status
        : body.status === 'active'
        ? 'active'
        : existing?.status || 'active',
    password: typeof body.newPassword === 'string' ? body.newPassword : undefined,
    creatorEmail: staff.email,
  });
  res.json({ ok: true, id: targetId });
});

app.delete('/api/admins/:id', async (req, res) => {
  const staff = await authenticateR2StoreAdminExpress(req, res);
  if (!staff) return;
  if (!staff.isSuperAdmin) {
    sendError(res, 'PERMISSION_DENIED', 'Only a Super Admin can delete administrators.', 403);
    return;
  }
  const targetId = decodeURIComponent(req.params.id);
  const deleted = deleteLocalExpressAdmin(targetId);
  res.json({ ok: true, deleted, id: targetId });
});

app.get('/api/complaints', async (req, res) => {
  const staff = await authenticateR2StoreAdminExpress(req, res);
  if (!staff) return;
  if (!staff.isSuperAdmin && !staff.permissions.includes('complaints_manage')) {
    sendError(res, 'PERMISSION_DENIED', 'Complaints permission required.', 403);
    return;
  }
  res.json({ ok: true, items: readLocalExpressComplaints() });
});

app.post('/api/complaints', (req, res) => {
  const body = (req.body || {}) as Record<string, unknown>;
  const customerName = String(body.customerName || body.name || '').trim();
  const phone = String(body.phone || '').trim();
  const message = String(body.message || '').trim();
  if (!customerName || !phone || !message) {
    sendError(res, 'VALIDATION_ERROR', 'Name, phone, and message are required.', 400);
    return;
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
  const nowIso = new Date().toISOString();
  const list = readLocalExpressComplaints();
  const record = {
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
    status: 'New',
    priority: 'Normal',
    adminNote: '',
    createdAt: nowIso,
    updatedAt: nowIso,
  };
  const idx = list.findIndex((c) => c.id === id);
  if (idx >= 0) list[idx] = record;
  else list.unshift(record);
  writeLocalExpressComplaints(list);
  res.status(201).json({ ok: true, id, referenceCode });
});

app.patch('/api/complaints/:id', async (req, res) => {
  const staff = await authenticateR2StoreAdminExpress(req, res);
  if (!staff) return;
  if (!staff.isSuperAdmin && !staff.permissions.includes('complaints_manage')) {
    sendError(res, 'PERMISSION_DENIED', 'Complaints permission required.', 403);
    return;
  }
  const id = req.params.id;
  if (!isValidD1RecordId(id)) {
    sendError(res, 'INVALID_RECORD_ID', 'Invalid complaint ID.', 400);
    return;
  }
  const body = (req.body || {}) as {
    status?: string;
    priority?: string;
    adminNote?: string;
    complaint?: Record<string, unknown>;
  };
  const list = readLocalExpressComplaints();
  const idx = list.findIndex((c) => c.id === id);
  const nowIso = new Date().toISOString();
  if (idx < 0) {
    if (!body.complaint) {
      sendError(res, 'NOT_FOUND', 'Complaint not found.', 404);
      return;
    }
    list.unshift({
      ...body.complaint,
      id,
      status: body.status || body.complaint.status || 'New',
      priority: body.priority || body.complaint.priority || 'Normal',
      adminNote: body.adminNote ?? body.complaint.adminNote ?? '',
      updatedAt: nowIso,
    });
  } else {
    list[idx] = {
      ...list[idx],
      status: body.status || list[idx].status,
      priority: body.priority || list[idx].priority,
      adminNote: body.adminNote !== undefined ? body.adminNote : list[idx].adminNote,
      updatedAt: nowIso,
    };
  }
  writeLocalExpressComplaints(list);
  res.json({ ok: true, id });
});

app.delete('/api/complaints/:id', async (req, res) => {
  const staff = await authenticateR2StoreAdminExpress(req, res);
  if (!staff) return;
  if (!staff.isSuperAdmin) {
    sendError(res, 'PERMISSION_DENIED', 'Only a Super Admin can delete complaints.', 403);
    return;
  }
  const id = req.params.id;
  const list = readLocalExpressComplaints().filter((c) => c.id !== id);
  writeLocalExpressComplaints(list);
  res.json({ ok: true, deletedId: id });
});

app.get('/api/store/snapshot', async (_req, res) => {
  try {
    const results = await Promise.all(
      R2_STORE_COLLECTIONS.map(async (col) => ({
        col,
        res: await readR2StoreEnvelopeExpress(col),
      }))
    );
    const failed = results.find((entry) => entry.res.ok === false);
    if (failed && failed.res.ok === false) {
      sendError(res, failed.res.code, failed.res.message, failed.res.status);
      return;
    }

    const collections = {} as Record<R2StoreCollection, R2StoreCollectionEnvelope>;
    let latestUpdatedAt = '';
    let provider = 'cloudflare-r2';
    for (const entry of results) {
      if (entry.res.ok) {
        collections[entry.col] = entry.res.envelope;
        provider = entry.res.provider;
        if (entry.res.envelope.updatedAt && entry.res.envelope.updatedAt > latestUpdatedAt) {
          latestUpdatedAt = entry.res.envelope.updatedAt;
        }
      }
    }
    res.json({
      ok: true,
      storageProvider: provider,
      updatedAt: latestUpdatedAt,
      collections,
    });
  } catch {
    sendError(res, 'R2_SNAPSHOT_ERROR', 'Failed to read R2 store snapshot.', 500);
  }
});

app.get('/api/store/:collection', async (req, res) => {
  const rawCollection = req.params.collection;
  if (!isAllowedR2StoreCollection(rawCollection)) {
    sendError(res, 'INVALID_COLLECTION', 'Unsupported R2 store collection.', 404);
    return;
  }
  const readRes = await readR2StoreEnvelopeExpress(rawCollection);
  if (readRes.ok === false) {
    sendError(res, readRes.code, readRes.message, readRes.status);
    return;
  }
  res.json({
    ok: true,
    storageProvider: readRes.provider,
    collection: rawCollection,
    version: readRes.envelope.version,
    updatedAt: readRes.envelope.updatedAt,
    items: readRes.envelope.items,
    tombstones: readRes.envelope.tombstones,
  });
});

app.post('/api/admin/store/sync', async (req, res) => {
  const staff = await authenticateR2StoreAdminExpress(req, res);
  if (!staff) return;

  const collectionsPayload = (req.body as { collections?: Record<string, Array<Record<string, unknown>>> })
    ?.collections;
  if (!collectionsPayload || typeof collectionsPayload !== 'object') {
    sendError(res, 'MISSING_COLLECTIONS', 'Missing collections payload.', 400);
    return;
  }

  const syncedCounts: Partial<Record<R2StoreCollection, number>> = {};
  const updatedEnvelopes: Partial<Record<R2StoreCollection, R2StoreCollectionEnvelope>> = {};
  let provider = 'cloudflare-r2';

  for (const [colName, rawItems] of Object.entries(collectionsPayload)) {
    if (!isAllowedR2StoreCollection(colName) || !Array.isArray(rawItems) || rawItems.length === 0) {
      continue;
    }
    const permCheck = canMutateR2StoreRecord({
      staff,
      collection: colName,
      action: 'create',
      itemId: String(rawItems[0]?.id || 'sync-item'),
      incomingPatch: rawItems[0],
    });
    if (!permCheck.ok) {
      continue;
    }
    const readRes = await readR2StoreEnvelopeExpress(colName);
    if (readRes.ok === false) {
      sendError(res, readRes.code, readRes.message, readRes.status);
      return;
    }
    provider = readRes.provider;

    const entries: Array<{ id: string; data: Record<string, unknown> }> = [];
    for (const item of rawItems.slice(0, 1000)) {
      if (item && typeof item === 'object' && validateR2StoreId(item.id)) {
        entries.push({ id: item.id, data: item });
      }
    }

    try {
      const merged = applyMergeMissingToR2Envelope(readRes.envelope, entries, {
        actorEmail: staff.email,
      });
      if (merged.addedCount > 0 || !readRes.envelope.updatedAt) {
        const writeRes = await writeR2StoreEnvelopeExpress(colName, merged.envelope);
        if (writeRes.ok === false) {
          sendError(res, writeRes.code, writeRes.message, writeRes.status);
          return;
        }
        provider = writeRes.provider;
      }
      syncedCounts[colName] = merged.addedCount;
      updatedEnvelopes[colName] = merged.envelope;
    } catch {
      // Skip invalid sync record
    }
  }

  res.json({
    ok: true,
    storageProvider: provider,
    syncedCounts,
    collections: updatedEnvelopes,
  });
});

app.post('/api/admin/store/:collection/upsert', async (req, res) => {
  const rawCollection = req.params.collection;
  if (!isAllowedR2StoreCollection(rawCollection)) {
    sendError(res, 'INVALID_COLLECTION', 'Unsupported R2 store collection.', 400);
    return;
  }
  const staff = await authenticateR2StoreAdminExpress(req, res);
  if (!staff) return;

  const body = (req.body || {}) as {
    item?: Record<string, unknown>;
    items?: Array<Record<string, unknown>>;
    id?: string;
  };
  const rawList: Array<Record<string, unknown>> = Array.isArray(body.items)
    ? body.items
    : body.item && typeof body.item === 'object'
    ? [body.item]
    : [];
  if (rawList.length === 0) {
    sendError(res, 'MISSING_ITEMS', 'সংরক্ষণের জন্য কমপক্ষে একটি বৈধ আইটেম পাঠাতে হবে।', 400);
    return;
  }
  if (rawList.length > 500) {
    sendError(res, 'TOO_MANY_ITEMS', 'একসাথে সর্বোচ্চ ৫০০টি আইটেম সংরক্ষণ করা যাবে।', 400);
    return;
  }

  const readRes = await readR2StoreEnvelopeExpress(rawCollection);
  if (readRes.ok === false) {
    sendError(res, readRes.code, readRes.message, readRes.status);
    return;
  }

  const entries: Array<{ id: string; data: Record<string, unknown> }> = [];
  for (let i = 0; i < rawList.length; i++) {
    const rawItem = rawList[i];
    if (!rawItem || typeof rawItem !== 'object' || Array.isArray(rawItem)) {
      sendError(res, 'INVALID_ITEM', 'Invalid item object.', 400);
      return;
    }
    const candidateId =
      typeof rawItem.id === 'string' && rawItem.id.trim()
        ? rawItem.id.trim()
        : i === 0 && typeof body.id === 'string'
        ? body.id.trim()
        : '';
    if (!validateR2StoreId(candidateId)) {
      sendError(res, 'INVALID_RECORD_ID', `অবৈধ রেকর্ড আইডি: "${String(candidateId)}"`, 400);
      return;
    }

    const existingItem = readRes.envelope.items[candidateId];
    const permCheck = canMutateR2StoreRecord({
      staff,
      collection: rawCollection,
      action: existingItem ? 'update' : 'create',
      itemId: candidateId,
      incomingPatch: rawItem,
      existingItem,
    });
    if (!permCheck.ok) {
      sendError(res, 'PERMISSION_DENIED', permCheck.reason || 'এই পরিবর্তন করার অনুমতি নেই।', 403);
      return;
    }
    entries.push({ id: candidateId, data: rawItem });
  }

  try {
    const nextEnvelope = applyUpsertToR2Envelope(readRes.envelope, entries, {
      actorEmail: staff.email,
    });
    const writeRes = await writeR2StoreEnvelopeExpress(rawCollection, nextEnvelope);
    if (writeRes.ok === false) {
      sendError(res, writeRes.code, writeRes.message, writeRes.status);
      return;
    }
    res.json({
      ok: true,
      storageProvider: writeRes.provider,
      collection: rawCollection,
      version: nextEnvelope.version,
      updatedAt: nextEnvelope.updatedAt,
      savedIds: entries.map((e) => e.id),
      envelope: nextEnvelope,
    });
  } catch (err) {
    sendError(
      res,
      'INVALID_ITEM_PAYLOAD',
      err instanceof Error ? err.message : 'আইটেম সংরক্ষণে ডেটা যাচাই ব্যর্থ হয়েছে।',
      400
    );
  }
});

app.patch('/api/admin/store/:collection/:id', async (req, res) => {
  const { collection: rawCollection, id: rawId } = req.params;
  if (!isAllowedR2StoreCollection(rawCollection)) {
    sendError(res, 'INVALID_COLLECTION', 'Unsupported R2 store collection.', 400);
    return;
  }
  if (!validateR2StoreId(rawId)) {
    sendError(res, 'INVALID_RECORD_ID', 'Invalid record ID.', 400);
    return;
  }
  const staff = await authenticateR2StoreAdminExpress(req, res);
  if (!staff) return;

  const patch = req.body as Record<string, unknown>;
  if (!patch || typeof patch !== 'object' || Array.isArray(patch)) {
    sendError(res, 'INVALID_ITEM_PAYLOAD', 'Patch body must be an object.', 400);
    return;
  }

  const readRes = await readR2StoreEnvelopeExpress(rawCollection);
  if (readRes.ok === false) {
    sendError(res, readRes.code, readRes.message, readRes.status);
    return;
  }

  const existingItem = readRes.envelope.items[rawId];
  const permCheck = canMutateR2StoreRecord({
    staff,
    collection: rawCollection,
    action: existingItem ? 'update' : 'create',
    itemId: rawId,
    incomingPatch: patch,
    existingItem,
  });
  if (!permCheck.ok) {
    sendError(res, 'PERMISSION_DENIED', permCheck.reason || 'এই পরিবর্তন করার অনুমতি নেই।', 403);
    return;
  }

  try {
    const nextEnvelope = existingItem
      ? applyPatchToR2Envelope(readRes.envelope, rawId, patch, { actorEmail: staff.email })
      : applyUpsertToR2Envelope(readRes.envelope, [{ id: rawId, data: { ...patch, id: rawId } }], {
          actorEmail: staff.email,
        });
    const writeRes = await writeR2StoreEnvelopeExpress(rawCollection, nextEnvelope);
    if (writeRes.ok === false) {
      sendError(res, writeRes.code, writeRes.message, writeRes.status);
      return;
    }
    res.json({
      ok: true,
      storageProvider: writeRes.provider,
      collection: rawCollection,
      id: rawId,
      version: nextEnvelope.version,
      updatedAt: nextEnvelope.updatedAt,
      envelope: nextEnvelope,
    });
  } catch (err) {
    sendError(
      res,
      'INVALID_ITEM_PAYLOAD',
      err instanceof Error ? err.message : 'আইটেম আপডেটে ডেটা যাচাই ব্যর্থ হয়েছে।',
      400
    );
  }
});

app.delete('/api/admin/store/:collection/:id', async (req, res) => {
  const { collection: rawCollection, id: rawId } = req.params;
  if (!isAllowedR2StoreCollection(rawCollection)) {
    sendError(res, 'INVALID_COLLECTION', 'Unsupported R2 store collection.', 400);
    return;
  }
  if (!validateR2StoreId(rawId)) {
    sendError(res, 'INVALID_RECORD_ID', 'Invalid record ID.', 400);
    return;
  }
  const staff = await authenticateR2StoreAdminExpress(req, res);
  if (!staff) return;

  const permCheck = canMutateR2StoreRecord({
    staff,
    collection: rawCollection,
    action: 'delete',
    itemId: rawId,
  });
  if (!permCheck.ok) {
    sendError(res, 'PERMISSION_DENIED', permCheck.reason || 'এই রেকর্ড মুছে ফেলার অনুমতি নেই।', 403);
    return;
  }

  const readRes = await readR2StoreEnvelopeExpress(rawCollection);
  if (readRes.ok === false) {
    sendError(res, readRes.code, readRes.message, readRes.status);
    return;
  }

  const nextEnvelope = applyDeleteToR2Envelope(readRes.envelope, rawId);
  const writeRes = await writeR2StoreEnvelopeExpress(rawCollection, nextEnvelope);
  if (writeRes.ok === false) {
    sendError(res, writeRes.code, writeRes.message, writeRes.status);
    return;
  }

  res.json({
    ok: true,
    storageProvider: writeRes.provider,
    collection: rawCollection,
    deletedId: rawId,
    version: nextEnvelope.version,
    updatedAt: nextEnvelope.updatedAt,
    envelope: nextEnvelope,
  });
});

app.post('/api/chat/ai', handleAiChatEndpoint);
app.post('/api/ai-assistant', handleAiChatEndpoint);

// JSON 404 guard so unmatched /api/* routes NEVER fall through to Vite/SPA HTML
app.all('/api/*', (req, res) => {
  sendError(res, 'API_ROUTE_NOT_FOUND', `API endpoint ${req.path} not found.`, 404);
});

async function startServer() {
  if (process.env.NODE_ENV !== 'production') {
    const vitePromise = (async () => {
      const { createServer: createViteServer } = await import('vite');
      return createViteServer({
        server: { middlewareMode: true },
        appType: 'spa',
      });
    })();

    vitePromise.catch((err) => {
      console.error('Vite dev server initialization failed:', err);
    });

    app.use(async (req, res, next) => {
      try {
        const vite = await vitePromise;
        vite.middlewares(req, res, next);
      } catch (err) {
        next(err);
      }
    });
  } else {
    const distPath = path.resolve(__dirname, 'dist');
    app.use(express.static(distPath));
    app.get('*', (_req, res) => {
      res.sendFile(path.join(distPath, 'index.html'));
    });
  }

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`Home Recipe Foods server running on http://0.0.0.0:${PORT}`);
  });
}

startServer();
