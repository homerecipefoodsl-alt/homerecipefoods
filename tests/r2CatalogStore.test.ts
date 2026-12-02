import { describe, expect, test } from 'bun:test';
import {
  R2_STORE_COLLECTIONS,
  applyDeleteToR2Envelope,
  applyMergeMissingToR2Envelope,
  applyPatchToR2Envelope,
  applyUpsertToR2Envelope,
  buildR2StoreObjectKey,
  canMutateR2StoreRecord,
  createEmptyR2StoreEnvelope,
  isAllowedR2StoreCollection,
  isUnsafeR2StoreUrl,
  parseR2StoreEnvelope,
  sanitizeR2StoreItem,
  validateR2StoreId,
  type R2StaffAuthorityContext,
} from '../shared/r2CatalogStore';

const SUPER_ADMIN_STAFF: R2StaffAuthorityContext = {
  allowed: true,
  uid: 'uid-super',
  email: 'homerecipefoods.l@gmail.com',
  role: 'primary_super_admin',
  status: 'active',
  isPrimarySuperAdmin: true,
  isSuperAdmin: true,
  permissions: [],
  hasExplicitPermissions: false,
  source: 'admins',
};

const EDITOR_STAFF: R2StaffAuthorityContext = {
  allowed: true,
  uid: 'uid-editor',
  email: 'editor@homerecipefoods.com.bd',
  role: 'editor',
  status: 'active',
  isPrimarySuperAdmin: false,
  isSuperAdmin: false,
  permissions: [
    'dashboard_view',
    'products_view',
    'products_add',
    'products_edit',
    'categories_manage',
    'showrooms_manage',
    'banners_manage',
    'seo_manage',
  ],
  hasExplicitPermissions: true,
  source: 'rbac_roles',
};

const SUPPORT_STAFF: R2StaffAuthorityContext = {
  allowed: true,
  uid: 'uid-support',
  email: 'support@homerecipefoods.com.bd',
  role: 'support_agent',
  status: 'active',
  isPrimarySuperAdmin: false,
  isSuperAdmin: false,
  permissions: ['dashboard_view', 'complaints_manage', 'chat_manage'],
  hasExplicitPermissions: true,
  source: 'rbac_roles',
};

describe('shared/r2CatalogStore collection allowlist & path safety', () => {
  test('allows only non-PII catalog and CMS collections and rejects PII collections', () => {
    expect(R2_STORE_COLLECTIONS.length).toBe(11);
    for (const col of R2_STORE_COLLECTIONS) {
      expect(isAllowedR2StoreCollection(col)).toBe(true);
      expect(buildR2StoreObjectKey(col)).toBe(`store-data/${col}.json`);
    }

    for (const piiCol of [
      'users',
      'admins',
      'rbac_roles',
      'complaints',
      'chat_sessions',
      'jobApplications',
      'jobPostings',
      'activity_logs',
      '../secrets',
    ]) {
      expect(isAllowedR2StoreCollection(piiCol)).toBe(false);
    }
  });

  test('validates record IDs strictly to prevent path traversal or injection', () => {
    expect(validateR2StoreId('pm-cherry-sendwich')).toBe(true);
    expect(validateR2StoreId('main')).toBe(true);
    expect(validateR2StoreId('cat_123-abc')).toBe(true);

    expect(validateR2StoreId('')).toBe(false);
    expect(validateR2StoreId('../etc/passwd')).toBe(false);
    expect(validateR2StoreId('a/b')).toBe(false);
    expect(validateR2StoreId('a.b')).toBe(false);
    expect(validateR2StoreId('x'.repeat(129))).toBe(false);
  });

  test('blocks unsafe protocols and raw R2 dev/S3 endpoints while permitting custom CDN URLs', () => {
    expect(isUnsafeR2StoreUrl('javascript:alert(1)')).toBe(true);
    expect(isUnsafeR2StoreUrl('vbscript:msgbox(1)')).toBe(true);
    expect(isUnsafeR2StoreUrl('data:image/png;base64,AAAA')).toBe(true);
    expect(isUnsafeR2StoreUrl('blob:https://homerecipefoods.com.bd/123')).toBe(true);
    expect(isUnsafeR2StoreUrl('https://pub-123.r2.dev/products/a.jpg')).toBe(true);
    expect(isUnsafeR2StoreUrl('https://acct.r2.cloudflarestorage.com/bucket/a.jpg')).toBe(true);

    expect(isUnsafeR2StoreUrl('https://images.homerecipefoods.com.bd/products/a.jpg')).toBe(false);
    expect(isUnsafeR2StoreUrl('/assets/products/cake.jpg')).toBe(false);
    expect(isUnsafeR2StoreUrl('')).toBe(false);
  });

  test('sanitizes items, converts Firestore-like timestamps, and rejects unsafe URLs', () => {
    const clean = sanitizeR2StoreItem(
      'products',
      'pm-cherry-sendwich',
      {
        nameEn: 'Cherry Sandwich',
        price: 460,
        image: 'https://images.homerecipefoods.com.bd/products/cherry.webp',
        createdAt: { seconds: 1700000000, nanoseconds: 0 },
        transientSentinel: { _methodName: 'deleteField' },
      },
      { actorEmail: 'homerecipefoods.l@gmail.com', nowIso: '2026-12-02T01:00:00.000Z' }
    );

    expect(clean.id).toBe('pm-cherry-sendwich');
    expect(clean.createdAt).toBe('2023-11-14T22:13:20.000Z');
    expect(clean.updatedAt).toBe('2026-12-02T01:00:00.000Z');
    expect(clean.createdBy).toBe('homerecipefoods.l@gmail.com');
    expect('transientSentinel' in clean).toBe(false);

    let unsafeThrew = false;
    try {
      sanitizeR2StoreItem('products', 'bad-img', {
        image: 'https://pub-demo.r2.dev/bad.jpg',
      });
    } catch {
      unsafeThrew = true;
    }
    expect(unsafeThrew).toBe(true);
  });
});

describe('shared/r2CatalogStore RBAC matrix', () => {
  test('primary_super_admin can create, update, and delete across all allowlisted collections', () => {
    for (const col of R2_STORE_COLLECTIONS) {
      expect(
        canMutateR2StoreRecord({
          staff: SUPER_ADMIN_STAFF,
          collection: col,
          action: 'create',
          itemId: 'test-1',
        }).ok
      ).toBe(true);
      expect(
        canMutateR2StoreRecord({
          staff: SUPER_ADMIN_STAFF,
          collection: col,
          action: 'update',
          itemId: 'test-1',
        }).ok
      ).toBe(true);
      expect(
        canMutateR2StoreRecord({
          staff: SUPER_ADMIN_STAFF,
          collection: col,
          action: 'delete',
          itemId: 'test-1',
        }).ok
      ).toBe(true);
    }
  });

  test('enforces granular permissions for editor & support_agent including scoped site_settings', () => {
    expect(
      canMutateR2StoreRecord({
        staff: EDITOR_STAFF,
        collection: 'products',
        action: 'update',
        itemId: 'pm-cherry-sendwich',
      }).ok
    ).toBe(true);

    expect(
      canMutateR2StoreRecord({
        staff: EDITOR_STAFF,
        collection: 'products',
        action: 'delete',
        itemId: 'pm-cherry-sendwich',
      }).ok
    ).toBe(false);

    expect(
      canMutateR2StoreRecord({
        staff: SUPPORT_STAFF,
        collection: 'site_settings',
        action: 'update',
        itemId: 'main',
        existingItem: { id: 'main', brandName: 'Home Recipe Foods', supportOnline: true },
        incomingPatch: { id: 'main', brandName: 'Home Recipe Foods', supportOnline: false },
      }).ok
    ).toBe(true);

    expect(
      canMutateR2StoreRecord({
        staff: SUPPORT_STAFF,
        collection: 'site_settings',
        action: 'update',
        itemId: 'main',
        existingItem: { id: 'main', brandName: 'Home Recipe Foods', supportOnline: true },
        incomingPatch: { id: 'main', brandName: 'Tampered Brand', supportOnline: false },
      }).ok
    ).toBe(false);
  });
});

describe('shared/r2CatalogStore envelope mutations & tombstones', () => {
  test('supports upsert, patch, delete tombstone, and non-destructive merge-missing', () => {
    let env = createEmptyR2StoreEnvelope('products');
    env = applyUpsertToR2Envelope(
      env,
      [
        {
          id: 'pm-cherry-sendwich',
          data: { nameEn: 'Cherry Sandwich', price: 460 },
        },
        {
          id: 'pm-kacha-golla',
          data: { nameEn: 'Kacha Golla', price: 650 },
        },
      ],
      { actorEmail: 'homerecipefoods.l@gmail.com', nowIso: '2026-12-02T01:00:00.000Z' }
    );
    expect(Object.keys(env.items)).toEqual(['pm-cherry-sendwich', 'pm-kacha-golla']);

    env = applyPatchToR2Envelope(
      env,
      'pm-cherry-sendwich',
      { price: 480 },
      { actorEmail: 'homerecipefoods.l@gmail.com', nowIso: '2026-12-02T01:05:00.000Z' }
    );
    expect(env.items['pm-cherry-sendwich'].price).toBe(480);
    expect(env.items['pm-cherry-sendwich'].nameEn).toBe('Cherry Sandwich');

    env = applyDeleteToR2Envelope(env, 'pm-kacha-golla', '2026-12-02T01:10:00.000Z');
    expect('pm-kacha-golla' in env.items).toBe(false);
    expect(env.tombstones['pm-kacha-golla']).toBe('2026-12-02T01:10:00.000Z');

    // Non-destructive sync must NOT overwrite existing items OR resurrect deleted tombstones
    const merged = applyMergeMissingToR2Envelope(
      env,
      [
        { id: 'pm-cherry-sendwich', data: { nameEn: 'Old Stale Name', price: 100 } },
        { id: 'pm-kacha-golla', data: { nameEn: 'Kacha Golla', price: 650 } },
        { id: 'pm-rasmalai', data: { nameEn: 'Rasmalai', price: 520 } },
      ],
      { nowIso: '2026-12-02T01:15:00.000Z' }
    );
    expect(merged.addedCount).toBe(1);
    expect(merged.envelope.items['pm-cherry-sendwich'].price).toBe(480);
    expect('pm-kacha-golla' in merged.envelope.items).toBe(false);
    expect(merged.envelope.items['pm-rasmalai'].price).toBe(520);

    // Round-trip parse safety
    const parsed = parseR2StoreEnvelope('products', JSON.stringify(merged.envelope));
    expect(parsed.items['pm-cherry-sendwich'].price).toBe(480);
    expect(parsed.tombstones['pm-kacha-golla']).toBe('2026-12-02T01:10:00.000Z');
  });
});
