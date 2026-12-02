import type { Product } from '../types';

export type ImageMatchStatus =
  | 'matched'
  | 'ambiguous'
  | 'unmatched'
  | 'invalid';

export interface ProductMatchCandidate {
  productId: string;
  nameEn: string;
  nameBn: string;
  slug: string;
  score: number;
  matchReason: string;
}

export interface ProductImageMatchResult {
  fileName: string;
  normalizedBase: string;
  status: ImageMatchStatus;
  confidence: 'exact' | 'high' | 'possible' | 'none';
  matchedProductId: string | null;
  candidates: ProductMatchCandidate[];
  statusLabel: string;
  error?: string;
}

const ALLOWED_BULK_IMAGE_EXTENSIONS = new Set(['jpg', 'jpeg', 'png', 'webp']);
const ALLOWED_BULK_IMAGE_MIME_TYPES = new Set([
  'image/jpeg',
  'image/jpg',
  'image/png',
  'image/webp',
]);
const MAX_BULK_IMAGE_BYTES = 5 * 1024 * 1024; // 5 MB

/**
 * Normalizes a filename or product label for safe matching:
 * - Strips file extension if present
 * - Lowercases Latin characters (preserves Bengali Unicode letters & combining marks)
 * - Converts underscores, hyphens, and punctuation into single spaces
 * - Trims leading/trailing whitespace
 */
export function normalizeImageMatchText(raw: string): string {
  if (!raw || typeof raw !== 'string') return '';
  const withoutExt = raw.replace(/\.(jpg|jpeg|png|webp|gif|bmp|svg|avif)$/i, '');
  return withoutExt
    .normalize('NFC')
    .toLowerCase()
    .replace(/[_-]+/g, ' ')
    .replace(/[^\p{L}\p{M}\p{N}\s]/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

export function stripStopTokens(normalized: string): string {
  return normalized
    .replace(/^pm\s+/i, '')
    .replace(/\b(piece|pcs|kg|box|pack|regular|large|small|photo|img|image|final|edit)\b/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

export function validateBulkProductImageFile(file: {
  name: string;
  type?: string;
  size: number;
}): string | null {
  const name = (file.name || '').trim();
  const ext = name.includes('.') ? name.split('.').pop()?.toLowerCase() || '' : '';
  if (!ALLOWED_BULK_IMAGE_EXTENSIONS.has(ext)) {
    return `অসমর্থিত ফাইল "${name}"। শুধুমাত্র JPG, JPEG, PNG বা WEBP ছবি অনুমোদিত।`;
  }
  const mime = (file.type || '').trim().toLowerCase();
  if (mime && !ALLOWED_BULK_IMAGE_MIME_TYPES.has(mime)) {
    return `অবৈধ MIME টাইপ (${mime}) ফাইল "${name}"।`;
  }
  if (!Number.isFinite(file.size) || file.size <= 0) {
    return `ফাইল "${name}" খালি বা ক্ষতিগ্রস্ত।`;
  }
  if (file.size > MAX_BULK_IMAGE_BYTES) {
    return `ফাইল "${name}" ৫ এমবি-এর বেশি (${(file.size / (1024 * 1024)).toFixed(1)} MB)।`;
  }
  return null;
}

export function matchImageFilenameToProducts(
  fileName: string,
  products: Pick<
    Product,
    'id' | 'slug' | 'name' | 'nameBn' | 'nameEn' | 'name_bn' | 'name_en' | 'deleted'
  >[]
): ProductImageMatchResult {
  const normalizedBase = normalizeImageMatchText(fileName);
  const compactBase = normalizedBase.replace(/\s+/g, '');
  const strippedBase = stripStopTokens(normalizedBase);

  if (!normalizedBase) {
    return {
      fileName,
      normalizedBase: '',
      status: 'unmatched',
      confidence: 'none',
      matchedProductId: null,
      candidates: [],
      statusLabel: 'Unmatched — select product manually',
    };
  }

  const activeProducts = products.filter((p) => !p.deleted);
  const exactMatches: ProductMatchCandidate[] = [];
  const nearMatches: ProductMatchCandidate[] = [];

  for (const prod of activeProducts) {
    const idNorm = normalizeImageMatchText(prod.id);
    const slugNorm = normalizeImageMatchText(prod.slug || '');
    const nameEn = (prod.nameEn || prod.name_en || '').trim();
    const nameBn = (prod.nameBn || prod.name_bn || prod.name || '').trim();
    const enNorm = normalizeImageMatchText(nameEn);
    const bnNorm = normalizeImageMatchText(nameBn);

    const exactCandidates: Array<{ val: string; reason: string }> = [
      { val: idNorm, reason: 'Product ID' },
      { val: slugNorm, reason: 'Product slug' },
      { val: enNorm, reason: 'English name' },
      { val: bnNorm, reason: 'Bengali name' },
    ];

    let exactReason = '';
    for (const c of exactCandidates) {
      if (!c.val) continue;
      if (
        c.val === normalizedBase ||
        c.val.replace(/\s+/g, '') === compactBase ||
        (strippedBase && stripStopTokens(c.val) === strippedBase)
      ) {
        exactReason = c.reason;
        break;
      }
    }

    if (exactReason) {
      exactMatches.push({
        productId: prod.id,
        nameEn: nameEn || nameBn || prod.id,
        nameBn,
        slug: prod.slug || prod.id,
        score: 100,
        matchReason: exactReason,
      });
      continue;
    }

    // Token / partial containment similarity (conservative to avoid silent wrong matches)
    const fileTokens = (strippedBase || normalizedBase).split(' ').filter((t) => t.length >= 2);
    const enTokens = stripStopTokens(enNorm).split(' ').filter((t) => t.length >= 2);
    const bnTokens = bnNorm.split(' ').filter((t) => t.length >= 2);

    const matchCountEn =
      enTokens.length > 0
        ? fileTokens.filter((ft) => enTokens.some((pt) => pt === ft || pt.startsWith(ft) || ft.startsWith(pt))).length
        : 0;
    const matchCountBn =
      bnTokens.length > 0
        ? fileTokens.filter((ft) => bnTokens.some((pt) => pt === ft)).length
        : 0;

    const bestOverlap = Math.max(matchCountEn, matchCountBn);
    const targetTokenCount = matchCountBn > matchCountEn ? bnTokens.length : enTokens.length;

    const substringMatch =
      (enNorm.length >= 4 && (normalizedBase.includes(enNorm) || enNorm.includes(normalizedBase))) ||
      (bnNorm.length >= 3 && (normalizedBase.includes(bnNorm) || bnNorm.includes(normalizedBase)));

    if (substringMatch || (bestOverlap > 0 && bestOverlap >= Math.min(2, fileTokens.length))) {
      const ratio = targetTokenCount > 0 ? bestOverlap / targetTokenCount : 0.5;
      const score = Math.round(55 + ratio * 35 + (substringMatch ? 10 : 0));
      nearMatches.push({
        productId: prod.id,
        nameEn: nameEn || nameBn || prod.id,
        nameBn,
        slug: prod.slug || prod.id,
        score: Math.min(95, score),
        matchReason: substringMatch ? 'Name similarity' : 'Token overlap',
      });
    }
  }

  // Exact unique match -> safe automatic selection (ready for user review/upload)
  if (exactMatches.length === 1) {
    return {
      fileName,
      normalizedBase,
      status: 'matched',
      confidence: 'exact',
      matchedProductId: exactMatches[0].productId,
      candidates: exactMatches,
      statusLabel: `Exact match (${exactMatches[0].matchReason})`,
    };
  }

  // Multiple exact matches (e.g., two products share normalized name) -> ambiguous, NEVER silently assign!
  if (exactMatches.length > 1) {
    return {
      fileName,
      normalizedBase,
      status: 'ambiguous',
      confidence: 'possible',
      matchedProductId: null,
      candidates: exactMatches.slice(0, 8),
      statusLabel: 'Possible match — please confirm',
    };
  }

  // Near matches -> ALWAYS ambiguous if more than 1 candidate or below exact certainty
  nearMatches.sort((a, b) => b.score - a.score);
  if (nearMatches.length > 0) {
    return {
      fileName,
      normalizedBase,
      status: 'ambiguous',
      confidence: 'possible',
      matchedProductId: null,
      candidates: nearMatches.slice(0, 8),
      statusLabel: 'Possible match — please confirm',
    };
  }

  return {
    fileName,
    normalizedBase,
    status: 'unmatched',
    confidence: 'none',
    matchedProductId: null,
    candidates: [],
    statusLabel: 'Unmatched — select product manually',
  };
}
