import { describe, expect, it } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  buildIdempotentD1Sql,
  reconcileBackupBundle,
  type FirestoreBackupBundle,
} from '../scripts/migrate-firestore-to-d1';
import {
  createSignedSessionToken,
  deleteAiKnowledgeD1,
  deleteHeroBannerD1,
  deleteOccasionD1,
  deleteOutletD1,
  getActiveStaffFromD1,
  hashPasswordPbkdf2,
  queryProductsD1,
  upsertAiKnowledgeD1,
  upsertHeroBannerD1,
  upsertOccasionD1,
  upsertOutletD1,
  upsertProductD1,
  verifyPasswordPbkdf2,
  verifySignedSessionToken,
  type D1DatabaseLike,
  type D1PreparedStatementLike,
  type D1ResultLike,
} from '../shared/d1Store';

function stripSqlComments(sql: string): string {
  return sql
    .split('\n')
    .filter((line) => !line.trim().startsWith('--'))
    .join('\n');
}

function createMockD1Database(seed: {
  products?: Record<string, unknown>[];
  admins?: Record<string, unknown>[];
  rbacRoles?: Record<string, unknown>[];
}): D1DatabaseLike {
  const mkStmt = (sql: string, bound: unknown[] = []): D1PreparedStatementLike => ({
    bind: (...values: unknown[]) => mkStmt(sql, values),
    first: async <T = Record<string, unknown>>() => {
      const s = sql.toLowerCase();
      if (s.includes('from admins')) {
        const needle = String(bound[0] || '').toLowerCase();
        const found = (seed.admins || []).find(
          (a) =>
            String(a.uid || '').toLowerCase() === needle ||
            String(a.email || '').toLowerCase() === needle ||
            String(a.username || '').toLowerCase() === needle
        );
        return (found as T) || null;
      }
      if (s.includes('from rbac_roles')) {
        const needle = String(bound[0] || '').toLowerCase();
        const found = (seed.rbacRoles || []).find(
          (r) => String(r.email || '').toLowerCase() === needle
        );
        return (found as T) || null;
      }
      return null;
    },
    all: async <T = Record<string, unknown>>() => {
      const s = sql.toLowerCase();
      if (s.includes('from products')) {
        return { success: true, results: (seed.products || []) as T[] };
      }
      return { success: true, results: [] };
    },
    run: async () => ({ success: true, meta: { changes: 1 } }),
  });

  return {
    prepare: (sql: string) => mkStmt(sql),
    batch: async <T = Record<string, unknown>>(stmts: D1PreparedStatementLike[]) =>
      Promise.all(stmts.map((s) => s.all<T>())) as Promise<D1ResultLike<T>[]>,
  };
}

describe('D1 SQL migrations, security crypto, and migration reconciliation', () => {
  it('migration SQL files are strictly additive/idempotent with ZERO DROP or DELETE statements', () => {
    const schemaSqlRaw = readFileSync(
      join(process.cwd(), 'migrations', '0001_initial_schema.sql'),
      'utf8'
    );
    const indexSqlRaw = readFileSync(
      join(process.cwd(), 'migrations', '0002_indexes.sql'),
      'utf8'
    );

    const schemaSql = stripSqlComments(schemaSqlRaw);
    const indexSql = stripSqlComments(indexSqlRaw);

    expect(/\bDROP\s+(TABLE|INDEX|VIEW|TRIGGER)/i.test(schemaSql)).toBe(false);
    expect(/\bDELETE\s+FROM\b/i.test(schemaSql)).toBe(false);
    expect(/\bDROP\s+(TABLE|INDEX|VIEW|TRIGGER)/i.test(indexSql)).toBe(false);
    expect(/\bDELETE\s+FROM\b/i.test(indexSql)).toBe(false);

    const requiredTables = [
      'categories',
      'occasions',
      'products',
      'outlets',
      'hero_banners',
      'site_settings',
      'seo_settings',
      'ai_knowledge',
      'media_items',
      'admins',
      'rbac_roles',
      'users',
      'admin_sessions',
      'activity_logs',
      'job_postings',
      'job_applications',
      'complaints',
      'chat_sessions',
      'chat_messages',
    ];
    for (const table of requiredTables) {
      expect(schemaSql).toContain(`CREATE TABLE IF NOT EXISTS ${table}`);
    }
  });

  it('generates idempotent UPSERT SQL preserving pm-chicken-burger-piece & never copying password hashes', () => {
    const bundle: FirestoreBackupBundle = {
      exportedAt: '2026-12-02T00:00:00.000Z',
      projectId: 'homerecipefoods',
      databaseId: 'ai-studio-8e160dd1-e90f-4eac-89d5-fbd11fce8ac3',
      collections: {
        categories: [
          { id: 'fast-food', data: { name: 'ফাস্ট ফুড', nameEn: 'Fast Food', slug: 'fast-food' } },
        ],
        products: [
          {
            id: 'pm-chicken-burger-piece',
            data: {
              name: 'চিকেন বার্গার',
              nameBn: 'চিকেন বার্গার',
              nameEn: 'Chicken Burger',
              slug: 'chicken-burger-piece',
              category: 'fast-food',
              categorySlug: 'fast-food',
              price: 50,
              unit: 'Piece',
              priceUnit: 'Piece',
              visible: true,
              deleted: false,
            },
          },
        ],
        admins: [
          {
            id: 'NnGiyRZkA7dOADumEps62kIax7F2',
            data: {
              email: 'mdmahmudulhashan0@gmail.com',
              username: 'mahmud',
              role: 'super_admin',
              status: 'active',
              active: true,
              passwordHash: 'should_never_be_copied',
            },
          },
          {
            id: 'primary-uid',
            data: {
              email: 'homerecipefoods.l@gmail.com',
              role: 'primary_super_admin',
              status: 'active',
              active: true,
            },
          },
        ],
        rbac_roles: [],
        showrooms: [],
        jobPostings: [],
        jobApplications: [],
        complaints: [],
        chat_sessions: [],
      },
      subcollections: { chatMessages: {} },
      counts: { products: 1, categories: 1, admins: 2 },
    };

    const sqlRaw = buildIdempotentD1Sql(bundle);
    const sqlStatements = stripSqlComments(sqlRaw);
    expect(sqlStatements).toContain('ON CONFLICT(id) DO UPDATE');
    expect(sqlStatements).toContain("'pm-chicken-burger-piece'");
    expect(sqlStatements.includes('should_never_be_copied')).toBe(false);
    expect(/\bDROP\s+TABLE\b/i.test(sqlStatements)).toBe(false);
    expect(/\bDELETE\s+FROM\b/i.test(sqlStatements)).toBe(false);

    const passCheck = reconcileBackupBundle(bundle, {
      products: 1,
      categories: 1,
      outlets: 0,
      admins: 2,
      rbac_roles: 0,
      job_postings: 0,
      job_applications: 0,
      complaints: 0,
      chat_sessions: 0,
    });
    expect(passCheck.passed).toBe(true);

    const failCheck = reconcileBackupBundle(bundle, {
      products: 0,
      categories: 1,
      outlets: 0,
      admins: 2,
      rbac_roles: 0,
      job_postings: 0,
      job_applications: 0,
      complaints: 0,
      chat_sessions: 0,
    });
    expect(failCheck.passed).toBe(false);
  });

  it('hashes passwords with PBKDF2-SHA256 and verifies HMAC-SHA256 signed session tokens', async () => {
    const { hash, salt, iterations } = await hashPasswordPbkdf2('CorrectHorseBattery99!');
    expect(hash.length >= 64).toBe(true);
    expect(salt.length >= 32).toBe(true);
    expect(await verifyPasswordPbkdf2('CorrectHorseBattery99!', hash, salt, iterations)).toBe(true);
    expect(await verifyPasswordPbkdf2('WrongPassword!', hash, salt, iterations)).toBe(false);

    const secret = 'test-signing-secret-key-at-least-32-chars';
    const token = await createSignedSessionToken(
      {
        sid: 'sess-12345',
        uid: 'NnGiyRZkA7dOADumEps62kIax7F2',
        email: 'mdmahmudulhashan0@gmail.com',
        role: 'super_admin',
        exp: Math.floor(Date.now() / 1000) + 3600,
      },
      secret
    );

    const verified = await verifySignedSessionToken(token, secret);
    expect(verified?.uid).toBe('NnGiyRZkA7dOADumEps62kIax7F2');
    expect(verified?.role).toBe('super_admin');

    // Tampered signature must fail
    const [p, s] = token.split('.');
    const tampered = `${p}.${s.slice(0, -2)}xx`;
    expect(await verifySignedSessionToken(tampered, secret)).toBe(null);

    // Expired token must fail
    const expiredToken = await createSignedSessionToken(
      {
        sid: 'sess-expired',
        uid: 'uid-1',
        email: 'homerecipefoods.l@gmail.com',
        role: 'primary_super_admin',
        exp: Math.floor(Date.now() / 1000) - 10,
      },
      secret
    );
    expect(await verifySignedSessionToken(expiredToken, secret)).toBe(null);
  });

  it('queries D1 products and resolves Super Admin staff authority from mock D1', async () => {
    const mockDb = createMockD1Database({
      products: [
        {
          id: 'pm-chicken-burger-piece',
          name: 'চিকেন বার্গার',
          name_bn: 'চিকেন বার্গার',
          name_en: 'Chicken Burger',
          slug: 'chicken-burger-piece',
          category_slug: 'fast-food',
          price: 50,
          unit: 'Piece',
          price_unit: 'Piece',
          visible: 1,
          active: 1,
          is_active: 1,
          deleted: 0,
          images_json: '[]',
          ingredients_json: '[]',
          sizes_json: '[]',
          occasions_json: '[]',
          showrooms_json: '[]',
        },
      ],
      admins: [
        {
          uid: 'NnGiyRZkA7dOADumEps62kIax7F2',
          email: 'mdmahmudulhashan0@gmail.com',
          username: 'mahmud',
          display_name: 'Mahmudul Hashan',
          role: 'super_admin',
          permissions_json: '[]',
          active: 1,
          is_active: 1,
          status: 'active',
          password_hash: '',
        },
      ],
    });

    const products = await queryProductsD1(mockDb);
    expect(products.length).toBe(1);
    expect(products[0].id).toBe('pm-chicken-burger-piece');
    expect(products[0].price).toBe(50);

    const staff = await getActiveStaffFromD1(mockDb, { username: 'mahmud' });
    expect(staff?.allowed).toBe(true);
    expect(staff?.isSuperAdmin).toBe(true);
    expect(staff?.email).toBe('mdmahmudulhashan0@gmail.com');
  });

  it('upserts outlets (halishahar-sajib-plaza) and products (pm-cherry-sendwich) to D1 cleanly with ISO or omitted createdAt', async () => {
    const recordedSql: Array<{ sql: string; bound: unknown[] }> = [];
    const mockDb: D1DatabaseLike = {
      prepare: (sql: string) => {
        const makeStmt = (bound: unknown[] = []): D1PreparedStatementLike => ({
          bind: (...values: unknown[]) => makeStmt(values),
          first: async () => null,
          all: async () => ({ success: true, results: [] }),
          run: async () => {
            recordedSql.push({ sql, bound });
            return { success: true, meta: { changes: 1 } };
          },
        });
        return makeStmt();
      },
      batch: async () => [],
    };

    // Edit outlet with omitted createdAt (reproduces canonical/R2 outlet record shape)
    await upsertOutletD1(mockDb, 'halishahar-sajib-plaza', {
      id: 'halishahar-sajib-plaza',
      name: 'হালিশহর',
      nameEn: 'HALISHAHAR',
      area: 'হালিশহর',
      areaEn: 'HALISHAHAR Sajib Plaza',
      address: 'সজীব প্লাজা, হালিশহর',
      phone: '+8801800000000',
      lat: 22.33,
      lng: 91.79,
      isMain: false,
      visible: true,
    });

    // Edit product with ISO string createdAt (reproduces R2 product record shape)
    const savedProd = await upsertProductD1(
      mockDb,
      'pm-cherry-sendwich',
      {
        id: 'pm-cherry-sendwich',
        name: 'চেরি স্যান্ডউইচ',
        nameEn: 'Cherry Sandwich',
        slug: 'cherry-sandwich',
        category: 'traditional-sweets',
        price: 460,
        unit: 'Per Kg',
        createdAt: '2026-12-01T10:00:00.000Z',
      },
      'homerecipefoods.l@gmail.com'
    );
    expect(savedProd.id).toBe('pm-cherry-sendwich');

    // Sync additional CMS collections cleanly
    await upsertOccasionD1(mockDb, 'eid-special', { name: 'ঈদ', nameEn: 'Eid', slug: 'eid-special' });
    await upsertHeroBannerD1(mockDb, 'banner-1', { title: 'Fresh Daily', image: 'https://images.homerecipefoods.com.bd/hero/1.webp' });
    await upsertAiKnowledgeD1(mockDb, 'know-1', { title: 'Hours', answer_bn: 'সকাল ৮টা - রাত ১০টা' });
    expect(await deleteOccasionD1(mockDb, 'eid-special')).toBe(true);
    expect(await deleteHeroBannerD1(mockDb, 'banner-1')).toBe(true);
    expect(await deleteAiKnowledgeD1(mockDb, 'know-1')).toBe(true);
    expect(await deleteOutletD1(mockDb, 'halishahar-sajib-plaza')).toBe(true);

    expect(recordedSql.some((r) => r.sql.includes('INSERT INTO outlets'))).toBe(true);
    expect(recordedSql.some((r) => r.sql.includes('INSERT INTO products'))).toBe(true);
    expect(recordedSql.some((r) => r.sql.includes('INSERT INTO occasions'))).toBe(true);
    expect(recordedSql.some((r) => r.sql.includes('INSERT INTO hero_banners'))).toBe(true);
    expect(recordedSql.some((r) => r.sql.includes('INSERT INTO ai_knowledge'))).toBe(true);
  });

  it('keeps AdminCatalogPanels decoupled from blocking Firestore invalid_createdAt preflight & wires worker D1 sync', () => {
    const adminCatalog = readFileSync(
      join(process.cwd(), 'src', 'components', 'admin', 'AdminCatalogPanels.tsx'),
      'utf8'
    );
    expect(adminCatalog.includes('assertValidShowroomWritePreflight(')).toBe(false);
    expect(adminCatalog.includes('assertValidProductWritePreflight(')).toBe(false);

    const workerSrc = readFileSync(join(process.cwd(), 'worker', 'index.ts'), 'utf8');
    expect(workerSrc).toContain("case 'occasions':");
    expect(workerSrc).toContain("case 'hero_banners':");
    expect(workerSrc).toContain("case 'ai_knowledge':");
    expect(workerSrc).toContain("case 'seo_settings':");
  });
});
