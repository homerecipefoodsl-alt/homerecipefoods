import { describe, expect, it } from 'bun:test';
import { selectAiContextFromRecords, stripSensitiveAiData } from '../shared/aiContext';
import { compactCatalogContext } from '../shared/aiChat';

const MOCK_CATEGORIES = [
  { id: 'fast-food', slug: 'fast-food', name: 'ফাস্ট ফুড', nameEn: 'Fast Food', visible: true, deleted: false },
  { id: 'traditional-sweets', slug: 'traditional-sweets', name: 'ঐতিহ্যবাহী মিষ্টি', nameEn: 'Traditional Sweets', visible: true, deleted: false },
];

const MOCK_PRODUCTS = [
  {
    id: 'pm-chicken-burger-piece',
    slug: 'chicken-burger-piece',
    name: 'চিকেন বার্গার',
    nameBn: 'চিকেন বার্গার',
    nameEn: 'Chicken Burger',
    category: 'fast-food',
    categorySlug: 'fast-food',
    categoryName: 'ফাস্ট ফুড',
    categoryNameEn: 'Fast Food',
    price: 50,
    unit: 'Piece',
    priceUnit: 'Piece',
    availability: 'In Showroom',
    visible: true,
    deleted: false,
  },
  {
    id: 'pm-cherry-sendwich',
    slug: 'cherry-sendwich',
    name: 'চেরি স্যান্ডউইচ',
    nameBn: 'চেরি স্যান্ডউইচ',
    nameEn: 'Cherry Sendwich',
    category: 'traditional-sweets',
    categorySlug: 'traditional-sweets',
    categoryName: 'ঐতিহ্যবাহী মিষ্টি',
    categoryNameEn: 'Traditional Sweets',
    price: 460,
    unit: 'Per Kg',
    priceUnit: 'Per Kg',
    availability: 'In Showroom',
    visible: true,
    deleted: false,
  },
  {
    id: 'secret-draft-item',
    slug: 'hidden-item',
    nameEn: 'Hidden Test Item',
    categorySlug: 'fast-food',
    price: 999,
    unit: 'Piece',
    visible: false,
    deleted: false,
  },
];

const MOCK_OUTLETS = [
  {
    id: 'outlet-halishahar',
    name: 'হালিশহর মেইন শোরুম',
    nameEn: 'Halishahar Main Showroom',
    area: 'হালিশহর',
    addressEn: 'Block A, Halishahar Housing Estate, Chattogram',
    phone: '+8801826815382',
    openingHours: '8:00 AM – 10:30 PM',
    isMain: true,
    visible: true,
    deleted: false,
  },
];

describe('AI selective retrieval & PII/secret stripping', () => {
  it('retrieves only matching product records for price queries and excludes hidden items', () => {
    const ctx = selectAiContextFromRecords({
      query: 'What is the price of Chicken Burger?',
      products: MOCK_PRODUCTS,
      categories: MOCK_CATEGORIES,
      outlets: MOCK_OUTLETS,
      siteSettings: { hotline: '+8801826815382', openingHours: '8:00 AM – 10:30 PM' },
    });

    expect(ctx.products?.some((p) => p.nameEn === 'Chicken Burger' && p.priceBDT === 50)).toBe(true);
    expect(ctx.products?.some((p) => p.nameEn === 'Hidden Test Item')).toBe(false);
    // Non-outlet query should omit full outlets list to keep token payload tight
    expect(ctx.outlets).toBe(undefined);
    expect(ctx.missingNotice).toBe(undefined);
  });

  it('includes outlet information when user asks about showrooms/outlets', () => {
    const ctx = selectAiContextFromRecords({
      query: 'Where are your Chattogram outlets and opening hours?',
      products: MOCK_PRODUCTS,
      categories: MOCK_CATEGORIES,
      outlets: MOCK_OUTLETS,
    });

    expect(Array.isArray(ctx.outlets)).toBe(true);
    expect(ctx.outlets?.length).toBe(1);
    expect(ctx.outlets?.[0].nameEn).toBe('Halishahar Main Showroom');
  });

  it('returns an explicit missingNotice when a requested item does not exist', () => {
    const ctx = selectAiContextFromRecords({
      query: 'Do you sell Blueberry Cheesecake Sushi?',
      products: MOCK_PRODUCTS,
      categories: MOCK_CATEGORIES,
      outlets: MOCK_OUTLETS,
    });

    expect(Boolean(ctx.missingNotice)).toBe(true);
  });

  it('strips sensitive secrets, passwords, tokens, and private admin/customer collections', () => {
    const dirtyInput = {
      brand: 'Home Recipe Foods',
      password_hash: 'deadbeef',
      passwordSalt: 'abc123',
      sessionSecret: 'super-secret',
      apiKey: 'AIzaTestKey',
      admins: [{ email: 'mdmahmudulhashan0@gmail.com', role: 'super_admin' }],
      rbac_roles: [{ email: 'homerecipefoods.l@gmail.com' }],
      users: [{ email: 'customer@example.com' }],
      complaints: [{ customerPhone: '01700000000', message: 'complaint' }],
      jobApplications: [{ nidNumber: '1234567890', applicantName: 'A' }],
      products: MOCK_PRODUCTS.slice(0, 1),
    };

    const cleaned = stripSensitiveAiData(dirtyInput) as Record<string, unknown>;
    const serialized = JSON.stringify(cleaned);
    expect(serialized.includes('password_hash')).toBe(false);
    expect(serialized.includes('deadbeef')).toBe(false);
    expect(serialized.includes('passwordSalt')).toBe(false);
    expect(serialized.includes('sessionSecret')).toBe(false);
    expect(serialized.includes('AIzaTestKey')).toBe(false);
    expect(serialized.includes('mdmahmudulhashan0@gmail.com')).toBe(false);
    expect(serialized.includes('jobApplications')).toBe(false);
    expect(serialized.includes('complaints')).toBe(false);

    const compacted = compactCatalogContext(dirtyInput);
    expect(compacted.includes('password_hash')).toBe(false);
    expect(compacted.includes('super-secret')).toBe(false);
    expect(compacted.includes('admins')).toBe(false);
    expect(compacted).toContain('Chicken Burger');
  });
});
