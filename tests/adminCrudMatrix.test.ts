import { describe, expect, it } from 'bun:test';
import {
  MAHALLABIA_CATEGORY,
  PRODUCT_MASTER_LIST,
  buildProductMatchKey,
} from '../src/data/productMasterList';
import {
  buildNormalizedProductPayload,
  buildPartialProductUpdatePayload,
  inspectExistingProductIssues,
  inspectExistingShowroomIssues,
  isExistingCategoryDocRuleReady,
  isExistingProductDocRuleReady,
  isExistingShowroomDocRuleReady,
  sanitizeStoredImageUrls,
  validateProductWriteForRules,
  validateShowroomWriteForRules,
} from '../src/lib/adminCatalogRules';
import { formatAdminFirestoreError } from '../src/lib/adminDb';
import { isSuperAdminRole, type Product, type Showroom } from '../src/types';

function fakeTimestamp(ms = 1764000000000) {
  return { toMillis: () => ms };
}

function makeCherryProduct(overrides: Partial<Product> = {}): Product {
  return {
    id: 'pm-cherry-sendwich',
    name: 'চেরি স্যান্ডউইচ',
    nameBn: 'চেরি স্যান্ডউইচ',
    nameEn: 'Cherry Sendwich',
    name_bn: 'চেরি স্যান্ডউইচ',
    name_en: 'Cherry Sendwich',
    slug: 'cherry-sendwich',
    category: 'traditional-sweets',
    categorySlug: 'traditional-sweets',
    categoryName: 'ঐতিহ্যবাহী মিষ্টি',
    categoryNameEn: 'Traditional Sweets',
    productType: 'Traditional Sweets',
    price: 460,
    priceUnit: 'Per Kg',
    unit: 'Per Kg',
    shortDescription: 'চেরি স্যান্ডউইচ — ঐতিহ্যবাহী মিষ্টি',
    shortDescriptionEn: 'Cherry Sendwich — Traditional Sweets',
    short_description_bn: 'চেরি স্যান্ডউইচ — ঐতিহ্যবাহী মিষ্টি',
    short_description_en: 'Cherry Sendwich — Traditional Sweets',
    description: 'চেরি স্যান্ডউইচ (Cherry Sendwich) — ঐতিহ্যবাহী মিষ্টি।',
    descriptionEn: 'Cherry Sendwich handcrafted fresh daily.',
    description_bn: 'চেরি স্যান্ডউইচ (Cherry Sendwich) — ঐতিহ্যবাহী মিষ্টি।',
    description_en: 'Cherry Sendwich handcrafted fresh daily.',
    image: '',
    imageUrl: '',
    imageKey: 'no-photo',
    images: [],
    ingredients: [],
    sizes: ['Per Kg'],
    weight: 'Per Kg',
    occasions: [],
    showrooms: [],
    availability: 'In Showroom',
    importantNotes: '',
    featured: false,
    popular: false,
    visible: true,
    active: true,
    isActive: true,
    deleted: false,
    status: 'published',
    display_order: 12,
    createdBy: 'NnGiyRZkA7dOADumEps62kIax7F2',
    updatedBy: 'NnGiyRZkA7dOADumEps62kIax7F2',
    ...overrides,
  };
}

describe('Admin RBAC & Super Admin Hierarchy', () => {
  it('recognizes both primary_super_admin and legacy super_admin roles cleanly', () => {
    expect(isSuperAdminRole('primary_super_admin')).toBe(true);
    expect(isSuperAdminRole('super_admin')).toBe(true);
    expect(isSuperAdminRole('admin')).toBe(false);
    expect(isSuperAdminRole('manager')).toBe(false);
    expect(isSuperAdminRole('customer')).toBe(false);
    expect(isSuperAdminRole(undefined)).toBe(false);
  });

  it('formats diagnostic context for permission-denied errors', () => {
    const formatted = formatAdminFirestoreError(
      { code: 'permission-denied', message: 'Missing or insufficient permissions.' },
      'product_save',
      {
        collection: 'products',
        documentId: 'pm-cherry-sendwich',
        path: 'products/pm-cherry-sendwich',
        operation: 'UPDATE',
        authSession: {
          uid: 'primary-uid',
          email: 'homerecipefoods.l@gmail.com',
          emailVerified: true,
          tokenEmailVerified: true,
          tokenEmail: 'homerecipefoods.l@gmail.com',
          claimsRole: 'primary_super_admin',
          hrfStaffClaim: true,
          rbacRole: 'primary_super_admin',
          rbacSource: 'admins',
          rbacStatus: 'active',
        },
      }
    );
    expect(formatted).toContain('[UPDATE products/pm-cherry-sendwich');
    expect(formatted).toContain('user:homerecipefoods.l@gmail.com');
    expect(formatted).toContain('rbac:primary_super_admin(admins)');
  });
});

describe('Products CRUD & products/pm-cherry-sendwich Rule Compliance', () => {
  it('validates CREATE payload for new products', () => {
    const draft = makeCherryProduct({
      id: 'new-artisan-cake',
      name: 'নতুন আর্টিসান কেক',
      nameEn: 'New Artisan Cake',
      slug: 'new-artisan-cake',
      category: 'custom-cake',
      images: ['https://images.homerecipefoods.com.bd/products/new-artisan-cake/photo.webp'],
      imageKey: 'products/new-artisan-cake/photo.webp',
    });
    const payload = buildNormalizedProductPayload({
      source: draft,
      allCategories: [],
      ingredientsList: ['Cream', 'Cocoa'],
      sizesList: ['1 Pound'],
      cleanImages: sanitizeStoredImageUrls(draft.images),
      forFullSet: true,
      actorUid: 'primary-super-uid',
    });
    payload.createdAt = fakeTimestamp();
    const issues = validateProductWriteForRules({
      docId: 'new-artisan-cake',
      payload,
      isCreate: true,
    });
    expect(issues).toEqual([]);
  });

  it('preserves existing unit when unit is empty string and priceUnit is Per Kg', () => {
    const draft = makeCherryProduct({ unit: '', priceUnit: 'Per Kg' });
    const existingData: Record<string, unknown> = {
      ...makeCherryProduct({ unit: '', priceUnit: 'Per Kg' }),
      createdAt: fakeTimestamp(),
      updatedAt: fakeTimestamp(),
    };
    const payload = buildNormalizedProductPayload({
      source: draft,
      allCategories: [],
      ingredientsList: [],
      sizesList: ['Per Kg'],
      cleanImages: [],
      existingData,
      forFullSet: false,
      actorUid: 'primary-super-uid',
    });
    expect(payload.unit).toBe('Per Kg');
    expect(payload.priceUnit).toBe('Per Kg');
  });

  it('builds partial UPDATE for products/pm-cherry-sendwich without touching immutable createdAt/createdBy', () => {
    const original = makeCherryProduct();
    const draft = makeCherryProduct({
      price: 490,
      images: [],
      imageKey: 'no-photo',
    });
    const existingData: Record<string, unknown> = {
      ...original,
      createdAt: fakeTimestamp(1760000000000),
      updatedAt: fakeTimestamp(1760000000000),
    };
    expect(isExistingProductDocRuleReady(existingData)).toBe(true);

    const updatePayload = buildPartialProductUpdatePayload({
      draft,
      original,
      allCategories: [],
      existingData,
      ingredientsList: [],
      sizesList: ['Per Kg'],
      cleanImages: [],
      actorUid: 'primary-super-uid',
    });

    expect(updatePayload.price).toBe(490);
    expect('createdBy' in updatePayload).toBe(false);
    expect('createdAt' in updatePayload).toBe(false);

    const issues = validateProductWriteForRules({
      docId: 'pm-cherry-sendwich',
      payload: updatePayload,
      existingData,
      isCreate: false,
    });
    expect(issues).toEqual([]);
  });

  it('repairs legacy unknown keys and invalid old_price on update', () => {
    const original = makeCherryProduct();
    const draft = makeCherryProduct({ price: 475, old_price: undefined });
    const legacyExisting: Record<string, unknown> = {
      ...original,
      old_price: null,
      legacyExtraField: 'should-be-removed',
      createdAt: fakeTimestamp(1760000000000),
      updatedAt: fakeTimestamp(1760000000000),
    };
    const existingIssues = inspectExistingProductIssues(legacyExisting);
    expect(existingIssues).toContain('invalid_old_price');
    expect(existingIssues.some((i) => i.startsWith('unknown_keys:'))).toBe(true);

    const updatePayload = buildPartialProductUpdatePayload({
      draft,
      original,
      allCategories: [],
      existingData: legacyExisting,
      ingredientsList: [],
      sizesList: ['Per Kg'],
      cleanImages: [],
      actorUid: 'primary-super-uid',
    });

    expect('old_price' in updatePayload).toBe(true);
    expect('legacyExtraField' in updatePayload).toBe(true);

    const postIssues = validateProductWriteForRules({
      docId: 'pm-cherry-sendwich',
      payload: updatePayload,
      existingData: legacyExisting,
      isCreate: false,
    });
    expect(postIssues).toEqual([]);
  });
});

describe('Categories CRUD & Master Category Integrity', () => {
  it('validates canonical MAHALLABIA_CATEGORY against strict category rules', () => {
    const docData: Record<string, unknown> = {
      ...MAHALLABIA_CATEGORY,
      visible: true,
      active: true,
      deleted: false,
      createdAt: fakeTimestamp(),
      updatedAt: fakeTimestamp(),
    };
    expect(isExistingCategoryDocRuleReady(docData)).toBe(true);
  });

  it('rejects unknown legacy keys before cleanup on category readiness check', () => {
    const legacyCat: Record<string, unknown> = {
      ...MAHALLABIA_CATEGORY,
      legacyField: true,
      createdAt: fakeTimestamp(),
      updatedAt: fakeTimestamp(),
    };
    expect(isExistingCategoryDocRuleReady(legacyCat)).toBe(false);
  });
});

describe('Showrooms CRUD & showrooms/halishahar-sajib-plaza Compliance', () => {
  it('validates showrooms/halishahar-sajib-plaza CREATE and UPDATE payloads cleanly', () => {
    const baseShowroom: Showroom = {
      id: 'halishahar-sajib-plaza',
      name: 'হালিশহর সজীব প্লাজা শোরুম',
      nameEn: 'Halishahar Sajib Plaza Showroom',
      area: 'হালিশহর, চট্টগ্রাম',
      areaEn: 'Halishahar, Chattogram',
      address: 'সজীব প্লাজা, হালিশহর, চট্টগ্রাম',
      addressEn: 'Sajib Plaza, Halishahar, Chattogram',
      phone: '+8801800000000',
      openingHours: 'প্রতিদিন · সকাল ৮:০০টা – রাত ১০:০০টা',
      openingHoursEn: 'Daily · 8:00 AM – 10:00 PM',
      mapUrl: 'https://maps.google.com/?q=Halishahar+Sajib+Plaza+Chattogram',
      lat: 22.33,
      lng: 91.79,
      isMain: false,
      visible: true,
      deleted: false,
      display_order: 5,
    };

    const createPayload: Record<string, unknown> = {
      ...baseShowroom,
      createdAt: fakeTimestamp(),
      updatedAt: fakeTimestamp(),
    };
    expect(isExistingShowroomDocRuleReady(createPayload)).toBe(true);
    expect(
      validateShowroomWriteForRules({
        docId: 'halishahar-sajib-plaza',
        payload: createPayload,
        isCreate: true,
      })
    ).toEqual([]);

    const updateIssues = validateShowroomWriteForRules({
      docId: 'halishahar-sajib-plaza',
      payload: { visible: false, updatedAt: fakeTimestamp() },
      existingData: createPayload,
      isCreate: false,
    });
    expect(updateIssues).toEqual([]);
    expect(inspectExistingShowroomIssues(createPayload)).toEqual([]);
  });
});

describe('Product Master List Uniqueness & Sync Determinism', () => {
  it('keeps unique product IDs, slugs, and deterministic match keys across the master catalog', () => {
    const ids = new Set<string>();
    const matchKeys = new Set<string>();
    for (const item of PRODUCT_MASTER_LIST) {
      expect(item.id).toMatch(/^[a-zA-Z0-9_-]{1,128}$/);
      expect(item.slug).toMatch(/^[a-z0-9-]{1,160}$/);
      expect(ids.has(item.id)).toBe(false);
      ids.add(item.id);

      const mk = buildProductMatchKey(item.nameBn, item.nameEn, item.categorySlug, item.unit);
      expect(mk).toBe(item.masterKey);
      expect(matchKeys.has(mk)).toBe(false);
      matchKeys.add(mk);
    }
    expect(ids.size).toBe(PRODUCT_MASTER_LIST.length);
  });
});

describe('Firestore Security Rules & Legacy-Safe Admin CRUD Regression Checks', () => {
  it('enforces strict RBAC without wildcard authenticated or public write shortcuts', async () => {
    const fs = await import('node:fs');
    const path = await import('node:path');
    const rules = fs.readFileSync(path.resolve(process.cwd(), 'firestore.rules'), 'utf8');

    expect(/allow\s+(read,\s*)?write:\s*if\s+true/.test(rules)).toBe(false);
    expect(/allow\s+(read,\s*)?write:\s*if\s+request\.auth\s*!=\s*null\s*;/.test(rules)).toBe(
      false
    );
    expect(rules).toContain("authEmail() == 'homerecipefoods.l@gmail.com'");
    expect(rules).toContain('isProtectedSuperAdminEmail');
    expect(rules).toContain('function hasPreservedOrRepairedCreatedAt(existingData, incomingData)');
    expect(rules).toContain('function hasPreservedId(existingData, incomingData, docId)');
    expect(rules).toContain('hasPreservedOrRepairedCreatedAt(existing(), incoming())');
    expect(rules).toContain("'isOnline' in d && d.isOnline == true");
    expect(rules).toContain('resource == null || !hasProtectedSuperAdminEmail(existing())');
    expect(rules).toContain("allow delete: if hasCatalogWritePerm('products_delete') && isValidId(productId);");
    expect(rules).toContain("allow delete: if hasCatalogWritePerm('categories_manage') && isValidId(occasionId);");
    expect(rules).toContain('!isValidChatSession(existing())');
    expect(rules).toContain("'documentUrls'");
  });

  it('exposes Delete Permanently in product rows and edit modal for authorized staff without requiring prior archive', async () => {
    const fs = await import('node:fs');
    const path = await import('node:path');
    const catalogPanel = fs.readFileSync(
      path.resolve(process.cwd(), 'src/components/admin/AdminCatalogPanels.tsx'),
      'utf8'
    );

    expect(catalogPanel).toContain('{!isNew && canDelete && (');
    expect(catalogPanel).toContain('{canDelete && (');
    expect(catalogPanel.includes('{!isNew && editing.deleted && canDelete && (')).toBe(false);
    expect(catalogPanel.includes('{p.deleted && canDelete && (')).toBe(false);
  });
});


