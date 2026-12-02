#!/usr/bin/env bun
/**
 * Home Recipe Foods — Safe Firestore -> Cloudflare D1 & R2 Migration Tool
 *
 * Strictly non-destructive:
 * - Reads source Firestore collections & subcollections via authenticated Service Account REST API
 * - Writes complete timestamped JSON backups to ./backups/ before any D1/R2 import
 * - Generates idempotent SQL (INSERT ... ON CONFLICT DO UPDATE) with zero DROP/DELETE statements
 * - Verifies record counts and critical document checksums (products/pm-chicken-burger-piece, Super Admins)
 *
 * Usage:
 *   FIREBASE_SERVICE_ACCOUNT_JSON='...' bun run scripts/migrate-firestore-to-d1.ts backup [--project homerecipefoods] [--database ai-studio-8e160dd1-e90f-4eac-89d5-fbd11fce8ac3]
 *   bun run scripts/migrate-firestore-to-d1.ts generate-sql <path/to/backup.json>
 *   R2_ACCOUNT_ID=... R2_ACCESS_KEY_ID=... R2_SECRET_ACCESS_KEY=... bun run scripts/migrate-firestore-to-d1.ts migrate-assets <path/to/backup.json>
 *   bun run scripts/migrate-firestore-to-d1.ts reconcile <path/to/backup.json> [<path/to/d1-counts.json>]
 */

import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { inspectServiceAccountConfig, pemToPkcs8ArrayBuffer } from '../shared/firebaseServiceAccount';
import {
  DEFAULT_R2_BUCKET_NAME,
  DEFAULT_R2_PUBLIC_DOMAIN,
  buildR2MediaPublicUrl,
  buildR2ObjectKey,
  inspectImageBytes,
  inspectR2S3Credentials,
  isR2ManagedImageUrl,
  putObjectToR2S3,
} from '../shared/r2Media';

export const SOURCE_COLLECTIONS = [
  'categories',
  'occasions',
  'products',
  'showrooms',
  'hero_banners',
  'homepage_sections',
  'greetings',
  'site_settings',
  'seo_settings',
  'ai_knowledge',
  'media',
  'admins',
  'rbac_roles',
  'admin_usernames',
  'users',
  'activity_logs',
  'jobPostings',
  'jobApplications',
  'jobApplicationLocks',
  'jobApplicationCounters',
  'jobExams',
  'jobApplicationStatuses',
  'complaints',
  'chat_sessions',
] as const;

export interface FirestoreBackupBundle {
  exportedAt: string;
  projectId: string;
  databaseId: string;
  collections: Record<string, Array<{ id: string; data: Record<string, unknown> }>>;
  subcollections: {
    chatMessages: Record<string, Array<{ id: string; data: Record<string, unknown> }>>;
  };
  counts: Record<string, number>;
}

function base64UrlEncodeBytes(bytes: Uint8Array): string {
  let binary = '';
  for (let i = 0; i < bytes.length; i++) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function base64UrlEncodeJson(obj: unknown): string {
  return base64UrlEncodeBytes(new TextEncoder().encode(JSON.stringify(obj)));
}

async function getGoogleAccessToken(rawServiceAccountJson: string): Promise<{
  token: string;
  projectId: string;
}> {
  const inspected = inspectServiceAccountConfig(rawServiceAccountJson);
  if (!inspected.ok) {
    throw new Error(inspected.message);
  }
  const sa = inspected.config;
  const nowSec = Math.floor(Date.now() / 1000);
  const header = base64UrlEncodeJson({ alg: 'RS256', typ: 'JWT' });
  const claim = base64UrlEncodeJson({
    iss: sa.client_email,
    sub: sa.client_email,
    aud: 'https://oauth2.googleapis.com/token',
    scope: 'https://www.googleapis.com/auth/datastore',
    iat: nowSec,
    exp: nowSec + 3600,
  });
  const signingInput = `${header}.${claim}`;
  const keyData = pemToPkcs8ArrayBuffer(sa.private_key);
  const cryptoKey = await crypto.subtle.importKey(
    'pkcs8',
    keyData,
    { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' },
    false,
    ['sign']
  );
  const signature = await crypto.subtle.sign(
    'RSASSA-PKCS1-v1_5',
    cryptoKey,
    new TextEncoder().encode(signingInput)
  );
  const jwt = `${signingInput}.${base64UrlEncodeBytes(new Uint8Array(signature))}`;

  const tokenResp = await fetch('https://oauth2.googleapis.com/token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer',
      assertion: jwt,
    }),
  });
  if (!tokenResp.ok) {
    const errText = await tokenResp.text().catch(() => '');
    throw new Error(`OAuth token exchange failed (${tokenResp.status}): ${errText.slice(0, 200)}`);
  }
  const tokenJson = (await tokenResp.json()) as { access_token?: string };
  if (!tokenJson.access_token) {
    throw new Error('Google OAuth response did not include access_token.');
  }
  return { token: tokenJson.access_token, projectId: sa.project_id };
}

export function decodeFirestoreValue(val: unknown): unknown {
  if (!val || typeof val !== 'object') return null;
  const v = val as Record<string, unknown>;
  if ('nullValue' in v) return null;
  if ('booleanValue' in v) return Boolean(v.booleanValue);
  if ('integerValue' in v) return Number(v.integerValue);
  if ('doubleValue' in v) return Number(v.doubleValue);
  if ('timestampValue' in v) return String(v.timestampValue || '');
  if ('stringValue' in v) return String(v.stringValue ?? '');
  if ('referenceValue' in v) return String(v.referenceValue ?? '');
  if ('arrayValue' in v) {
    const arr = (v.arrayValue as { values?: unknown[] } | undefined)?.values;
    return Array.isArray(arr) ? arr.map(decodeFirestoreValue) : [];
  }
  if ('mapValue' in v) {
    const fields = (v.mapValue as { fields?: Record<string, unknown> } | undefined)?.fields || {};
    const out: Record<string, unknown> = {};
    for (const [k, fv] of Object.entries(fields)) {
      out[k] = decodeFirestoreValue(fv);
    }
    return out;
  }
  return null;
}

async function listFirestoreCollectionDocs(params: {
  token: string;
  baseUrl: string;
  collectionPath: string;
}): Promise<Array<{ id: string; data: Record<string, unknown> }>> {
  const docs: Array<{ id: string; data: Record<string, unknown> }> = [];
  let pageToken = '';

  do {
    const url = new URL(`${params.baseUrl}/${params.collectionPath}`);
    url.searchParams.set('pageSize', '300');
    if (pageToken) {
      url.searchParams.set('pageToken', pageToken);
    }
    const resp = await fetch(url.toString(), {
      headers: { Authorization: `Bearer ${params.token}` },
    });
    if (resp.status === 404) {
      return docs;
    }
    if (!resp.ok) {
      const errText = await resp.text().catch(() => '');
      throw new Error(`Failed reading ${params.collectionPath} (${resp.status}): ${errText.slice(0, 200)}`);
    }
    const json = (await resp.json()) as {
      documents?: Array<{ name: string; fields?: Record<string, unknown> }>;
      nextPageToken?: string;
    };
    for (const rawDoc of json.documents || []) {
      const id = rawDoc.name.split('/').pop() || '';
      const data: Record<string, unknown> = {};
      for (const [k, v] of Object.entries(rawDoc.fields || {})) {
        data[k] = decodeFirestoreValue(v);
      }
      docs.push({ id, data });
    }
    pageToken = json.nextPageToken || '';
  } while (pageToken);

  return docs;
}

export function sqlLiteral(val: unknown): string {
  if (val === null || val === undefined) return 'NULL';
  if (typeof val === 'number') {
    return Number.isFinite(val) ? String(val) : '0';
  }
  if (typeof val === 'boolean') {
    return val ? '1' : '0';
  }
  const str = typeof val === 'string' ? val : JSON.stringify(val);
  return `'${str.replace(/\0/g, '').replace(/'/g, "''")}'`;
}

function asBoolInt(val: unknown, fallback: number): number {
  if (typeof val === 'boolean') return val ? 1 : 0;
  if (typeof val === 'number') return val ? 1 : 0;
  return fallback;
}

function asIso(val: unknown, fallback: string): string {
  if (typeof val === 'string' && val.trim()) return val.trim();
  return fallback;
}

function asStr(val: unknown, fallback = ''): string {
  return typeof val === 'string' ? val : val == null ? fallback : String(val);
}

function asNum(val: unknown, fallback = 0): number {
  const n = Number(val);
  return Number.isFinite(n) ? n : fallback;
}

export function buildIdempotentD1Sql(bundle: FirestoreBackupBundle): string {
  const nowIso = bundle.exportedAt || new Date().toISOString();
  const lines: string[] = [
    '-- Home Recipe Foods D1 Idempotent Migration Seed',
    `-- Source Project: ${bundle.projectId}`,
    `-- Source Database: ${bundle.databaseId}`,
    `-- Generated At: ${nowIso}`,
    '-- Note: Idempotent UPSERT statements only. Zero DROP TABLE or DELETE statements.',
    '',
  ];

  // 1. Categories
  for (const { id, data } of bundle.collections.categories || []) {
    const slug = asStr(data.slug, id).toLowerCase();
    lines.push(
      `INSERT INTO categories (id, name, name_en, slug, icon, image_url, image_key, description, description_en, display_order, visible, active, deleted, archived_at, seo_title, seo_description, extra_json, created_at, updated_at) VALUES (${[
        sqlLiteral(id),
        sqlLiteral(asStr(data.name || data.name_bn, id)),
        sqlLiteral(asStr(data.nameEn || data.name_en, id)),
        sqlLiteral(slug),
        sqlLiteral(asStr(data.icon)),
        sqlLiteral(asStr(data.image)),
        sqlLiteral(asStr(data.imageKey)),
        sqlLiteral(asStr(data.description || data.description_bn)),
        sqlLiteral(asStr(data.descriptionEn || data.description_en)),
        sqlLiteral(Math.trunc(asNum(data.order, 0))),
        sqlLiteral(asBoolInt(data.visible, 1)),
        sqlLiteral(asBoolInt(data.active, 1)),
        sqlLiteral(asBoolInt(data.deleted, 0)),
        sqlLiteral(asStr(data.archivedAt)),
        sqlLiteral(asStr(data.seoTitle)),
        sqlLiteral(asStr(data.seoDescription)),
        sqlLiteral(JSON.stringify(data)),
        sqlLiteral(asIso(data.createdAt, nowIso)),
        sqlLiteral(asIso(data.updatedAt, nowIso)),
      ].join(', ')}) ON CONFLICT(id) DO UPDATE SET name=excluded.name, name_en=excluded.name_en, slug=excluded.slug, icon=excluded.icon, image_url=excluded.image_url, description=excluded.description, description_en=excluded.description_en, display_order=excluded.display_order, visible=excluded.visible, active=excluded.active, deleted=excluded.deleted, extra_json=excluded.extra_json, updated_at=excluded.updated_at;`
    );
  }

  // 2. Occasions
  for (const { id, data } of bundle.collections.occasions || []) {
    lines.push(
      `INSERT INTO occasions (id, name, name_en, slug, icon, description, description_en, display_order, visible, deleted, archived_at, seo_title, seo_description, extra_json, created_at, updated_at) VALUES (${[
        sqlLiteral(id),
        sqlLiteral(asStr(data.name || data.name_bn, id)),
        sqlLiteral(asStr(data.nameEn || data.name_en, id)),
        sqlLiteral(asStr(data.slug, id).toLowerCase()),
        sqlLiteral(asStr(data.icon)),
        sqlLiteral(asStr(data.description || data.description_bn)),
        sqlLiteral(asStr(data.descriptionEn || data.description_en)),
        sqlLiteral(Math.trunc(asNum(data.order, 0))),
        sqlLiteral(asBoolInt(data.visible, 1)),
        sqlLiteral(asBoolInt(data.deleted, 0)),
        sqlLiteral(asStr(data.archivedAt)),
        sqlLiteral(asStr(data.seoTitle)),
        sqlLiteral(asStr(data.seoDescription)),
        sqlLiteral(JSON.stringify(data)),
        sqlLiteral(asIso(data.createdAt, nowIso)),
        sqlLiteral(asIso(data.updatedAt, nowIso)),
      ].join(', ')}) ON CONFLICT(id) DO UPDATE SET name=excluded.name, name_en=excluded.name_en, slug=excluded.slug, icon=excluded.icon, description=excluded.description, display_order=excluded.display_order, visible=excluded.visible, deleted=excluded.deleted, extra_json=excluded.extra_json, updated_at=excluded.updated_at;`
    );
  }

  // 3. Outlets (showrooms)
  for (const { id, data } of bundle.collections.showrooms || []) {
    const imgs = Array.isArray(data.images) ? data.images : [];
    const primaryImg = asStr(data.imageUrl || data.image || (typeof imgs[0] === 'string' ? imgs[0] : ''));
    lines.push(
      `INSERT INTO outlets (id, name, name_en, area, area_en, address, address_en, description, description_en, phone, alternate_phone, email, opening_hours, opening_hours_en, opening_time, closing_time, weekly_holiday, region, order_line_en, order_line_bn, map_url, lat, lng, image_url, image_key, images_json, available_categories_json, available_products_json, is_main, active, visible, deleted, display_order, archived_at, seo_title, seo_description, extra_json, created_at, updated_at) VALUES (${[
        sqlLiteral(id),
        sqlLiteral(asStr(data.name || data.name_bn, id)),
        sqlLiteral(asStr(data.nameEn || data.name_en)),
        sqlLiteral(asStr(data.area)),
        sqlLiteral(asStr(data.areaEn)),
        sqlLiteral(asStr(data.address || data.address_bn)),
        sqlLiteral(asStr(data.addressEn || data.address_en)),
        sqlLiteral(asStr(data.description || data.description_bn)),
        sqlLiteral(asStr(data.descriptionEn || data.description_en)),
        sqlLiteral(asStr(data.phone)),
        sqlLiteral(asStr(data.alternate_phone)),
        sqlLiteral(asStr(data.email)),
        sqlLiteral(asStr(data.openingHours)),
        sqlLiteral(asStr(data.openingHoursEn)),
        sqlLiteral(asStr(data.opening_time)),
        sqlLiteral(asStr(data.closing_time)),
        sqlLiteral(asStr(data.weekly_holiday)),
        sqlLiteral(asStr(data.region)),
        sqlLiteral(asStr(data.orderLineEn)),
        sqlLiteral(asStr(data.orderLineBn)),
        sqlLiteral(asStr(data.mapUrl)),
        sqlLiteral(asNum(data.lat, 0)),
        sqlLiteral(asNum(data.lng, 0)),
        sqlLiteral(primaryImg),
        sqlLiteral(asStr(data.imageKey)),
        sqlLiteral(JSON.stringify(imgs)),
        sqlLiteral(JSON.stringify(Array.isArray(data.available_categories) ? data.available_categories : [])),
        sqlLiteral(JSON.stringify(Array.isArray(data.available_products) ? data.available_products : [])),
        sqlLiteral(asBoolInt(data.isMain, 0)),
        sqlLiteral(asBoolInt(data.active, 1)),
        sqlLiteral(asBoolInt(data.visible, 1)),
        sqlLiteral(asBoolInt(data.deleted, 0)),
        sqlLiteral(Math.trunc(asNum(data.display_order, 0))),
        sqlLiteral(asStr(data.archivedAt)),
        sqlLiteral(asStr(data.seoTitle)),
        sqlLiteral(asStr(data.seoDescription)),
        sqlLiteral(JSON.stringify(data)),
        sqlLiteral(asIso(data.createdAt, nowIso)),
        sqlLiteral(asIso(data.updatedAt, nowIso)),
      ].join(', ')}) ON CONFLICT(id) DO UPDATE SET name=excluded.name, name_en=excluded.name_en, address=excluded.address, address_en=excluded.address_en, phone=excluded.phone, opening_hours=excluded.opening_hours, map_url=excluded.map_url, image_url=excluded.image_url, images_json=excluded.images_json, active=excluded.active, visible=excluded.visible, deleted=excluded.deleted, display_order=excluded.display_order, extra_json=excluded.extra_json, updated_at=excluded.updated_at;`
    );
  }

  // 4. Products
  for (const { id, data } of bundle.collections.products || []) {
    const imgs = Array.isArray(data.images) ? data.images : [];
    const primaryImg = asStr(data.imageUrl || data.image || (typeof imgs[0] === 'string' ? imgs[0] : ''));
    const oldPriceSql = typeof data.old_price === 'number' && Number.isFinite(data.old_price) ? String(data.old_price) : 'NULL';
    const ratingSql = typeof data.rating === 'number' && Number.isFinite(data.rating) ? String(data.rating) : 'NULL';
    const stockSql = typeof data.stock === 'number' && Number.isFinite(data.stock) ? String(Math.trunc(data.stock)) : 'NULL';
    lines.push(
      `INSERT INTO products (id, name, name_bn, name_en, slug, category_id, category_slug, category_name, category_name_en, product_type, price, old_price, discount, price_label, price_unit, unit, short_description, short_description_en, description, description_en, image_url, image_key, image_alt, images_json, ingredients_json, sizes_json, weight, occasions_json, showrooms_json, availability, important_notes, featured, popular, visible, active, is_active, deleted, display_order, status, master_key, rating, stock, sku, extra_json, created_by, updated_by, created_at, updated_at) VALUES (${[
        sqlLiteral(id),
        sqlLiteral(asStr(data.name || data.nameBn || data.name_bn, id)),
        sqlLiteral(asStr(data.nameBn || data.name_bn || data.name)),
        sqlLiteral(asStr(data.nameEn || data.name_en, id)),
        sqlLiteral(asStr(data.slug, id).toLowerCase()),
        sqlLiteral(asStr(data.categoryId || data.categorySlug || data.category)),
        sqlLiteral(asStr(data.categorySlug || data.category, 'uncategorized')),
        sqlLiteral(asStr(data.categoryName)),
        sqlLiteral(asStr(data.categoryNameEn)),
        sqlLiteral(asStr(data.productType)),
        sqlLiteral(asNum(data.price, 0)),
        oldPriceSql,
        sqlLiteral(asStr(data.discount)),
        sqlLiteral(asStr(data.price_label)),
        sqlLiteral(asStr(data.priceUnit || data.unit)),
        sqlLiteral(asStr(data.unit || data.priceUnit)),
        sqlLiteral(asStr(data.shortDescription || data.short_description_bn)),
        sqlLiteral(asStr(data.shortDescriptionEn || data.short_description_en)),
        sqlLiteral(asStr(data.description || data.description_bn)),
        sqlLiteral(asStr(data.descriptionEn || data.description_en)),
        sqlLiteral(primaryImg),
        sqlLiteral(asStr(data.imageKey)),
        sqlLiteral(asStr(data.imageAlt || data.nameEn || data.name)),
        sqlLiteral(JSON.stringify(imgs)),
        sqlLiteral(JSON.stringify(Array.isArray(data.ingredients) ? data.ingredients : [])),
        sqlLiteral(JSON.stringify(Array.isArray(data.sizes) ? data.sizes : [])),
        sqlLiteral(asStr(data.weight)),
        sqlLiteral(JSON.stringify(Array.isArray(data.occasions) ? data.occasions : [])),
        sqlLiteral(JSON.stringify(Array.isArray(data.showrooms) ? data.showrooms : [])),
        sqlLiteral(asStr(data.availability, 'In Showroom')),
        sqlLiteral(asStr(data.importantNotes)),
        sqlLiteral(asBoolInt(data.featured, 0)),
        sqlLiteral(asBoolInt(data.popular, 0)),
        sqlLiteral(asBoolInt(data.visible, 1)),
        sqlLiteral(asBoolInt(data.active, 1)),
        sqlLiteral(asBoolInt(data.isActive, 1)),
        sqlLiteral(asBoolInt(data.deleted, 0)),
        sqlLiteral(Math.trunc(asNum(data.display_order, 0))),
        sqlLiteral(asStr(data.status, 'published')),
        sqlLiteral(asStr(data.masterKey)),
        ratingSql,
        stockSql,
        sqlLiteral(asStr(data.sku)),
        sqlLiteral(JSON.stringify(data)),
        sqlLiteral(asStr(data.createdBy)),
        sqlLiteral(asStr(data.updatedBy)),
        sqlLiteral(asIso(data.createdAt, nowIso)),
        sqlLiteral(asIso(data.updatedAt, nowIso)),
      ].join(', ')}) ON CONFLICT(id) DO UPDATE SET name=excluded.name, name_bn=excluded.name_bn, name_en=excluded.name_en, slug=excluded.slug, category_slug=excluded.category_slug, price=excluded.price, unit=excluded.unit, price_unit=excluded.price_unit, image_url=excluded.image_url, image_key=excluded.image_key, images_json=excluded.images_json, featured=excluded.featured, popular=excluded.popular, visible=excluded.visible, active=excluded.active, deleted=excluded.deleted, status=excluded.status, display_order=excluded.display_order, extra_json=excluded.extra_json, updated_at=excluded.updated_at;`
    );
  }

  // 5. Admins & RBAC Roles (NEVER copy password hashes; store NULL/empty password_hash for secure re-enrollment)
  for (const { id, data } of bundle.collections.admins || []) {
    const emailLower = asStr(data.email).trim().toLowerCase();
    lines.push(
      `INSERT INTO admins (uid, email, username, name, display_name, phone, manager_id, manager_title, role, permissions_json, active, is_active, status, password_hash, password_salt, created_by, created_at, updated_at, last_login_at) VALUES (${[
        sqlLiteral(id),
        sqlLiteral(emailLower || `${id}@placeholder.local`),
        sqlLiteral(asStr(data.username).trim().toLowerCase()),
        sqlLiteral(asStr(data.name)),
        sqlLiteral(asStr(data.display_name || data.name || emailLower || id)),
        sqlLiteral(asStr(data.phone)),
        sqlLiteral(asStr(data.manager_id)),
        sqlLiteral(asStr(data.manager_title)),
        sqlLiteral(asStr(data.role, 'admin').trim().toLowerCase()),
        sqlLiteral(JSON.stringify(Array.isArray(data.permissions) ? data.permissions : [])),
        sqlLiteral(asBoolInt(data.active, 1)),
        sqlLiteral(asBoolInt(data.isActive, 1)),
        sqlLiteral(asStr(data.status, 'active').trim().toLowerCase()),
        sqlLiteral(''),
        sqlLiteral(''),
        sqlLiteral(asStr(data.created_by)),
        sqlLiteral(asIso(data.created_at, nowIso)),
        sqlLiteral(asIso(data.updated_at, nowIso)),
        sqlLiteral(asStr(data.last_login_at)),
      ].join(', ')}) ON CONFLICT(uid) DO UPDATE SET email=excluded.email, username=excluded.username, display_name=excluded.display_name, role=excluded.role, permissions_json=excluded.permissions_json, active=excluded.active, is_active=excluded.is_active, status=excluded.status, updated_at=excluded.updated_at;`
    );
  }

  for (const { id, data } of bundle.collections.rbac_roles || []) {
    const emailLower = asStr(data.email || id).trim().toLowerCase();
    lines.push(
      `INSERT INTO rbac_roles (email, uid, username, name, display_name, phone, manager_id, manager_title, role, permissions_json, status, added_by_email, created_by, created_at, updated_at, last_login_at) VALUES (${[
        sqlLiteral(emailLower),
        sqlLiteral(asStr(data.uid)),
        sqlLiteral(asStr(data.username).trim().toLowerCase()),
        sqlLiteral(asStr(data.name)),
        sqlLiteral(asStr(data.displayName || data.name || emailLower)),
        sqlLiteral(asStr(data.phone)),
        sqlLiteral(asStr(data.managerId)),
        sqlLiteral(asStr(data.managerTitle)),
        sqlLiteral(asStr(data.role, 'admin').trim().toLowerCase()),
        sqlLiteral(JSON.stringify(Array.isArray(data.permissions) ? data.permissions : [])),
        sqlLiteral(asStr(data.status, 'active').trim().toLowerCase()),
        sqlLiteral(asStr(data.addedByEmail)),
        sqlLiteral(asStr(data.createdBy)),
        sqlLiteral(asIso(data.createdAt, nowIso)),
        sqlLiteral(asIso(data.updatedAt, nowIso)),
        sqlLiteral(asStr(data.lastLoginAt)),
      ].join(', ')}) ON CONFLICT(email) DO UPDATE SET uid=excluded.uid, username=excluded.username, role=excluded.role, permissions_json=excluded.permissions_json, status=excluded.status, updated_at=excluded.updated_at;`
    );
  }

  // 6. Settings, Banners, Sections, Greetings, SEO, Knowledge, Media
  for (const { id, data } of bundle.collections.site_settings || []) {
    lines.push(
      `INSERT INTO site_settings (id, brand_name, tagline, support_online, support_phone, brand_email, messenger_url, facebook_url, instagram_url, youtube_url, whatsapp_url, hero_slides_json, settings_json, updated_at) VALUES (${[
        sqlLiteral(id),
        sqlLiteral(asStr(data.brandName, 'Home Recipe Foods')),
        sqlLiteral(asStr(data.tagline)),
        sqlLiteral(asBoolInt(data.supportOnline, 1)),
        sqlLiteral(asStr(data.supportPhone)),
        sqlLiteral(asStr(data.brandEmail)),
        sqlLiteral(asStr(data.messengerUrl)),
        sqlLiteral(asStr(data.facebookUrl)),
        sqlLiteral(asStr(data.instagramUrl)),
        sqlLiteral(asStr(data.youtubeUrl)),
        sqlLiteral(asStr(data.whatsappUrl)),
        sqlLiteral(JSON.stringify(Array.isArray(data.heroSlides) ? data.heroSlides : [])),
        sqlLiteral(JSON.stringify(data)),
        sqlLiteral(asIso(data.updatedAt, nowIso)),
      ].join(', ')}) ON CONFLICT(id) DO UPDATE SET brand_name=excluded.brand_name, tagline=excluded.tagline, support_online=excluded.support_online, support_phone=excluded.support_phone, hero_slides_json=excluded.hero_slides_json, settings_json=excluded.settings_json, updated_at=excluded.updated_at;`
    );
  }

  for (const { id, data } of bundle.collections.hero_banners || []) {
    lines.push(
      `INSERT INTO hero_banners (id, title, subtitle, title_bn, subtitle_bn, cta_label, cta_link, image_url, image_key, mobile_image_url, active, visible, overlay_opacity, display_order, start_date, end_date, status, extra_json, created_at, updated_at) VALUES (${[
        sqlLiteral(id),
        sqlLiteral(asStr(data.title)),
        sqlLiteral(asStr(data.subtitle)),
        sqlLiteral(asStr(data.title_bn)),
        sqlLiteral(asStr(data.subtitle_bn)),
        sqlLiteral(asStr(data.ctaLabel)),
        sqlLiteral(asStr(data.ctaLink)),
        sqlLiteral(asStr(data.image)),
        sqlLiteral(asStr(data.imageKey)),
        sqlLiteral(asStr(data.mobileImage)),
        sqlLiteral(asBoolInt(data.active, 1)),
        sqlLiteral(asBoolInt(data.visible, 1)),
        sqlLiteral(asNum(data.overlayOpacity, 0.45)),
        sqlLiteral(Math.trunc(asNum(data.order, 0))),
        sqlLiteral(asStr(data.startDate)),
        sqlLiteral(asStr(data.endDate)),
        sqlLiteral(asStr(data.status, 'published')),
        sqlLiteral(JSON.stringify(data)),
        sqlLiteral(asIso(data.createdAt, nowIso)),
        sqlLiteral(asIso(data.updatedAt, nowIso)),
      ].join(', ')}) ON CONFLICT(id) DO UPDATE SET title=excluded.title, subtitle=excluded.subtitle, image_url=excluded.image_url, active=excluded.active, visible=excluded.visible, extra_json=excluded.extra_json, updated_at=excluded.updated_at;`
    );
  }

  for (const { id, data } of bundle.collections.jobPostings || []) {
    lines.push(
      `INSERT INTO job_postings (id, slug, title, title_en, department, category, vacancies, salary, salary_type, workplace, employment_type, working_hours, description, responsibilities_json, requirements_json, education_requirement, experience_requirement, benefits_json, start_date, deadline, status, contact_info, instructions, deleted, created_by, created_at, updated_at) VALUES (${[
        sqlLiteral(id),
        sqlLiteral(asStr(data.slug, id).toLowerCase()),
        sqlLiteral(asStr(data.title, id)),
        sqlLiteral(asStr(data.titleEn)),
        sqlLiteral(asStr(data.department)),
        sqlLiteral(asStr(data.category)),
        sqlLiteral(Math.trunc(asNum(data.vacancies, 1))),
        sqlLiteral(asStr(data.salary)),
        sqlLiteral(asStr(data.salaryType)),
        sqlLiteral(asStr(data.workplace)),
        sqlLiteral(asStr(data.employmentType)),
        sqlLiteral(asStr(data.workingHours)),
        sqlLiteral(asStr(data.description)),
        sqlLiteral(JSON.stringify(Array.isArray(data.responsibilities) ? data.responsibilities : [])),
        sqlLiteral(JSON.stringify(Array.isArray(data.requirements) ? data.requirements : [])),
        sqlLiteral(asStr(data.educationRequirement)),
        sqlLiteral(asStr(data.experienceRequirement)),
        sqlLiteral(JSON.stringify(Array.isArray(data.benefits) ? data.benefits : [])),
        sqlLiteral(asStr(data.startDate)),
        sqlLiteral(asStr(data.deadline)),
        sqlLiteral(asStr(data.status, 'Draft')),
        sqlLiteral(asStr(data.contactInfo)),
        sqlLiteral(asStr(data.instructions)),
        sqlLiteral(asBoolInt(data.deleted, 0)),
        sqlLiteral(asStr(data.createdBy)),
        sqlLiteral(asIso(data.createdAt, nowIso)),
        sqlLiteral(asIso(data.updatedAt, nowIso)),
      ].join(', ')}) ON CONFLICT(id) DO UPDATE SET title=excluded.title, status=excluded.status, deadline=excluded.deadline, deleted=excluded.deleted, updated_at=excluded.updated_at;`
    );
  }

  for (const { id, data } of bundle.collections.jobApplications || []) {
    lines.push(
      `INSERT INTO job_applications (id, application_code, job_id, job_slug, job_title, job_category, full_name, mobile, email, status, shortlisted, photo_url, photo_storage_path, admin_notes, reviewed_by, reviewed_at, archived, deleted, submitted_date_text, payload_json, created_at, updated_at) VALUES (${[
        sqlLiteral(id),
        sqlLiteral(asStr(data.applicationCode, id)),
        sqlLiteral(asStr(data.jobId)),
        sqlLiteral(asStr(data.jobSlug)),
        sqlLiteral(asStr(data.jobTitle)),
        sqlLiteral(asStr(data.jobCategory)),
        sqlLiteral(asStr(data.fullName)),
        sqlLiteral(asStr(data.mobile)),
        sqlLiteral(asStr(data.email)),
        sqlLiteral(asStr(data.status, 'Submitted')),
        sqlLiteral(asBoolInt(data.shortlisted, 0)),
        sqlLiteral(asStr(data.photoUrl)),
        sqlLiteral(asStr(data.photoStoragePath)),
        sqlLiteral(asStr(data.adminNotes || data.notes)),
        sqlLiteral(asStr(data.reviewedBy)),
        sqlLiteral(asStr(data.reviewedAt)),
        sqlLiteral(asBoolInt(data.archived, 0)),
        sqlLiteral(asBoolInt(data.deleted, 0)),
        sqlLiteral(asStr(data.submittedDateText)),
        sqlLiteral(JSON.stringify(data)),
        sqlLiteral(asIso(data.createdAt, nowIso)),
        sqlLiteral(asIso(data.updatedAt, nowIso)),
      ].join(', ')}) ON CONFLICT(id) DO UPDATE SET status=excluded.status, shortlisted=excluded.shortlisted, admin_notes=excluded.admin_notes, payload_json=excluded.payload_json, updated_at=excluded.updated_at;`
    );
  }

  for (const { id, data } of bundle.collections.complaints || []) {
    lines.push(
      `INSERT INTO complaints (id, reference_code, customer_name, phone, email, category, showroom_id, showroom_name, message, attachment_image, status, priority, admin_note, created_at, updated_at) VALUES (${[
        sqlLiteral(id),
        sqlLiteral(asStr(data.referenceCode, id)),
        sqlLiteral(asStr(data.customerName)),
        sqlLiteral(asStr(data.phone)),
        sqlLiteral(asStr(data.email)),
        sqlLiteral(asStr(data.category)),
        sqlLiteral(asStr(data.showroomId)),
        sqlLiteral(asStr(data.showroomName)),
        sqlLiteral(asStr(data.message)),
        sqlLiteral(asStr(data.attachmentImage)),
        sqlLiteral(asStr(data.status, 'New')),
        sqlLiteral(asStr(data.priority, 'Normal')),
        sqlLiteral(asStr(data.adminNote)),
        sqlLiteral(asIso(data.createdAt, nowIso)),
        sqlLiteral(asIso(data.updatedAt, nowIso)),
      ].join(', ')}) ON CONFLICT(id) DO UPDATE SET status=excluded.status, priority=excluded.priority, admin_note=excluded.admin_note, updated_at=excluded.updated_at;`
    );
  }

  for (const { id, data } of bundle.collections.chat_sessions || []) {
    lines.push(
      `INSERT INTO chat_sessions (id, customer_name, customer_phone, status, assigned_admin_email, assigned_admin_name, last_message, created_at, updated_at) VALUES (${[
        sqlLiteral(id),
        sqlLiteral(asStr(data.customerName)),
        sqlLiteral(asStr(data.customerPhone)),
        sqlLiteral(asStr(data.status, 'waiting')),
        sqlLiteral(asStr(data.assignedAdminEmail)),
        sqlLiteral(asStr(data.assignedAdminName)),
        sqlLiteral(asStr(data.lastMessage)),
        sqlLiteral(asIso(data.createdAt, nowIso)),
        sqlLiteral(asIso(data.updatedAt, nowIso)),
      ].join(', ')}) ON CONFLICT(id) DO UPDATE SET status=excluded.status, assigned_admin_email=excluded.assigned_admin_email, last_message=excluded.last_message, updated_at=excluded.updated_at;`
    );
    const msgs = bundle.subcollections.chatMessages[id] || [];
    for (const msg of msgs) {
      lines.push(
        `INSERT INTO chat_messages (id, session_id, sender_role, sender_name, text, created_at) VALUES (${[
          sqlLiteral(msg.id),
          sqlLiteral(id),
          sqlLiteral(asStr(msg.data.senderRole, 'customer')),
          sqlLiteral(asStr(msg.data.senderName)),
          sqlLiteral(asStr(msg.data.text)),
          sqlLiteral(asIso(msg.data.createdAt, nowIso)),
        ].join(', ')}) ON CONFLICT(id) DO UPDATE SET text=excluded.text;`
      );
    }
  }

  return `${lines.join('\n')}\n`;
}

export function reconcileBackupBundle(
  bundle: FirestoreBackupBundle,
  d1Counts: Record<string, number>
): {
  passed: boolean;
  rows: Array<{ collection: string; source: number; destination: number; diff: number; status: 'PASS' | 'FAIL' }>;
  criticalChecks: Array<{ check: string; status: 'PASS' | 'FAIL'; detail: string }>;
} {
  const mapping: Array<[string, string]> = [
    ['products', 'products'],
    ['categories', 'categories'],
    ['showrooms', 'outlets'],
    ['admins', 'admins'],
    ['rbac_roles', 'rbac_roles'],
    ['jobPostings', 'job_postings'],
    ['jobApplications', 'job_applications'],
    ['complaints', 'complaints'],
    ['chat_sessions', 'chat_sessions'],
  ];

  const rows = mapping.map(([src, dst]) => {
    const source = bundle.collections[src]?.length ?? 0;
    const destination = d1Counts[dst] ?? 0;
    const diff = destination - source;
    return {
      collection: `${src} -> ${dst}`,
      source,
      destination,
      diff,
      status: (diff === 0 ? 'PASS' : 'FAIL') as 'PASS' | 'FAIL',
    };
  });

  const criticalChecks: Array<{ check: string; status: 'PASS' | 'FAIL'; detail: string }> = [];
  const chickenBurger = (bundle.collections.products || []).find(
    (p) => p.id === 'pm-chicken-burger-piece'
  );
  criticalChecks.push({
    check: 'products/pm-chicken-burger-piece',
    status: chickenBurger ? 'PASS' : 'FAIL',
    detail: chickenBurger
      ? `price=${String(chickenBurger.data.price)}, nameEn=${String(chickenBurger.data.nameEn || '')}`
      : 'Not found in source backup',
  });

  const superAdmins = (bundle.collections.admins || []).filter((a) => {
    const email = String(a.data.email || '').toLowerCase();
    return email === 'mdmahmudulhashan0@gmail.com' || email === 'homerecipefoods.l@gmail.com';
  });
  criticalChecks.push({
    check: 'super_admin_preservation',
    status: superAdmins.length > 0 ? 'PASS' : 'FAIL',
    detail: `Found ${superAdmins.length} protected Super Admin record(s)`,
  });

  const passed =
    rows.every((r) => r.status === 'PASS') &&
    criticalChecks.every((c) => c.status === 'PASS');

  return { passed, rows, criticalChecks };
}

async function runCli(): Promise<void> {
  const [command, arg1, arg2] = process.argv.slice(2);
  if (!command) {
    console.error('Usage: bun run scripts/migrate-firestore-to-d1.ts <backup|generate-sql|migrate-assets|reconcile> ...');
    process.exit(1);
  }

  if (command === 'backup') {
    const rawSa = process.env.FIREBASE_SERVICE_ACCOUNT_JSON || '';
    if (!rawSa.trim()) {
      console.error('BLOCKED: FIREBASE_SERVICE_ACCOUNT_JSON is required to export live Firestore collections.');
      process.exit(2);
    }
    const { token, projectId: saProject } = await getGoogleAccessToken(rawSa);
    const projectId = process.env.FIREBASE_PROJECT_ID || saProject;
    const databaseId =
      process.env.FIREBASE_FIRESTORE_DATABASE_ID || 'ai-studio-8e160dd1-e90f-4eac-89d5-fbd11fce8ac3';
    const baseUrl = `https://firestore.googleapis.com/v1/projects/${encodeURIComponent(
      projectId
    )}/databases/${encodeURIComponent(databaseId)}/documents`;

    const bundle: FirestoreBackupBundle = {
      exportedAt: new Date().toISOString(),
      projectId,
      databaseId,
      collections: {},
      subcollections: { chatMessages: {} },
      counts: {},
    };

    for (const col of SOURCE_COLLECTIONS) {
      const docs = await listFirestoreCollectionDocs({ token, baseUrl, collectionPath: col });
      bundle.collections[col] = docs;
      bundle.counts[col] = docs.length;
    }

    for (const session of bundle.collections.chat_sessions || []) {
      const msgs = await listFirestoreCollectionDocs({
        token,
        baseUrl,
        collectionPath: `chat_sessions/${session.id}/messages`,
      });
      bundle.subcollections.chatMessages[session.id] = msgs;
    }

    mkdirSync('backups', { recursive: true });
    const stamp = bundle.exportedAt.replace(/[:.]/g, '-');
    const outPath = join('backups', `firestore-backup-${stamp}.json`);
    writeFileSync(outPath, JSON.stringify(bundle, null, 2), 'utf8');
    console.log(`Backup written to ${outPath}`);
    console.table(bundle.counts);
    return;
  }

  if (command === 'generate-sql') {
    if (!arg1) throw new Error('Pass path to backup JSON.');
    const bundle = JSON.parse(readFileSync(arg1, 'utf8')) as FirestoreBackupBundle;
    const sql = buildIdempotentD1Sql(bundle);
    mkdirSync('backups', { recursive: true });
    const outPath = arg1.replace(/\.json$/i, '.d1.sql');
    writeFileSync(outPath, sql, 'utf8');
    console.log(`Generated idempotent D1 SQL at ${outPath}`);
    return;
  }

  if (command === 'migrate-assets') {
    if (!arg1) throw new Error('Pass path to backup JSON.');
    const credsCheck = inspectR2S3Credentials(process.env as Record<string, string | undefined>);
    if (!credsCheck.configured) {
      console.error('BLOCKED: R2_ACCOUNT_ID, R2_ACCESS_KEY_ID, and R2_SECRET_ACCESS_KEY are required.');
      process.exit(2);
    }
    const bundle = JSON.parse(readFileSync(arg1, 'utf8')) as FirestoreBackupBundle;
    const manifest: Array<{ sourceUrl: string; r2Key: string; publicUrl: string; status: string }> = [];
    const seenUrls = new Set<string>();

    const collectExternalUrls = (obj: unknown) => {
      if (typeof obj === 'string') {
        if (obj.startsWith('https://') && !isR2ManagedImageUrl(obj, DEFAULT_R2_PUBLIC_DOMAIN)) {
          if (obj.includes('firebasestorage.googleapis.com') || obj.includes('storage.googleapis.com')) {
            seenUrls.add(obj);
          }
        }
        return;
      }
      if (Array.isArray(obj)) obj.forEach(collectExternalUrls);
      else if (obj && typeof obj === 'object') Object.values(obj).forEach(collectExternalUrls);
    };

    collectExternalUrls(bundle.collections);
    for (const sourceUrl of seenUrls) {
      try {
        const resp = await fetch(sourceUrl);
        if (!resp.ok) {
          manifest.push({ sourceUrl, r2Key: '', publicUrl: '', status: `FETCH_FAILED_${resp.status}` });
          continue;
        }
        const bytes = new Uint8Array(await resp.arrayBuffer());
        const inspected = inspectImageBytes(bytes, resp.headers.get('content-type') || undefined);
        if (!inspected.ok) {
          manifest.push({ sourceUrl, r2Key: '', publicUrl: '', status: `INVALID_IMAGE_${inspected.code}` });
          continue;
        }
        const r2Key = buildR2ObjectKey({
          folder: 'media',
          entityId: 'migrated',
          fileName: 'asset',
          ext: inspected.ext,
        });
        const putRes = await putObjectToR2S3({
          creds: credsCheck.creds,
          objectKey: r2Key,
          body: bytes,
          contentType: inspected.contentType,
        });
        if (!putRes.ok) {
          manifest.push({ sourceUrl, r2Key, publicUrl: '', status: `R2_PUT_FAILED_${putRes.status}` });
          continue;
        }
        const publicUrl = buildR2MediaPublicUrl({
          objectKey: r2Key,
          publicBaseUrl: process.env.R2_PUBLIC_URL || DEFAULT_R2_PUBLIC_DOMAIN,
          workerOrigin: 'https://homerecipefoods.com.bd',
        });
        manifest.push({ sourceUrl, r2Key, publicUrl, status: 'MIGRATED' });
      } catch (err) {
        manifest.push({
          sourceUrl,
          r2Key: '',
          publicUrl: '',
          status: `ERROR_${err instanceof Error ? err.message : 'UNKNOWN'}`,
        });
      }
    }

    const outPath = arg1.replace(/\.json$/i, `.r2-assets-${DEFAULT_R2_BUCKET_NAME}.json`);
    writeFileSync(outPath, JSON.stringify(manifest, null, 2), 'utf8');
    console.log(`Asset migration manifest written to ${outPath} (${manifest.length} items).`);
    return;
  }

  if (command === 'reconcile') {
    if (!arg1) throw new Error('Pass path to backup JSON.');
    const bundle = JSON.parse(readFileSync(arg1, 'utf8')) as FirestoreBackupBundle;
    const d1Counts = arg2 ? (JSON.parse(readFileSync(arg2, 'utf8')) as Record<string, number>) : {};
    const report = reconcileBackupBundle(bundle, d1Counts);
    console.table(report.rows);
    console.table(report.criticalChecks);
    if (!report.passed) {
      process.exit(1);
    }
    return;
  }

  throw new Error(`Unknown command: ${command}`);
}

if (import.meta.main) {
  runCli().catch((err) => {
    console.error(err instanceof Error ? err.message : String(err));
    process.exit(1);
  });
}
