import { describe, expect, it } from 'bun:test';
import {
  matchImageFilenameToProducts,
  normalizeImageMatchText,
  stripStopTokens,
  validateBulkProductImageFile,
} from '../src/lib/productImageMatcher';
import type { Product } from '../src/types';

type MatchableProduct = Pick<
  Product,
  'id' | 'slug' | 'name' | 'nameBn' | 'nameEn' | 'name_bn' | 'name_en' | 'deleted'
>;

const SAMPLE_PRODUCTS: MatchableProduct[] = [
  {
    id: 'pm-chicken-burger-piece',
    slug: 'chicken-burger-piece',
    name: 'চিকেন বার্গার',
    nameBn: 'চিকেন বার্গার',
    nameEn: 'Chicken Burger',
    name_bn: 'চিকেন বার্গার',
    name_en: 'Chicken Burger',
    deleted: false,
  },
  {
    id: 'pm-chicken-cheese-burger',
    slug: 'chicken-cheese-burger',
    name: 'চিকেন চিজ বার্গার',
    nameBn: 'চিকেন চিজ বার্গার',
    nameEn: 'Chicken Cheese Burger',
    name_bn: 'চিকেন চিজ বার্গার',
    name_en: 'Chicken Cheese Burger',
    deleted: false,
  },
  {
    id: 'pm-cherry-sendwich',
    slug: 'cherry-sendwich',
    name: 'চেরি স্যান্ডউইচ',
    nameBn: 'চেরি স্যান্ডউইচ',
    nameEn: 'Cherry Sendwich',
    name_bn: 'চেরি স্যান্ডউইচ',
    name_en: 'Cherry Sendwich',
    deleted: false,
  },
  {
    id: 'pm-kacha-golla',
    slug: 'kacha-golla',
    name: 'কাঁচা গোল্লা',
    nameBn: 'কাঁচা গোল্লা',
    nameEn: 'Kacha Golla',
    name_bn: 'কাঁচা গোল্লা',
    name_en: 'Kacha Golla',
    deleted: false,
  },
  {
    id: 'pm-deleted-cake',
    slug: 'chocolate-cake',
    name: 'চকলেট কেক',
    nameBn: 'চকলেট কেক',
    nameEn: 'Chocolate Cake',
    name_bn: 'চকলেট কেক',
    name_en: 'Chocolate Cake',
    deleted: true,
  },
];

describe('productImageMatcher', () => {
  it('normalizes filenames, extensions, hyphens, underscores, and Unicode NFC', () => {
    expect(normalizeImageMatchText('CHICKEN-BURGER.JPG')).toBe('chicken burger');
    expect(normalizeImageMatchText('pm_cherry_sendwich.webp')).toBe('pm cherry sendwich');
    expect(stripStopTokens('pm chicken burger piece')).toBe('chicken burger');
  });

  it('matches exact slug, case difference, spaces, and underscores cleanly', () => {
    const byHyphen = matchImageFilenameToProducts('chicken-burger.jpg', SAMPLE_PRODUCTS);
    expect(byHyphen.status).toBe('matched');
    expect(byHyphen.confidence).toBe('exact');
    expect(byHyphen.matchedProductId).toBe('pm-chicken-burger-piece');

    const byUpper = matchImageFilenameToProducts('CHICKEN-BURGER.JPG', SAMPLE_PRODUCTS);
    expect(byUpper.status).toBe('matched');
    expect(byUpper.matchedProductId).toBe('pm-chicken-burger-piece');

    const bySpaces = matchImageFilenameToProducts('Chicken Burger.png', SAMPLE_PRODUCTS);
    expect(bySpaces.status).toBe('matched');
    expect(bySpaces.matchedProductId).toBe('pm-chicken-burger-piece');

    const byIdPrefix = matchImageFilenameToProducts('pm_cherry_sendwich.webp', SAMPLE_PRODUCTS);
    expect(byIdPrefix.status).toBe('matched');
    expect(byIdPrefix.matchedProductId).toBe('pm-cherry-sendwich');
  });

  it('matches Bengali product filenames exactly', () => {
    const res = matchImageFilenameToProducts('চিকেন বার্গার.jpg', SAMPLE_PRODUCTS);
    expect(res.status).toBe('matched');
    expect(res.confidence).toBe('exact');
    expect(res.matchedProductId).toBe('pm-chicken-burger-piece');
  });

  it('flags ambiguous filenames as possible match and NEVER silently assigns a product', () => {
    const res = matchImageFilenameToProducts('chicken-special-burger.jpg', SAMPLE_PRODUCTS);
    expect(res.status).toBe('ambiguous');
    expect(res.statusLabel).toBe('Possible match — please confirm');
    expect(res.matchedProductId).toBe(null);
    expect(res.candidates.length >= 2).toBe(true);
  });

  it('flags duplicate exact normalized names as ambiguous without silent auto-assignment', () => {
    const dupCatalog: MatchableProduct[] = [
      ...SAMPLE_PRODUCTS,
      {
        id: 'pm-kacha-golla-box',
        slug: 'kacha-golla-box',
        name: 'কাঁচা গোল্লা',
        nameBn: 'কাঁচা গোল্লা',
        nameEn: 'Kacha Golla',
        deleted: false,
      },
    ];
    const res = matchImageFilenameToProducts('kacha-golla.png', dupCatalog);
    expect(res.status).toBe('ambiguous');
    expect(res.statusLabel).toBe('Possible match — please confirm');
    expect(res.matchedProductId).toBe(null);
    expect(res.candidates.length).toBe(2);
  });

  it('marks completely unknown filenames as unmatched and skips deleted products', () => {
    const unknown = matchImageFilenameToProducts('random-photo-12345.jpg', SAMPLE_PRODUCTS);
    expect(unknown.status).toBe('unmatched');
    expect(unknown.matchedProductId).toBe(null);

    const deletedTarget = matchImageFilenameToProducts('chocolate-cake.jpg', SAMPLE_PRODUCTS);
    expect(deletedTarget.status).toBe('unmatched');
    expect(deletedTarget.matchedProductId).toBe(null);
  });

  it('validates allowed image formats and 5 MB max file size', () => {
    expect(
      validateBulkProductImageFile({
        name: 'chicken-burger.jpg',
        type: 'image/jpeg',
        size: 120_000,
      })
    ).toBe(null);

    expect(
      validateBulkProductImageFile({
        name: 'kacha-golla.webp',
        type: 'image/webp',
        size: 500_000,
      })
    ).toBe(null);

    expect(
      Boolean(
        validateBulkProductImageFile({
          name: 'menu.pdf',
          type: 'application/pdf',
          size: 100_000,
        })
      )
    ).toBe(true);

    expect(
      Boolean(
        validateBulkProductImageFile({
          name: 'huge.png',
          type: 'image/png',
          size: 6 * 1024 * 1024,
        })
      )
    ).toBe(true);

    expect(
      Boolean(
        validateBulkProductImageFile({
          name: 'empty.jpg',
          type: 'image/jpeg',
          size: 0,
        })
      )
    ).toBe(true);
  });
});
