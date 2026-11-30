import { deleteField, serverTimestamp } from 'firebase/firestore';
import { CONFIRMED_DEMO_SHOWROOM_IDS } from '../data/outletsData';
import { getCategoryText } from './bilingual';
import { AdminAuthError } from './adminDb';
import { extractR2ImageKey, isForbiddenInlineImageUrl, isR2ImageUrl } from './productStorage';
import { toSlug } from './utils';
import type { Category, Product, ProductAvailability } from '../types';

export const REQUIRED_PRODUCT_SCHEMA_KEYS = [
  'id',
  'name',
  'nameEn',
  'slug',
  'category',
  'categoryName',
  'productType',
  'price',
  'priceUnit',
  'shortDescription',
  'description',
  'images',
  'ingredients',
  'sizes',
  'weight',
  'occasions',
  'showrooms',
  'availability',
  'importantNotes',
  'featured',
  'popular',
] as const;

export const ALLOWED_PRODUCT_KEYS = new Set<string>([
  'id', 'name', 'nameBn', 'nameEn', 'name_bn', 'name_en', 'slug',
  'category', 'categorySlug', 'categoryName', 'categoryNameEn', 'productType',
  'price', 'old_price', 'discount', 'price_label', 'priceUnit', 'unit',
  'shortDescription', 'shortDescriptionEn', 'short_description_bn', 'short_description_en',
  'description', 'descriptionEn', 'description_bn', 'description_en',
  'image', 'imageUrl', 'imageKey', 'images', 'masterKey', 'rating', 'stock', 'sku',
  'ingredients', 'ingredients_bn', 'ingredients_en', 'sizes', 'weight', 'occasions', 'showrooms',
  'availability', 'importantNotes', 'featured', 'popular',
  'visible', 'active', 'isActive', 'deleted', 'status', 'display_order', 'archivedAt',
  'seoTitle', 'seoDescription', 'seoImage',
  'createdBy', 'updatedBy', 'createdAt', 'updatedAt',
]);

export const PRODUCT_OPTIONAL_STRING_BOUNDS: ReadonlyArray<[string, number]> = [
  ['nameBn', 160],
  ['name_bn', 160],
  ['name_en', 160],
  ['categorySlug', 160],
  ['categoryNameEn', 120],
  ['discount', 60],
  ['price_label', 80],
  ['unit', 60],
  ['shortDescriptionEn', 300],
  ['short_description_bn', 300],
  ['short_description_en', 300],
  ['descriptionEn', 4000],
  ['description_bn', 4000],
  ['description_en', 4000],
  ['imageKey', 320],
  ['masterKey', 240],
  ['sku', 80],
  ['ingredients_bn', 600],
  ['ingredients_en', 600],
  ['seoTitle', 200],
  ['seoDescription', 400],
  ['createdBy', 254],
  ['updatedBy', 254],
];

export const PRODUCT_OPTIONAL_BOOL_KEYS = ['visible', 'active', 'isActive', 'deleted'] as const;

export const ALLOWED_CATEGORY_KEYS = new Set<string>([
  'id', 'name', 'nameEn', 'name_bn', 'name_en', 'slug', 'icon',
  'description', 'descriptionEn', 'description_bn', 'description_en',
  'image', 'order', 'visible', 'active', 'deleted', 'archivedAt', 'seoTitle', 'seoDescription',
  'createdAt', 'updatedAt',
]);

export const ALLOWED_OCCASION_KEYS = new Set<string>([
  'id', 'name', 'nameEn', 'name_bn', 'name_en', 'slug', 'icon',
  'description', 'descriptionEn', 'description_bn', 'description_en',
  'order', 'visible', 'deleted', 'archivedAt', 'seoTitle', 'seoDescription',
  'createdAt', 'updatedAt',
]);

export const REQUIRED_CATEGORY_SCHEMA_KEYS = [
  'id',
  'name',
  'nameEn',
  'slug',
  'description',
  'image',
  'order',
] as const;

export const REQUIRED_SHOWROOM_SCHEMA_KEYS = [
  'id',
  'name',
  'area',
  'address',
  'phone',
  'openingHours',
  'mapUrl',
  'lat',
  'lng',
  'isMain',
] as const;

export const ALLOWED_SHOWROOM_KEYS = new Set<string>([
  'id', 'name', 'nameEn', 'name_bn', 'name_en',
  'area', 'areaEn', 'address', 'addressEn', 'address_bn', 'address_en',
  'description', 'descriptionEn', 'description_bn', 'description_en',
  'phone', 'alternate_phone', 'email',
  'openingHours', 'openingHoursEn', 'opening_time', 'closing_time', 'weekly_holiday',
  'region', 'orderLineEn', 'orderLineBn',
  'mapUrl', 'lat', 'lng', 'images', 'available_categories', 'available_products',
  'isMain', 'visible', 'deleted', 'display_order', 'archivedAt', 'seoTitle', 'seoDescription',
  'createdAt', 'updatedAt',
]);

export const SHOWROOM_OPTIONAL_STRING_BOUNDS: ReadonlyArray<[string, number]> = [
  ['nameEn', 140],
  ['name_bn', 140],
  ['name_en', 140],
  ['areaEn', 100],
  ['addressEn', 400],
  ['address_bn', 400],
  ['address_en', 400],
  ['description', 600],
  ['descriptionEn', 600],
  ['description_bn', 600],
  ['description_en', 600],
  ['alternate_phone', 40],
  ['email', 254],
  ['openingHoursEn', 160],
  ['opening_time', 40],
  ['closing_time', 40],
  ['weekly_holiday', 80],
  ['region', 100],
  ['orderLineEn', 160],
  ['orderLineBn', 160],
  ['seoTitle', 200],
  ['seoDescription', 400],
];

export const VALID_AVAILABILITIES: ReadonlySet<ProductAvailability> = new Set([
  'In Showroom',
  'Pre-Order at Showroom',
  'Seasonal',
  'Out of Stock',
]);

export const VALID_PRODUCT_STATUSES = new Set(['draft', 'published', 'archived']);

export function sanitizeStoredImageUrls(urls: unknown): string[] {
  if (!Array.isArray(urls)) return [];
  const seen = new Set<string>();
  const clean: string[] = [];
  for (const item of urls) {
    if (typeof item !== 'string') continue;
    const trimmed = item.trim();
    if (!trimmed || isForbiddenInlineImageUrl(trimmed) || seen.has(trimmed)) continue;
    seen.add(trimmed);
    clean.push(trimmed);
    if (clean.length >= 6) break;
  }
  return clean;
}

export function collectProductR2ImageUrls(
  data: Record<string, unknown> | Product | undefined
): string[] {
  if (!data) return [];
  const urls = new Set<string>();
  const addIfR2 = (val: unknown) => {
    if (typeof val === 'string' && isR2ImageUrl(val)) {
      urls.add(val.trim());
    }
  };
  addIfR2((data as { image?: unknown }).image);
  addIfR2((data as { imageUrl?: unknown }).imageUrl);
  addIfR2((data as { seoImage?: unknown }).seoImage);
  const imgs = (data as { images?: unknown }).images;
  if (Array.isArray(imgs)) {
    for (const item of imgs) {
      addIfR2(item);
    }
  }
  return Array.from(urls);
}

export function hasValidTimestamp(value: unknown): boolean {
  return Boolean(
    value &&
      typeof value === 'object' &&
      'toMillis' in value &&
      typeof (value as { toMillis?: unknown }).toMillis === 'function'
  );
}

export function hasCompleteSchema(
  data: Record<string, unknown> | undefined,
  requiredKeys: readonly string[]
): boolean {
  if (!data) return false;
  return requiredKeys.every((key) => key in data);
}

export function isNonEmptyString(val: unknown, maxLen: number): boolean {
  return typeof val === 'string' && val.length >= 1 && val.length <= maxLen;
}

export function isBoundedStringArray(val: unknown, maxLen: number, maxItemLen: number): boolean {
  if (!Array.isArray(val) || val.length > maxLen) return false;
  return val.every((item) => typeof item === 'string' && item.length <= maxItemLen);
}

export function getUnknownKeys(data: Record<string, unknown>, allowlist: Set<string>): string[] {
  return Object.keys(data).filter((k) => !allowlist.has(k));
}

export function inspectExistingProductIssues(
  data: Record<string, unknown> | undefined
): string[] {
  if (!data) return ['missing_doc'];
  const issues: string[] = [];

  const unknownKeys = getUnknownKeys(data, ALLOWED_PRODUCT_KEYS);
  if (unknownKeys.length > 0) {
    issues.push(`unknown_keys:${unknownKeys.join(',')}`);
  }
  if (!hasCompleteSchema(data, REQUIRED_PRODUCT_SCHEMA_KEYS)) {
    const missing = REQUIRED_PRODUCT_SCHEMA_KEYS.filter((k) => !(k in data));
    issues.push(`missing_required:${missing.join(',')}`);
  }
  if (!hasValidTimestamp(data.createdAt)) issues.push('invalid_createdAt');
  if (typeof data.id !== 'string' || !/^[a-zA-Z0-9_-]{1,128}$/.test(data.id)) {
    issues.push('invalid_id');
  }
  if (!isNonEmptyString(data.name, 160)) issues.push('invalid_name');
  if (!isNonEmptyString(data.nameEn, 160)) issues.push('invalid_nameEn');
  if (typeof data.slug !== 'string' || !/^[a-z0-9-]{1,160}$/.test(data.slug)) {
    issues.push('invalid_slug');
  }
  if (typeof data.category !== 'string' || !/^[a-z0-9-]{1,160}$/.test(data.category)) {
    issues.push('invalid_category');
  }
  if (!isNonEmptyString(data.categoryName, 120)) issues.push('invalid_categoryName');
  if (!isNonEmptyString(data.productType, 120)) issues.push('invalid_productType');
  if (
    typeof data.price !== 'number' ||
    !Number.isFinite(data.price) ||
    data.price < 0 ||
    data.price > 1000000
  ) {
    issues.push('invalid_price');
  }
  if (!isNonEmptyString(data.priceUnit, 60)) issues.push('invalid_priceUnit');
  if (!isNonEmptyString(data.shortDescription, 300)) issues.push('invalid_shortDescription');
  if (!isNonEmptyString(data.description, 4000)) issues.push('invalid_description');
  if (typeof data.weight !== 'string' || data.weight.length > 80) issues.push('invalid_weight');
  if (typeof data.importantNotes !== 'string' || data.importantNotes.length > 800) {
    issues.push('invalid_importantNotes');
  }
  if (
    typeof data.availability !== 'string' ||
    !VALID_AVAILABILITIES.has(data.availability as ProductAvailability)
  ) {
    issues.push('invalid_availability');
  }
  if (typeof data.featured !== 'boolean') issues.push('invalid_featured');
  if (typeof data.popular !== 'boolean') issues.push('invalid_popular');

  if (!isBoundedStringArray(data.images, 6, 400000)) {
    issues.push('invalid_images');
  } else if ((data.images as string[]).some((u) => isForbiddenInlineImageUrl(u))) {
    issues.push('forbidden_inline_images');
  }
  if (!isBoundedStringArray(data.ingredients, 25, 120)) issues.push('invalid_ingredients');
  if (!isBoundedStringArray(data.sizes, 10, 80)) issues.push('invalid_sizes');
  if (!isBoundedStringArray(data.occasions, 15, 80)) issues.push('invalid_occasions');
  if (!isBoundedStringArray(data.showrooms, 20, 128)) issues.push('invalid_showrooms');

  for (const [key, maxLen] of PRODUCT_OPTIONAL_STRING_BOUNDS) {
    if (key in data && (typeof data[key] !== 'string' || (data[key] as string).length > maxLen)) {
      issues.push(`invalid_${key}`);
    }
  }
  for (const imgKey of ['image', 'imageUrl', 'seoImage'] as const) {
    if (imgKey in data) {
      const val = data[imgKey];
      if (typeof val !== 'string' || val.length > 400000 || isForbiddenInlineImageUrl(val)) {
        issues.push(`invalid_${imgKey}`);
      }
    }
  }
  for (const boolKey of PRODUCT_OPTIONAL_BOOL_KEYS) {
    if (boolKey in data && typeof data[boolKey] !== 'boolean') {
      issues.push(`invalid_${boolKey}`);
    }
  }
  if (
    'old_price' in data &&
    (typeof data.old_price !== 'number' ||
      !Number.isFinite(data.old_price) ||
      data.old_price < 0 ||
      data.old_price > 1000000)
  ) {
    issues.push('invalid_old_price');
  }
  if (
    'rating' in data &&
    (typeof data.rating !== 'number' ||
      !Number.isFinite(data.rating) ||
      data.rating < 0 ||
      data.rating > 5)
  ) {
    issues.push('invalid_rating');
  }
  if (
    'stock' in data &&
    (typeof data.stock !== 'number' ||
      !Number.isInteger(data.stock) ||
      data.stock < 0 ||
      data.stock > 1000000)
  ) {
    issues.push('invalid_stock');
  }
  if (
    'display_order' in data &&
    (typeof data.display_order !== 'number' ||
      !Number.isInteger(data.display_order) ||
      data.display_order < 0 ||
      data.display_order > 10000)
  ) {
    issues.push('invalid_display_order');
  }
  if (
    'status' in data &&
    (typeof data.status !== 'string' || !VALID_PRODUCT_STATUSES.has(data.status))
  ) {
    issues.push('invalid_status');
  }

  return issues;
}

export function isExistingProductDocRuleReady(data: Record<string, unknown> | undefined): boolean {
  return inspectExistingProductIssues(data).length === 0;
}

export function getInvalidOptionalProductFieldsToDelete(
  data: Record<string, unknown> | undefined
): string[] {
  if (!data) return [];
  const toDelete: string[] = [];
  for (const [key, maxLen] of PRODUCT_OPTIONAL_STRING_BOUNDS) {
    if (key in data && (typeof data[key] !== 'string' || (data[key] as string).length > maxLen)) {
      toDelete.push(key);
    }
  }
  for (const imgKey of ['image', 'imageUrl', 'seoImage'] as const) {
    if (imgKey in data) {
      const val = data[imgKey];
      if (typeof val !== 'string' || val.length > 400000 || isForbiddenInlineImageUrl(val)) {
        toDelete.push(imgKey);
      }
    }
  }
  for (const boolKey of PRODUCT_OPTIONAL_BOOL_KEYS) {
    if (boolKey in data && typeof data[boolKey] !== 'boolean') {
      toDelete.push(boolKey);
    }
  }
  if (
    'old_price' in data &&
    (typeof data.old_price !== 'number' ||
      !Number.isFinite(data.old_price) ||
      data.old_price < 0 ||
      data.old_price > 1000000)
  ) {
    toDelete.push('old_price');
  }
  if (
    'rating' in data &&
    (typeof data.rating !== 'number' ||
      !Number.isFinite(data.rating) ||
      data.rating < 0 ||
      data.rating > 5)
  ) {
    toDelete.push('rating');
  }
  if (
    'stock' in data &&
    (typeof data.stock !== 'number' ||
      !Number.isInteger(data.stock) ||
      data.stock < 0 ||
      data.stock > 1000000)
  ) {
    toDelete.push('stock');
  }
  if (
    'display_order' in data &&
    (typeof data.display_order !== 'number' ||
      !Number.isInteger(data.display_order) ||
      data.display_order < 0 ||
      data.display_order > 10000)
  ) {
    toDelete.push('display_order');
  }
  if (
    'status' in data &&
    (typeof data.status !== 'string' || !VALID_PRODUCT_STATUSES.has(data.status))
  ) {
    toDelete.push('status');
  }
  return toDelete;
}

export function isExistingCategoryDocRuleReady(data: Record<string, unknown> | undefined): boolean {
  if (!data || !hasCompleteSchema(data, REQUIRED_CATEGORY_SCHEMA_KEYS)) return false;
  if (getUnknownKeys(data, ALLOWED_CATEGORY_KEYS).length > 0) return false;
  if (!hasValidTimestamp(data.createdAt)) return false;
  if (typeof data.id !== 'string' || !/^[a-zA-Z0-9_-]{1,128}$/.test(data.id)) return false;
  if (!isNonEmptyString(data.name, 120) || !isNonEmptyString(data.nameEn, 120)) return false;
  if (typeof data.slug !== 'string' || !/^[a-z0-9-]{1,160}$/.test(data.slug)) return false;
  if (!isNonEmptyString(data.description, 600)) return false;
  if (
    typeof data.image !== 'string' ||
    !isNonEmptyString(data.image, 500000) ||
    isForbiddenInlineImageUrl(data.image)
  ) {
    return false;
  }
  if (
    typeof data.order !== 'number' ||
    !Number.isInteger(data.order) ||
    data.order < 0 ||
    data.order > 1000
  ) {
    return false;
  }
  if ('icon' in data && (typeof data.icon !== 'string' || data.icon.length > 40)) return false;
  if ('visible' in data && typeof data.visible !== 'boolean') return false;
  if ('active' in data && typeof data.active !== 'boolean') return false;
  if ('deleted' in data && typeof data.deleted !== 'boolean') return false;
  return true;
}

export function inspectExistingShowroomIssues(
  data: Record<string, unknown> | undefined
): string[] {
  if (!data) return ['missing_doc'];
  const issues: string[] = [];

  const unknownKeys = getUnknownKeys(data, ALLOWED_SHOWROOM_KEYS);
  if (unknownKeys.length > 0) {
    issues.push(`unknown_keys:${unknownKeys.join(',')}`);
  }
  if (!hasCompleteSchema(data, REQUIRED_SHOWROOM_SCHEMA_KEYS)) {
    const missing = REQUIRED_SHOWROOM_SCHEMA_KEYS.filter((k) => !(k in data));
    issues.push(`missing_required:${missing.join(',')}`);
  }
  if (!hasValidTimestamp(data.createdAt)) issues.push('invalid_createdAt');
  if (typeof data.id !== 'string' || !/^[a-zA-Z0-9_-]{1,128}$/.test(data.id)) {
    issues.push('invalid_id');
  }
  if (!isNonEmptyString(data.name, 140)) issues.push('invalid_name');
  if (!isNonEmptyString(data.area, 100)) issues.push('invalid_area');
  if (!isNonEmptyString(data.address, 400)) issues.push('invalid_address');
  if (typeof data.phone !== 'string' || data.phone.length < 5 || data.phone.length > 40) {
    issues.push('invalid_phone');
  }
  if (!isNonEmptyString(data.openingHours, 160)) issues.push('invalid_openingHours');
  if (!isNonEmptyString(data.mapUrl, 1000)) issues.push('invalid_mapUrl');
  if (typeof data.lat !== 'number' || !Number.isFinite(data.lat) || data.lat < -90 || data.lat > 90) {
    issues.push('invalid_lat');
  }
  if (typeof data.lng !== 'number' || !Number.isFinite(data.lng) || data.lng < -180 || data.lng > 180) {
    issues.push('invalid_lng');
  }
  if (typeof data.isMain !== 'boolean') issues.push('invalid_isMain');

  for (const [key, maxLen] of SHOWROOM_OPTIONAL_STRING_BOUNDS) {
    if (key in data && (typeof data[key] !== 'string' || (data[key] as string).length > maxLen)) {
      issues.push(`invalid_${key}`);
    }
  }
  if ('images' in data) {
    if (!isBoundedStringArray(data.images, 6, 400000)) {
      issues.push('invalid_images');
    } else if ((data.images as string[]).some((u) => isForbiddenInlineImageUrl(u))) {
      issues.push('forbidden_inline_images');
    }
  }
  if (
    'available_categories' in data &&
    !isBoundedStringArray(data.available_categories, 30, 80)
  ) {
    issues.push('invalid_available_categories');
  }
  if (
    'available_products' in data &&
    !isBoundedStringArray(data.available_products, 200, 128)
  ) {
    issues.push('invalid_available_products');
  }
  if ('visible' in data && typeof data.visible !== 'boolean') issues.push('invalid_visible');
  if ('deleted' in data && typeof data.deleted !== 'boolean') issues.push('invalid_deleted');
  if (
    'display_order' in data &&
    (typeof data.display_order !== 'number' ||
      !Number.isInteger(data.display_order) ||
      data.display_order < 0 ||
      data.display_order > 1000)
  ) {
    issues.push('invalid_display_order');
  }
  if ('archivedAt' in data) {
    const val = data.archivedAt;
    if (!hasValidTimestamp(val) && (typeof val !== 'string' || val.length > 80)) {
      issues.push('invalid_archivedAt');
    }
  }

  return issues;
}

export function isExistingShowroomDocRuleReady(data: Record<string, unknown> | undefined): boolean {
  return inspectExistingShowroomIssues(data).length === 0;
}

export function isFirestoreSentinel(val: unknown): boolean {
  return Boolean(
    val &&
      typeof val === 'object' &&
      !Array.isArray(val) &&
      !('toMillis' in val) &&
      ('_methodName' in val || 'isEqual' in val)
  );
}

export function validateShowroomWriteForRules(params: {
  docId: string;
  payload: Record<string, unknown>;
  existingData?: Record<string, unknown>;
  isCreate: boolean;
  isFullReplace?: boolean;
}): string[] {
  const { docId, payload, existingData, isCreate, isFullReplace } = params;
  const issues: string[] = [];

  if (!/^[a-zA-Z0-9_-]{1,128}$/.test(docId)) {
    issues.push(`invalid_doc_id(${docId})`);
  }

  const merged: Record<string, unknown> =
    isCreate || isFullReplace
      ? { ...payload }
      : { ...(existingData || {}), ...payload };

  for (const key of Object.keys(payload)) {
    if (isFirestoreSentinel(payload[key])) {
      if (key === 'updatedAt' || key === 'createdAt') {
        merged[key] = { toMillis: () => Date.now() };
      } else {
        delete merged[key];
      }
    }
  }

  if (isCreate && !('createdAt' in merged)) {
    issues.push('missing_createdAt');
  }
  if (!('updatedAt' in merged)) {
    issues.push('missing_updatedAt');
  }

  if (!isCreate && existingData) {
    const existingValidId =
      typeof existingData.id === 'string' && /^[a-zA-Z0-9_-]{1,128}$/.test(existingData.id)
        ? existingData.id
        : docId;
    if (merged.id !== existingValidId) {
      issues.push(`id_mismatch(expected=${existingValidId},got=${String(merged.id)})`);
    }
  } else if (merged.id !== docId) {
    issues.push(`create_id_mismatch(docId=${docId},id=${String(merged.id)})`);
  }

  issues.push(...inspectExistingShowroomIssues(merged));
  return issues;
}

export function assertValidShowroomWritePreflight(
  params: {
    docId: string;
    payload: Record<string, unknown>;
    existingData?: Record<string, unknown>;
    isCreate: boolean;
    isFullReplace?: boolean;
  },
  preflightIssuesOut?: string[]
): void {
  const issues = validateShowroomWriteForRules(params);
  if (issues.length > 0) {
    if (preflightIssuesOut) {
      preflightIssuesOut.splice(0, preflightIssuesOut.length, ...issues);
    }
    throw new AdminAuthError(
      'validation/preflight-failed',
      `আউটলেটের কিছু ফিল্ড Firestore Security Rules-এর সাথে মিলছে না (${issues.slice(0, 4).join(', ')})। অনুগ্রহ করে ঘরগুলো যাচাই করে আবার চেষ্টা করুন।`
    );
  }
}

export function validateProductWriteForRules(params: {
  docId: string;
  payload: Record<string, unknown>;
  existingData?: Record<string, unknown>;
  isCreate: boolean;
  isFullReplace?: boolean;
}): string[] {
  const { docId, payload, existingData, isCreate, isFullReplace } = params;
  const issues: string[] = [];

  if (!/^[a-zA-Z0-9_-]{1,128}$/.test(docId)) {
    issues.push(`invalid_doc_id(${docId})`);
  }

  const merged: Record<string, unknown> =
    isCreate || isFullReplace
      ? { ...payload }
      : { ...(existingData || {}), ...payload };

  for (const key of Object.keys(payload)) {
    if (isFirestoreSentinel(payload[key])) {
      if (key === 'updatedAt' || key === 'createdAt') {
        merged[key] = { toMillis: () => Date.now() };
      } else {
        delete merged[key];
      }
    }
  }

  if (isCreate && !('createdAt' in merged)) {
    issues.push('missing_createdAt');
  }
  if (!('updatedAt' in merged)) {
    issues.push('missing_updatedAt');
  }

  if (!isCreate && existingData) {
    const existingValidId =
      typeof existingData.id === 'string' && /^[a-zA-Z0-9_-]{1,128}$/.test(existingData.id)
        ? existingData.id
        : docId;
    if (merged.id !== existingValidId) {
      issues.push(`id_mismatch(expected=${existingValidId},got=${String(merged.id)})`);
    }
  } else if (merged.id !== docId) {
    issues.push(`create_id_mismatch(docId=${docId},id=${String(merged.id)})`);
  }

  const schemaIssues = inspectExistingProductIssues(merged);
  issues.push(...schemaIssues);
  return issues;
}

export function assertValidProductWritePreflight(
  params: {
    docId: string;
    payload: Record<string, unknown>;
    existingData?: Record<string, unknown>;
    isCreate: boolean;
    isFullReplace?: boolean;
  },
  preflightIssuesOut?: string[]
): void {
  const issues = validateProductWriteForRules(params);
  if (issues.length > 0) {
    if (preflightIssuesOut) {
      preflightIssuesOut.splice(0, preflightIssuesOut.length, ...issues);
    }
    throw new AdminAuthError(
      'validation/preflight-failed',
      `পণ্যের কিছু ফিল্ড Firestore Security Rules-এর সাথে মিলছে না (${issues.slice(0, 4).join(', ')})। অনুগ্রহ করে ঘরগুলো যাচাই করে আবার চেষ্টা করুন।`
    );
  }
}

export function buildNormalizedProductPayload(params: {
  source: Product;
  allCategories: Category[];
  ingredientsList: string[];
  sizesList: string[];
  cleanImages: string[];
  existingData?: Record<string, unknown>;
  forFullSet?: boolean;
  actorUid?: string;
}): Record<string, unknown> {
  const {
    source,
    allCategories,
    ingredientsList,
    sizesList,
    cleanImages,
    existingData,
    forFullSet,
    actorUid,
  } = params;
  const preservedValidId =
    existingData &&
    typeof existingData.id === 'string' &&
    /^[a-zA-Z0-9_-]{1,128}$/.test(existingData.id)
      ? existingData.id
      : source.id;
  const nameBn =
    String(source.name || source.nameBn || source.nameEn || 'পণ্য').trim().slice(0, 160) || 'পণ্য';
  const nameEn =
    String(source.nameEn || source.name_en || nameBn).trim().slice(0, 160) || nameBn;
  const resolvedCategorySlug = toSlug(
    String(source.category || allCategories[0]?.slug || 'custom-cake').trim()
  );
  const catObj = allCategories.find((c) => c.slug === resolvedCategorySlug);
  const catText = catObj ? getCategoryText(catObj) : null;
  const slug = toSlug(String(source.slug || '').trim() || nameEn || nameBn);
  const trimmedUnit = typeof source.unit === 'string' ? source.unit.trim() : '';
  const trimmedPriceUnit = typeof source.priceUnit === 'string' ? source.priceUnit.trim() : '';
  const resolvedUnit = (trimmedUnit || trimmedPriceUnit || 'Piece').slice(0, 60) || 'Piece';
  const shortDescEn = String(source.shortDescriptionEn ?? source.short_description_en ?? '')
    .trim()
    .slice(0, 300);
  const shortDescBn = (String(source.shortDescription || '').trim() || shortDescEn || nameBn).slice(
    0,
    300
  );
  const fullDescEn = String(source.descriptionEn ?? source.description_en ?? shortDescEn)
    .trim()
    .slice(0, 4000);
  const fullDescBn = (
    String(source.description || '').trim() ||
    shortDescBn ||
    fullDescEn ||
    nameBn
  ).slice(0, 4000);
  const rawPrice = Number(source.price);
  const numericPrice = Number.isFinite(rawPrice)
    ? Math.min(1000000, Math.max(0, rawPrice))
    : 0;
  const rawDisplayOrder = Number(source.display_order);
  const safeDisplayOrder = Number.isFinite(rawDisplayOrder)
    ? Math.min(10000, Math.max(0, Math.round(rawDisplayOrder)))
    : 1;
  const safeAvailability: ProductAvailability = VALID_AVAILABILITIES.has(source.availability)
    ? source.availability
    : 'In Showroom';
  const primaryImg = cleanImages[0] ?? '';
  const resolvedImageKey = primaryImg
    ? extractR2ImageKey(primaryImg) ||
      (typeof source.imageKey === 'string' &&
      source.imageKey.trim() &&
      source.imageKey.trim() !== 'no-photo'
        ? source.imageKey.trim().slice(0, 320)
        : '')
    : source.imageKey === 'no-photo'
    ? 'no-photo'
    : '';

  const payload: Record<string, unknown> = {
    id: preservedValidId,
    name: nameBn,
    nameBn,
    nameEn,
    name_bn: nameBn,
    name_en: nameEn,
    slug,
    category: resolvedCategorySlug,
    categoryName: (
      String(source.categoryName || '').trim() ||
      catText?.nameBn ||
      resolvedCategorySlug
    )
      .trim()
      .slice(0, 120),
    categoryNameEn: String(source.categoryNameEn || catText?.nameEn || '')
      .trim()
      .slice(0, 120),
    productType: (String(source.productType || '').trim() || 'Bakery & Sweets').slice(0, 120),
    price: numericPrice,
    priceUnit: resolvedUnit,
    unit: resolvedUnit,
    shortDescription: shortDescBn,
    shortDescriptionEn: shortDescEn,
    short_description_bn: shortDescBn,
    short_description_en: shortDescEn,
    description: fullDescBn,
    descriptionEn: fullDescEn,
    description_bn: fullDescBn,
    description_en: fullDescEn,
    image: primaryImg,
    imageUrl: primaryImg,
    imageKey: resolvedImageKey,
    images: cleanImages,
    ingredients: ingredientsList
      .map((s) => String(s).trim().slice(0, 120))
      .filter(Boolean)
      .slice(0, 25),
    sizes: sizesList
      .map((s) => String(s).trim().slice(0, 80))
      .filter(Boolean)
      .slice(0, 10),
    weight: String(source.weight || '').trim().slice(0, 80),
    occasions: (Array.isArray(source.occasions) ? source.occasions : [])
      .map((o) => String(o).trim().slice(0, 80))
      .filter(Boolean)
      .slice(0, 15),
    showrooms: (Array.isArray(source.showrooms) ? source.showrooms : [])
      .map((sid) => String(sid).trim().slice(0, 128))
      .filter((sid) => Boolean(sid) && !CONFIRMED_DEMO_SHOWROOM_IDS.has(sid))
      .slice(0, 20),
    availability: safeAvailability,
    importantNotes: String(source.importantNotes || '').trim().slice(0, 800),
    featured: Boolean(source.featured),
    popular: Boolean(source.popular),
    visible: source.visible !== false,
    active: source.active !== false,
    isActive: source.isActive !== false,
    deleted: Boolean(source.deleted),
    display_order: safeDisplayOrder,
    status: source.deleted ? 'archived' : source.visible === false ? 'draft' : 'published',
    updatedAt: serverTimestamp(),
  };

  if (source.masterKey) {
    payload.masterKey = String(source.masterKey).slice(0, 240);
  }

  const categorySlugValue =
    resolvedCategorySlug ||
    (typeof source.categorySlug === 'string' && source.categorySlug.trim()
      ? source.categorySlug.trim().slice(0, 160)
      : typeof existingData?.categorySlug === 'string' && existingData.categorySlug.trim()
      ? existingData.categorySlug.trim().slice(0, 160)
      : '');
  if (categorySlugValue) {
    payload.categorySlug = categorySlugValue;
  }

  const preserveIngredientsBn =
    typeof source.ingredients_bn === 'string' && source.ingredients_bn.trim()
      ? source.ingredients_bn.trim().slice(0, 600)
      : typeof existingData?.ingredients_bn === 'string' && existingData.ingredients_bn.trim()
      ? existingData.ingredients_bn.trim().slice(0, 600)
      : '';
  if (preserveIngredientsBn) {
    payload.ingredients_bn = preserveIngredientsBn;
  }

  const preserveIngredientsEn =
    typeof source.ingredients_en === 'string' && source.ingredients_en.trim()
      ? source.ingredients_en.trim().slice(0, 600)
      : typeof existingData?.ingredients_en === 'string' && existingData.ingredients_en.trim()
      ? existingData.ingredients_en.trim().slice(0, 600)
      : '';
  if (preserveIngredientsEn) {
    payload.ingredients_en = preserveIngredientsEn;
  }

  const rawRating =
    typeof source.rating === 'number'
      ? source.rating
      : typeof existingData?.rating === 'number'
      ? existingData.rating
      : NaN;
  if (Number.isFinite(rawRating) && rawRating >= 0 && rawRating <= 5) {
    payload.rating = rawRating;
  }

  if (
    typeof source.stock === 'number' &&
    Number.isInteger(source.stock) &&
    source.stock >= 0 &&
    source.stock <= 1000000
  ) {
    payload.stock = source.stock;
  } else if (source.stock === undefined && !forFullSet && existingData && 'stock' in existingData) {
    payload.stock = deleteField();
  } else if (
    forFullSet &&
    typeof existingData?.stock === 'number' &&
    Number.isInteger(existingData.stock) &&
    existingData.stock >= 0 &&
    existingData.stock <= 1000000
  ) {
    payload.stock = existingData.stock;
  }

  if (typeof source.sku === 'string') {
    const trimmedSku = source.sku.trim().slice(0, 80);
    if (trimmedSku) {
      payload.sku = trimmedSku;
    } else if (!forFullSet && existingData && 'sku' in existingData) {
      payload.sku = deleteField();
    }
  } else if (typeof existingData?.sku === 'string' && existingData.sku.trim()) {
    payload.sku = existingData.sku.trim().slice(0, 80);
  }

  const preserveSeoTitle =
    typeof source.seoTitle === 'string' && source.seoTitle.trim()
      ? source.seoTitle.trim().slice(0, 200)
      : typeof existingData?.seoTitle === 'string' && existingData.seoTitle.trim()
      ? existingData.seoTitle.trim().slice(0, 200)
      : '';
  if (preserveSeoTitle) {
    payload.seoTitle = preserveSeoTitle;
  }

  const preserveSeoDesc =
    typeof source.seoDescription === 'string' && source.seoDescription.trim()
      ? source.seoDescription.trim().slice(0, 400)
      : typeof existingData?.seoDescription === 'string' && existingData.seoDescription.trim()
      ? existingData.seoDescription.trim().slice(0, 400)
      : '';
  if (preserveSeoDesc) {
    payload.seoDescription = preserveSeoDesc;
  }

  const candidateSeoImg =
    typeof source.seoImage === 'string' &&
    source.seoImage.trim() &&
    !isForbiddenInlineImageUrl(source.seoImage)
      ? source.seoImage.trim()
      : typeof existingData?.seoImage === 'string' &&
        existingData.seoImage.trim() &&
        !isForbiddenInlineImageUrl(existingData.seoImage)
      ? existingData.seoImage.trim()
      : '';
  if (candidateSeoImg && candidateSeoImg.length <= 400000) {
    payload.seoImage = candidateSeoImg;
  }

  if (
    source.deleted &&
    existingData &&
    'archivedAt' in existingData &&
    existingData.archivedAt !== undefined
  ) {
    payload.archivedAt = existingData.archivedAt;
  }

  const hasValidOldPrice =
    typeof source.old_price === 'number' &&
    Number.isFinite(source.old_price) &&
    source.old_price > 0;
  if (hasValidOldPrice) {
    payload.old_price = Math.min(1000000, Math.max(0, Number(source.old_price)));
  } else if (!forFullSet && existingData && 'old_price' in existingData) {
    payload.old_price = deleteField();
  }

  const trimmedDiscount = source.discount?.trim() ?? '';
  if (trimmedDiscount) {
    payload.discount = trimmedDiscount.slice(0, 60);
  } else if (!forFullSet && existingData && 'discount' in existingData) {
    payload.discount = '';
  }

  const trimmedPriceLabel = source.price_label?.trim() ?? '';
  if (trimmedPriceLabel) {
    payload.price_label = trimmedPriceLabel.slice(0, 80);
  } else if (!forFullSet && existingData && 'price_label' in existingData) {
    payload.price_label = '';
  }

  const rawExistingCreatedBy = existingData?.createdBy;
  const existingCreatedBy =
    typeof rawExistingCreatedBy === 'string' &&
    rawExistingCreatedBy.trim().length > 0 &&
    rawExistingCreatedBy.length <= 254
      ? rawExistingCreatedBy
      : typeof source.createdBy === 'string' && source.createdBy.trim()
      ? source.createdBy.trim().slice(0, 254)
      : '';
  if (existingCreatedBy) {
    payload.createdBy = existingCreatedBy;
  } else if (actorUid) {
    payload.createdBy = actorUid.slice(0, 254);
  }

  if (actorUid) {
    payload.updatedBy = actorUid.slice(0, 254);
  } else if (typeof existingData?.updatedBy === 'string' && existingData.updatedBy.trim()) {
    payload.updatedBy = existingData.updatedBy.trim().slice(0, 254);
  }

  if (!forFullSet && existingData) {
    for (const badKey of getInvalidOptionalProductFieldsToDelete(existingData)) {
      if (!(badKey in payload)) {
        payload[badKey] = deleteField();
      }
    }
  }

  return payload;
}

export function buildPartialProductUpdatePayload(params: {
  draft: Product;
  original: Product | null;
  allCategories: Category[];
  existingData: Record<string, unknown>;
  ingredientsList: string[];
  sizesList: string[];
  cleanImages: string[];
  actorUid: string;
}): Record<string, unknown> {
  const {
    draft,
    original,
    allCategories,
    existingData,
    ingredientsList,
    sizesList,
    cleanImages,
    actorUid,
  } = params;
  const fullNormalized = buildNormalizedProductPayload({
    source: draft,
    allCategories,
    ingredientsList,
    sizesList,
    cleanImages,
    existingData,
    forFullSet: false,
    actorUid,
  });

  const updatePayload: Record<string, unknown> = {
    updatedBy: actorUid.slice(0, 254),
    updatedAt: serverTimestamp(),
  };

  const trimStr = (v: unknown) => (typeof v === 'string' ? v.trim() : '');
  const sameList = (a: unknown, b: unknown) => {
    const listA = Array.isArray(a) ? a.map((x) => String(x).trim()).filter(Boolean) : [];
    const listB = Array.isArray(b) ? b.map((x) => String(x).trim()).filter(Boolean) : [];
    return listA.length === listB.length && listA.every((item, idx) => item === listB[idx]);
  };

  if (!original) {
    Object.assign(updatePayload, fullNormalized);
    delete updatePayload.id;
    delete updatePayload.createdBy;
    delete updatePayload.createdAt;
  } else {
    if (trimStr(draft.name) !== trimStr(original.name)) {
      updatePayload.name = fullNormalized.name;
      updatePayload.nameBn = fullNormalized.nameBn;
      updatePayload.name_bn = fullNormalized.name_bn;
    }
    if (trimStr(draft.nameEn) !== trimStr(original.nameEn)) {
      updatePayload.nameEn = fullNormalized.nameEn;
      updatePayload.name_en = fullNormalized.name_en;
    }
    if (trimStr(draft.slug) !== trimStr(original.slug)) {
      updatePayload.slug = fullNormalized.slug;
    }
    if (trimStr(draft.category) !== trimStr(original.category)) {
      updatePayload.category = fullNormalized.category;
      updatePayload.categorySlug = fullNormalized.categorySlug ?? fullNormalized.category;
      updatePayload.categoryName = fullNormalized.categoryName;
      updatePayload.categoryNameEn = fullNormalized.categoryNameEn;
    } else {
      if (trimStr(draft.categoryName) !== trimStr(original.categoryName)) {
        updatePayload.categoryName = fullNormalized.categoryName;
      }
      if (trimStr(draft.categoryNameEn) !== trimStr(original.categoryNameEn)) {
        updatePayload.categoryNameEn = fullNormalized.categoryNameEn;
      }
    }
    if (trimStr(draft.productType) !== trimStr(original.productType)) {
      updatePayload.productType = fullNormalized.productType;
    }
    const origPrice = Number(original.price) || 0;
    const draftPrice = Number(draft.price) || 0;
    if (draftPrice !== origPrice) {
      updatePayload.price = fullNormalized.price;
    }
    const origOldPrice =
      typeof original.old_price === 'number' &&
      Number.isFinite(original.old_price) &&
      original.old_price > 0
        ? original.old_price
        : undefined;
    const draftOldPrice =
      typeof draft.old_price === 'number' && Number.isFinite(draft.old_price) && draft.old_price > 0
        ? draft.old_price
        : undefined;
    if (draftOldPrice !== origOldPrice) {
      updatePayload.old_price = draftOldPrice !== undefined ? fullNormalized.old_price : deleteField();
    }
    if (trimStr(draft.discount) !== trimStr(original.discount)) {
      updatePayload.discount = trimStr(draft.discount).slice(0, 60);
    }
    if (trimStr(draft.price_label) !== trimStr(original.price_label)) {
      updatePayload.price_label = trimStr(draft.price_label).slice(0, 80);
    }
    const origUnit = trimStr(original.unit) || trimStr(original.priceUnit);
    const draftUnit = trimStr(draft.unit) || trimStr(draft.priceUnit);
    if (draftUnit !== origUnit) {
      updatePayload.priceUnit = fullNormalized.priceUnit;
      updatePayload.unit = fullNormalized.unit;
    }
    if (trimStr(draft.shortDescription) !== trimStr(original.shortDescription)) {
      updatePayload.shortDescription = fullNormalized.shortDescription;
      updatePayload.short_description_bn = fullNormalized.short_description_bn;
    }
    if (trimStr(draft.shortDescriptionEn) !== trimStr(original.shortDescriptionEn)) {
      updatePayload.shortDescriptionEn = fullNormalized.shortDescriptionEn;
      updatePayload.short_description_en = fullNormalized.short_description_en;
    }
    if (trimStr(draft.description) !== trimStr(original.description)) {
      updatePayload.description = fullNormalized.description;
      updatePayload.description_bn = fullNormalized.description_bn;
    }
    if (trimStr(draft.descriptionEn) !== trimStr(original.descriptionEn)) {
      updatePayload.descriptionEn = fullNormalized.descriptionEn;
      updatePayload.description_en = fullNormalized.description_en;
    }
    const origCleanImages = sanitizeStoredImageUrls(
      Array.isArray(original.images) && original.images.length > 0
        ? original.images
        : original.imageUrl || original.image
        ? [original.imageUrl || original.image]
        : []
    );
    if (
      !sameList(cleanImages, origCleanImages) ||
      trimStr(draft.image) !== trimStr(original.image) ||
      trimStr(draft.imageUrl) !== trimStr(original.imageUrl) ||
      trimStr(draft.imageKey) !== trimStr(original.imageKey)
    ) {
      updatePayload.image = fullNormalized.image;
      updatePayload.imageUrl = fullNormalized.imageUrl;
      updatePayload.imageKey = fullNormalized.imageKey;
      updatePayload.images = fullNormalized.images;
    }
    const origIngredients = Array.isArray(original.ingredients) ? original.ingredients : [];
    if (!sameList(ingredientsList, origIngredients)) {
      updatePayload.ingredients = fullNormalized.ingredients;
    }
    const origSizes = Array.isArray(original.sizes) ? original.sizes : [];
    if (!sameList(sizesList, origSizes)) {
      updatePayload.sizes = fullNormalized.sizes;
    }
    if (trimStr(draft.weight) !== trimStr(original.weight)) {
      updatePayload.weight = fullNormalized.weight;
    }
    if (!sameList(draft.occasions, original.occasions)) {
      updatePayload.occasions = fullNormalized.occasions;
    }
    if (!sameList(draft.showrooms, original.showrooms)) {
      updatePayload.showrooms = fullNormalized.showrooms;
    }
    if (draft.availability !== original.availability) {
      updatePayload.availability = fullNormalized.availability;
    }
    if (trimStr(draft.sku) !== trimStr(original.sku)) {
      updatePayload.sku = trimStr(draft.sku) ? fullNormalized.sku : deleteField();
    }
    const origStock =
      typeof original.stock === 'number' && Number.isInteger(original.stock)
        ? original.stock
        : undefined;
    const draftStock =
      typeof draft.stock === 'number' && Number.isInteger(draft.stock) ? draft.stock : undefined;
    if (draftStock !== origStock) {
      updatePayload.stock = draftStock !== undefined ? fullNormalized.stock : deleteField();
    }
    if (trimStr(draft.importantNotes) !== trimStr(original.importantNotes)) {
      updatePayload.importantNotes = fullNormalized.importantNotes;
    }
    if (Boolean(draft.featured) !== Boolean(original.featured)) {
      updatePayload.featured = fullNormalized.featured;
    }
    if (Boolean(draft.popular) !== Boolean(original.popular)) {
      updatePayload.popular = fullNormalized.popular;
    }
    if ((draft.visible !== false) !== (original.visible !== false)) {
      updatePayload.visible = fullNormalized.visible;
      updatePayload.status = fullNormalized.status;
    }
    if (Boolean(draft.deleted) !== Boolean(original.deleted)) {
      updatePayload.deleted = fullNormalized.deleted;
      updatePayload.status = fullNormalized.status;
    }
    const rawOrigOrder = Number(original.display_order);
    const origOrder = Math.min(
      10000,
      Math.max(0, Math.round(Number.isFinite(rawOrigOrder) ? rawOrigOrder : 1))
    );
    const rawDraftOrder = Number(draft.display_order);
    const draftOrder = Math.min(
      10000,
      Math.max(0, Math.round(Number.isFinite(rawDraftOrder) ? rawDraftOrder : 1))
    );
    if (draftOrder !== origOrder) {
      updatePayload.display_order = fullNormalized.display_order;
    }
  }

  const existingIssues = inspectExistingProductIssues(existingData);
  if (existingIssues.length > 0) {
    for (const reqKey of REQUIRED_PRODUCT_SCHEMA_KEYS) {
      if (!(reqKey in existingData) || existingIssues.includes(`invalid_${reqKey}`)) {
        if (reqKey in fullNormalized) {
          updatePayload[reqKey] = fullNormalized[reqKey];
        }
      }
    }
    if (
      !('id' in existingData) ||
      typeof existingData.id !== 'string' ||
      !/^[a-zA-Z0-9_-]{1,128}$/.test(existingData.id)
    ) {
      updatePayload.id = fullNormalized.id;
    }
    for (const badKey of getInvalidOptionalProductFieldsToDelete(existingData)) {
      if (!(badKey in updatePayload)) {
        updatePayload[badKey] = badKey in fullNormalized ? fullNormalized[badKey] : deleteField();
      }
    }
    if (
      existingIssues.includes('invalid_images') ||
      existingIssues.includes('forbidden_inline_images')
    ) {
      updatePayload.images = fullNormalized.images;
    }
    for (const arrKey of ['ingredients', 'sizes', 'occasions', 'showrooms'] as const) {
      if (existingIssues.includes(`invalid_${arrKey}`)) {
        updatePayload[arrKey] = fullNormalized[arrKey];
      }
    }
    for (const unknownKey of getUnknownKeys(existingData, ALLOWED_PRODUCT_KEYS)) {
      updatePayload[unknownKey] = deleteField();
    }
  }

  if (!hasValidTimestamp(existingData.createdAt)) {
    updatePayload.createdAt = serverTimestamp();
  }

  return updatePayload;
}
