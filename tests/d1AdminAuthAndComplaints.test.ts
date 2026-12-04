import { Database, type SQLQueryBindings } from 'bun:sqlite';
import { describe, expect, it } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  adminIdentityExistsD1,
  authenticateSessionCookieD1,
  createComplaintD1,
  deleteAdminD1,
  deleteComplaintD1,
  ensureD1SchemaD1,
  getActiveStaffFromD1,
  loginAdminWithPasswordD1,
  queryAdminsD1,
  queryComplaintsD1,
  resolveD1Binding,
  revokeAdminSessionD1,
  SESSION_COOKIE_NAME,
  setAdminPasswordD1,
  updateAdminStatusD1,
  updateComplaintD1,
  upsertAdminWithRbacD1,
  type D1DatabaseLike,
  type D1PreparedStatementLike,
  type D1ResultLike,
} from '../shared/d1Store';
import {
  evaluateFirestoreAuthorityDocs,
  resolveEffectiveAuthorityWithWorkerFallback,
} from '../src/lib/staffAuthority';

function createRealSqliteD1Database(): { db: D1DatabaseLike; close: () => void } {
  const sqlite = new Database(':memory:');
  const schemaSql = readFileSync(
    join(process.cwd(), 'migrations', '0001_initial_schema.sql'),
    'utf8'
  );
  const indexSql = readFileSync(
    join(process.cwd(), 'migrations', '0002_indexes.sql'),
    'utf8'
  );
  sqlite.exec(schemaSql);
  sqlite.exec(indexSql);

  const mkStmt = (query: string, bound: SQLQueryBindings[] = []): D1PreparedStatementLike => ({
    bind: (...values: unknown[]) => mkStmt(query, values as SQLQueryBindings[]),
    first: async <T = Record<string, unknown>>(colName?: string): Promise<T | null> => {
      const row = sqlite.query(query).get(...bound) as Record<string, unknown> | null;
      if (!row) return null;
      if (colName) {
        return (row[colName] as T) ?? null;
      }
      return row as T;
    },
    all: async <T = Record<string, unknown>>(): Promise<D1ResultLike<T>> => {
      const rows = sqlite.query(query).all(...bound) as T[];
      return { success: true, results: rows };
    },
    run: async (): Promise<D1ResultLike> => {
      const res = sqlite.query(query).run(...bound);
      return {
        success: true,
        meta: {
          changes: Number(res.changes ?? 0),
          last_row_id: Number(res.lastInsertRowid ?? 0),
        },
      };
    },
  });

  const db: D1DatabaseLike = {
    prepare: (query: string) => mkStmt(query),
    batch: async <T = Record<string, unknown>>(statements: D1PreparedStatementLike[]) => {
      const results: D1ResultLike<T>[] = [];
      for (const stmt of statements) {
        const qRes = (await stmt.run()) as D1ResultLike<T>;
        results.push(qRes);
      }
      return results;
    },
  };

  return { db, close: () => sqlite.close() };
}

describe('D1 Admin Auth Lifecycle & Private Complaints Persistence (Real SQLite)', () => {
  const SESSION_SECRET = 'hrf-test-session-secret-0123456789abcdef';

  it('creates an admin/staff user in D1, enrolls PBKDF2 password, supports email & username login, suspend/reactivate, and clean delete', async () => {
    const { db, close } = createRealSqliteD1Database();
    try {
      // 1. Seed Primary Super Admin + Mahmud so protection & directory checks are realistic
      await upsertAdminWithRbacD1({
        db,
        uid: 'primary-super-uid',
        email: 'homerecipefoods.l@gmail.com',
        username: 'founder',
        name: 'Home Recipe Foods',
        displayName: 'Home Recipe Foods',
        role: 'primary_super_admin',
        permissions: [],
        status: 'active',
        creatorEmail: 'system',
      });
      await upsertAdminWithRbacD1({
        db,
        uid: 'NnGiyRZkA7dOADumEps62kIax7F2',
        email: 'mdmahmudulhashan0@gmail.com',
        username: 'mahmud',
        name: 'Mahmudul Hashan',
        displayName: 'Mahmudul Hashan',
        role: 'super_admin',
        permissions: [],
        status: 'active',
        creatorEmail: 'homerecipefoods.l@gmail.com',
      });

      // 2. Create a new staff account from Admin Panel (Manager / Support)
      await upsertAdminWithRbacD1({
        db,
        uid: 'staff_rahim_01',
        email: 'Rahim.Staff@Example.com',
        username: 'rahim_gec',
        name: 'Rahim Uddin',
        displayName: 'Rahim Uddin',
        phone: '+8801711223344',
        managerId: 'MGR-GEC-01',
        managerTitle: 'GEC Outlet Manager',
        role: 'manager',
        permissions: ['dashboard_view', 'complaints_manage', 'products_view'],
        status: 'active',
        creatorEmail: 'homerecipefoods.l@gmail.com',
      });

      const setPwRes = await setAdminPasswordD1({
        db,
        targetUidOrEmail: 'rahim.staff@example.com',
        newPassword: 'HrfManager#2026',
      });
      expect(setPwRes.ok).toBe(true);

      // 3. Directory lists the user with passwordConfigured:true and never leaks hashes/salts
      const admins = await queryAdminsD1(db);
      const rahimRow = admins.find((a) => a.email === 'rahim.staff@example.com');
      expect(rahimRow).toBeDefined();
      expect(rahimRow?.username).toBe('rahim_gec');
      expect(rahimRow?.passwordConfigured).toBe(true);
      expect('password_hash' in (rahimRow || {})).toBe(false);
      expect('password_salt' in (rahimRow || {})).toBe(false);

      // 4. Duplicate identity detector catches email, username, and managerId conflicts
      const dupCheck = await adminIdentityExistsD1(db, {
        email: 'RAHIM.STAFF@example.com',
        username: 'RAHIM_GEC',
        managerId: 'mgr-gec-01',
      });
      expect(dupCheck.emailExists).toBe(true);
      expect(dupCheck.usernameExists).toBe(true);
      expect(dupCheck.managerIdExists).toBe(true);

      // Same user excluded by uid passes cleanly
      const selfCheck = await adminIdentityExistsD1(db, {
        email: 'rahim.staff@example.com',
        username: 'rahim_gec',
        managerId: 'MGR-GEC-01',
        excludeUid: 'staff_rahim_01',
        excludeEmail: 'rahim.staff@example.com',
      });
      expect(selfCheck.emailExists).toBe(false);
      expect(selfCheck.usernameExists).toBe(false);
      expect(selfCheck.managerIdExists).toBe(false);

      // 5. Login with EMAIL + password succeeds & issues verifiable cookie session
      const loginByEmail = await loginAdminWithPasswordD1({
        db,
        identifier: 'rahim.staff@example.com',
        password: 'HrfManager#2026',
        sessionSecret: SESSION_SECRET,
      });
      expect(loginByEmail.ok).toBe(true);
      if (!loginByEmail.ok) throw new Error('Expected email login to succeed');
      expect(loginByEmail.identity.email).toBe('rahim.staff@example.com');
      expect(loginByEmail.identity.role).toBe('manager');

      const cookieHeader = `${SESSION_COOKIE_NAME}=${encodeURIComponent(loginByEmail.token)}`;
      const sessionAuth = await authenticateSessionCookieD1({
        db,
        cookieHeader,
        sessionSecret: SESSION_SECRET,
      });
      expect(sessionAuth?.identity.uid).toBe('staff_rahim_01');
      expect(sessionAuth?.identity.role).toBe('manager');

      // 6. Login with USERNAME + password also succeeds
      const loginByUsername = await loginAdminWithPasswordD1({
        db,
        identifier: 'rahim_gec',
        password: 'HrfManager#2026',
        sessionSecret: SESSION_SECRET,
      });
      expect(loginByUsername.ok).toBe(true);

      // Wrong password must fail
      const wrongPass = await loginAdminWithPasswordD1({
        db,
        identifier: 'rahim_gec',
        password: 'WrongPassword123',
        sessionSecret: SESSION_SECRET,
      });
      expect(wrongPass.ok).toBe(false);
      if (!wrongPass.ok) {
        expect(wrongPass.status).toBe(401);
      }

      // 7. Suspend user -> immediately revokes sessions & rejects new login attempts
      const suspended = await updateAdminStatusD1({
        db,
        uidOrEmail: 'staff_rahim_01',
        status: 'suspended',
      });
      expect(suspended).toBe(true);

      const sessionAfterSuspend = await authenticateSessionCookieD1({
        db,
        cookieHeader,
        sessionSecret: SESSION_SECRET,
      });
      expect(sessionAfterSuspend).toBe(null);

      const loginWhileSuspended = await loginAdminWithPasswordD1({
        db,
        identifier: 'rahim.staff@example.com',
        password: 'HrfManager#2026',
        sessionSecret: SESSION_SECRET,
      });
      expect(loginWhileSuspended.ok).toBe(false);
      if (!loginWhileSuspended.ok) {
        expect(loginWhileSuspended.status).toBe(403);
      }

      // 8. Reactivate user & verify login works again + logout revokes cookie
      await updateAdminStatusD1({
        db,
        uidOrEmail: 'rahim.staff@example.com',
        status: 'active',
      });
      const loginAfterReactivate = await loginAdminWithPasswordD1({
        db,
        identifier: 'rahim_gec',
        password: 'HrfManager#2026',
        sessionSecret: SESSION_SECRET,
      });
      expect(loginAfterReactivate.ok).toBe(true);
      if (!loginAfterReactivate.ok) throw new Error('Expected login after reactivation');

      const cookie2 = `${SESSION_COOKIE_NAME}=${encodeURIComponent(loginAfterReactivate.token)}`;
      await revokeAdminSessionD1({
        db,
        cookieHeader: cookie2,
        sessionSecret: SESSION_SECRET,
      });
      expect(
        await authenticateSessionCookieD1({
          db,
          cookieHeader: cookie2,
          sessionSecret: SESSION_SECRET,
        })
      ).toBe(null);

      // 9. Primary Super Admin and Super Admin "mahmud" are protected against deletion
      const delPrimary = await deleteAdminD1({ db, uidOrEmail: 'homerecipefoods.l@gmail.com' });
      expect(delPrimary.deleted).toBe(false);
      const delMahmud = await deleteAdminD1({ db, uidOrEmail: 'mdmahmudulhashan0@gmail.com' });
      expect(delMahmud.deleted).toBe(false);

      // Non-protected staff user deletes cleanly across admins, rbac_roles, usernames & sessions
      const delRahim = await deleteAdminD1({ db, uidOrEmail: 'staff_rahim_01' });
      expect(delRahim.deleted).toBe(true);
      expect(delRahim.email).toBe('rahim.staff@example.com');

      const staffAfterDelete = await getActiveStaffFromD1(db, {
        email: 'rahim.staff@example.com',
      });
      expect(staffAfterDelete).toBe(null);
    } finally {
      close();
    }
  });

  it('creates, updates, auto-migrates legacy Firestore complaint snapshots on edit, and deletes complaints in D1 cleanly', async () => {
    const { db, close } = createRealSqliteD1Database();
    try {
      // 1. Create customer complaint via primary D1 path
      await createComplaintD1(db, {
        id: 'cmp_2026_new_01',
        referenceCode: 'HRF-90ABCD',
        customerName: 'Fatema Begum',
        phone: '01812345678',
        email: 'fatema@example.com',
        category: 'Service',
        showroomId: 'halishahar',
        showroomName: 'Halishahar Outlet',
        message: 'Packaging check needed.',
      });

      let rows = await queryComplaintsD1(db);
      expect(rows.length).toBe(1);
      expect(rows[0].referenceCode).toBe('HRF-90ABCD');
      expect(rows[0].status).toBe('New');

      // 2. Edit a legacy Firestore-only complaint ID not yet in D1 (reproduces cmp_1796209077744_ixucr3)
      const legacyUpdated = await updateComplaintD1(db, 'cmp_1796209077744_ixucr3', {
        status: 'Resolved',
        priority: 'Urgent',
        adminNote: 'Customer contacted and resolved.',
        fallbackComplaint: {
          referenceCode: 'HRF-79LSHW',
          customerName: 'Abdullah',
          phone: '01927600108',
          category: 'কর্মচারীর আচরণ',
          showroomId: 'gec-more',
          showroomName: 'Gec More (জিইসি মোড়)',
          message: 'জিইসি আউটলেট এর স্টাফ দের ব্যবহার ভালো',
          createdAt: '2026-12-03T02:15:00.000Z',
        },
      });
      expect(legacyUpdated).toBe(true);

      rows = await queryComplaintsD1(db);
      expect(rows.length).toBe(2);
      const legacyRow = rows.find((r) => r.id === 'cmp_1796209077744_ixucr3');
      expect(legacyRow).toBeDefined();
      expect(legacyRow?.referenceCode).toBe('HRF-79LSHW');
      expect(legacyRow?.status).toBe('Resolved');
      expect(legacyRow?.priority).toBe('Urgent');
      expect(legacyRow?.adminNote).toBe('Customer contacted and resolved.');

      // 3. Subsequent partial update preserves unmodified fields
      await updateComplaintD1(db, 'cmp_1796209077744_ixucr3', {
        status: 'In Progress',
      });
      rows = await queryComplaintsD1(db);
      const updatedAgain = rows.find((r) => r.id === 'cmp_1796209077744_ixucr3');
      expect(updatedAgain?.status).toBe('In Progress');
      expect(updatedAgain?.priority).toBe('Urgent');
      expect(updatedAgain?.adminNote).toBe('Customer contacted and resolved.');

      // 4. Delete complaint works cleanly
      const deleted = await deleteComplaintD1(db, 'cmp_1796209077744_ixucr3');
      expect(deleted).toBe(true);
      rows = await queryComplaintsD1(db);
      expect(rows.length).toBe(1);
      expect(rows[0].id).toBe('cmp_2026_new_01');
    } finally {
      close();
    }
  });

  it('auto-initializes empty D1 schema and supports Manager & Editor creation + email login + complaint updates', async () => {
    const sqlite = new Database(':memory:');
    const mkStmt = (query: string, bound: SQLQueryBindings[] = []): D1PreparedStatementLike => ({
      bind: (...values: unknown[]) => mkStmt(query, values as SQLQueryBindings[]),
      first: async <T = Record<string, unknown>>(colName?: string): Promise<T | null> => {
        const row = sqlite.query(query).get(...bound) as Record<string, unknown> | null;
        if (!row) return null;
        return colName ? ((row[colName] as T) ?? null) : (row as T);
      },
      all: async <T = Record<string, unknown>>(): Promise<D1ResultLike<T>> => ({
        success: true,
        results: sqlite.query(query).all(...bound) as T[],
      }),
      run: async (): Promise<D1ResultLike> => {
        const res = sqlite.query(query).run(...bound);
        return {
          success: true,
          meta: {
            changes: Number(res.changes ?? 0),
            last_row_id: Number(res.lastInsertRowid ?? 0),
          },
        };
      },
    });
    const db: D1DatabaseLike = {
      prepare: (query: string) => mkStmt(query),
      batch: async <T = Record<string, unknown>>(statements: D1PreparedStatementLike[]) => {
        const results: D1ResultLike<T>[] = [];
        for (const stmt of statements) {
          results.push((await stmt.run()) as D1ResultLike<T>);
        }
        return results;
      },
    };

    try {
      // Brand new empty SQLite DB (no migrations executed beforehand)
      await ensureD1SchemaD1(db);

      // Create Manager & Editor with passwords enrolled
      await upsertAdminWithRbacD1({
        db,
        uid: 'adm_mgr_1',
        email: 'manager.dhaka@homerecipefoods.com.bd',
        username: 'mgr_dhaka',
        name: 'Dhaka Manager',
        displayName: 'Dhaka Manager',
        managerId: 'MGR-DHK-01',
        managerTitle: 'Branch Manager',
        role: 'manager',
        permissions: ['dashboard_view', 'complaints_manage', 'products_view'],
        status: 'active',
        creatorEmail: 'homerecipefoods.l@gmail.com',
      });
      expect(
        (
          await setAdminPasswordD1({
            db,
            targetUidOrEmail: 'manager.dhaka@homerecipefoods.com.bd',
            newPassword: 'ManagerPass#2026',
          })
        ).ok
      ).toBe(true);

      await upsertAdminWithRbacD1({
        db,
        uid: 'adm_edt_1',
        email: 'editor.catalog@homerecipefoods.com.bd',
        username: 'edt_catalog',
        name: 'Catalog Editor',
        displayName: 'Catalog Editor',
        role: 'editor',
        permissions: ['dashboard_view', 'products_view', 'products_add', 'products_edit'],
        status: 'active',
        creatorEmail: 'homerecipefoods.l@gmail.com',
      });
      expect(
        (
          await setAdminPasswordD1({
            db,
            targetUidOrEmail: 'editor.catalog@homerecipefoods.com.bd',
            newPassword: 'EditorPass#2026',
          })
        ).ok
      ).toBe(true);

      const mgrLogin = await loginAdminWithPasswordD1({
        db,
        identifier: 'manager.dhaka@homerecipefoods.com.bd',
        password: 'ManagerPass#2026',
        sessionSecret: SESSION_SECRET,
      });
      expect(mgrLogin.ok).toBe(true);
      if (mgrLogin.ok) {
        expect(mgrLogin.identity.role).toBe('manager');
        expect(mgrLogin.identity.email).toBe('manager.dhaka@homerecipefoods.com.bd');
      }

      const edtLogin = await loginAdminWithPasswordD1({
        db,
        identifier: 'editor.catalog@homerecipefoods.com.bd',
        password: 'EditorPass#2026',
        sessionSecret: SESSION_SECRET,
      });
      expect(edtLogin.ok).toBe(true);
      if (edtLogin.ok) {
        expect(edtLogin.identity.role).toBe('editor');
        expect(edtLogin.identity.email).toBe('editor.catalog@homerecipefoods.com.bd');
      }

      // Create and update a complaint immediately on auto-initialized schema
      await createComplaintD1(db, {
        id: 'cmp_auto_init_1',
        referenceCode: 'HRF-AUTO1',
        customerName: 'Nusrat Jahan',
        phone: '01700001122',
        category: 'Service',
        showroomId: 'gec-more',
        showroomName: 'GEC More',
        message: 'Packaging inquiry',
      });
      const updated = await updateComplaintD1(db, 'cmp_auto_init_1', {
        status: 'Resolved',
        priority: 'High',
        adminNote: 'Resolved cleanly',
      });
      expect(updated).toBe(true);
    } finally {
      sqlite.close();
    }
  });

  it('resolveD1Binding never mistakes Cloudflare ASSETS RPC Fetcher or R2Bucket for D1 when DB is missing', () => {
    const rpcAssetsProxy = new Proxy(
      {},
      {
        get(_target, prop) {
          if (prop === 'constructor') return { name: 'Fetcher' };
          return () => Promise.resolve(new Response('ok'));
        },
      }
    );
    const rpcR2Proxy = new Proxy(
      {},
      {
        get(_target, prop) {
          if (prop === 'constructor') return { name: 'R2Bucket' };
          return () => Promise.resolve(null);
        },
      }
    );

    const missingDbResult = resolveD1Binding({
      ASSETS: rpcAssetsProxy,
      PRODUCT_IMAGES: rpcR2Proxy,
      SESSION_SECRET: 'some-secret-1234567890',
    });
    expect(missingDbResult.db).toBe(null);
    expect(missingDbResult.bindingName).toBe(null);

    const realD1Stub = {
      prepare: () => ({ bind: () => ({}), first: async () => null, all: async () => ({ success: true, results: [] }), run: async () => ({ success: true }) }),
      batch: async () => [],
    };
    const validResult = resolveD1Binding({
      ASSETS: rpcAssetsProxy,
      PRODUCT_IMAGES: rpcR2Proxy,
      DB: realD1Stub,
    });
    expect(validResult.db).toBe(realD1Stub as unknown as D1DatabaseLike);
    expect(validResult.bindingName).toBe('DB');

    const customNamedResult = resolveD1Binding({
      ASSETS: rpcAssetsProxy,
      PRODUCT_IMAGES: rpcR2Proxy,
      HRF_PRODUCTION_DATABASE: realD1Stub,
    });
    expect(customNamedResult.db).toBe(realD1Stub as unknown as D1DatabaseLike);
    expect(customNamedResult.bindingName).toBe('HRF_PRODUCTION_DATABASE');
  });

  it('resolves D1 staff by email when Firebase UID differs from synthetic D1 UID and preserves role across empty Firestore snapshots', async () => {
    const { db, close } = createRealSqliteD1Database();
    try {
      await upsertAdminWithRbacD1({
        db,
        uid: 'adm_synthetic_abdullah',
        email: 'abdullah@hrf.com',
        name: 'Abdullah',
        displayName: 'Abdullah',
        role: 'manager',
        permissions: ['dashboard_view', 'complaints_manage', 'products_view'],
        status: 'active',
        creatorEmail: 'homerecipefoods.l@gmail.com',
      });
      await setAdminPasswordD1({
        db,
        targetUidOrEmail: 'abdullah@hrf.com',
        newPassword: 'ManagerPass#2026',
      });

      // Simulate Firebase token UID that differs from synthetic adm_ UID in D1
      const staffFromBearerEmail = await getActiveStaffFromD1(db, {
        uid: 'firebase_auth_uid_abdullah_xyz',
        email: 'ABDULLAH@hrf.com',
      });
      expect(staffFromBearerEmail !== null).toBe(true);
      expect(staffFromBearerEmail?.allowed).toBe(true);
      expect(staffFromBearerEmail?.role).toBe('manager');
      expect(staffFromBearerEmail?.email).toBe('abdullah@hrf.com');

      // Simulate onSnapshot emitting missing Firestore docs (null, null): must keep D1 manager role
      const emptyFsEval = evaluateFirestoreAuthorityDocs({
        emailLower: 'abdullah@hrf.com',
        adminDocData: null,
        rbacDocData: null,
        userStatusValue: 'active',
      });
      expect(emptyFsEval.docMissing).toBe(true);
      expect(emptyFsEval.role).toBe('customer');

      const mergedActive = resolveEffectiveAuthorityWithWorkerFallback(emptyFsEval, {
        role: 'manager',
        permissions: ['dashboard_view', 'complaints_manage', 'products_view'],
        user: {
          uid: staffFromBearerEmail!.uid,
          email: 'abdullah@hrf.com',
          role: 'manager',
          permissions: ['dashboard_view', 'complaints_manage', 'products_view'],
        },
      });
      expect(mergedActive.usedWorkerFallback).toBe(true);
      expect(mergedActive.role).toBe('manager');
      expect(mergedActive.status).toBe('active');
      expect(mergedActive.docMissing).toBe(false);

      // Simulate Firestore explicitly suspending the account: must override D1 fallback
      const suspendedFsEval = evaluateFirestoreAuthorityDocs({
        emailLower: 'abdullah@hrf.com',
        adminDocData: null,
        rbacDocData: {
          email: 'abdullah@hrf.com',
          uid: 'firebase_auth_uid_abdullah_xyz',
          displayName: 'Abdullah',
          role: 'manager',
          status: 'suspended',
          permissions: [],
          addedByEmail: 'homerecipefoods.l@gmail.com',
          createdAt: '',
          updatedAt: '',
        },
        userStatusValue: 'active',
      });
      const mergedSuspended = resolveEffectiveAuthorityWithWorkerFallback(suspendedFsEval, {
        role: 'manager',
        permissions: ['dashboard_view', 'complaints_manage'],
        user: {
          uid: 'adm_synthetic_abdullah',
          email: 'abdullah@hrf.com',
          role: 'manager',
          permissions: ['dashboard_view', 'complaints_manage'],
        },
      });
      expect(mergedSuspended.usedWorkerFallback).toBe(false);
      expect(mergedSuspended.role).toBe('customer');
      expect(mergedSuspended.status).toBe('suspended');

      // Supports legacy isOnline: true admins docs cleanly
      const legacyOnlineEval = evaluateFirestoreAuthorityDocs({
        emailLower: 'editor@hrf.com',
        adminDocData: {
          uid: 'legacy_uid',
          email: 'editor@hrf.com',
          display_name: 'Legacy Editor',
          role: 'editor',
          isOnline: true,
        },
        rbacDocData: null,
        userStatusValue: 'active',
      });
      expect(legacyOnlineEval.role).toBe('editor');
      expect(legacyOnlineEval.status).toBe('active');
    } finally {
      close();
    }
  });
});


