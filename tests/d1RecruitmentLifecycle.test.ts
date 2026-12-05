import { Database, type SQLQueryBindings } from 'bun:sqlite';
import { describe, expect, it } from 'bun:test';
import {
  RecruitmentD1Error,
  deleteApplicationD1,
  deleteJobD1,
  deleteJobExamD1,
  ensureD1SchemaD1,
  getJobBySlugOrIdD1,
  isJobInactiveInD1,
  lookupApplicationStatusD1,
  queryApplicationsD1,
  queryInactiveJobIdsD1,
  queryJobExamsD1,
  queryJobsD1,
  submitApplicationD1,
  updateApplicationD1,
  upsertJobD1,
  upsertJobExamD1,
  type D1DatabaseLike,
  type D1PreparedStatementLike,
  type D1ResultLike,
} from '../shared/d1Store';

function createEmptySqliteD1Database(): { db: D1DatabaseLike; close: () => void } {
  const sqlite = new Database(':memory:');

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

function getBstTodayAndFuture(): { startDate: string; deadline: string } {
  const today = new Date(Date.now() + 6 * 3600 * 1000);
  const future = new Date(today.getTime() + 14 * 86400 * 1000);
  return {
    startDate: today.toISOString().slice(0, 10),
    deadline: future.toISOString().slice(0, 10),
  };
}

describe('D1 Recruitment Lifecycle (Jobs, Legacy Auto-Ingest, Applications, Status & Exams)', () => {
  it('bootstraps schema via ensureD1SchemaD1 and handles legacy circular auto-ingest & status toggles', async () => {
    const { db, close } = createEmptySqliteD1Database();
    try {
      await ensureD1SchemaD1(db);
      const { startDate, deadline } = getBstTodayAndFuture();

      // Simulate toggling status on a legacy Firestore job circular that was not yet in D1
      const legacySnapshot = {
        id: 'job_1795607141650_q92h',
        slug: 'showroom-salesman-ctg',
        title: 'সেলসম্যান',
        category: 'Showroom',
        vacancies: 20,
        salary: 'আলোচনা সাপেক্ষে',
        workplace: 'চট্টগ্রামের সকল শোরুম',
        employmentType: 'Full-time',
        description: 'শোরুমে বিক্রয় ও ক্রেতা সেবা পরিচালনা।',
        responsibilities: ['ক্রেতা সেবা', 'পণ্য প্রদর্শন'],
        requirements: ['সততা', 'যোগাযোগ দক্ষতা'],
        startDate,
        deadline,
        status: 'Published',
        deleted: false,
      };

      const hiddenJob = await upsertJobD1(
        db,
        'job_1795607141650_q92h',
        { status: 'Hidden' },
        'mdmahmudulhashan0@gmail.com',
        legacySnapshot
      );
      expect(hiddenJob.id).toBe('job_1795607141650_q92h');
      expect(hiddenJob.status).toBe('Hidden');
      expect(hiddenJob.title).toBe('সেলসম্যান');

      // Hidden job must not appear in public queryJobsD1(false), but must appear in admin queryJobsD1(true)
      const publicJobsAfterHide = await queryJobsD1(db, false);
      expect(publicJobsAfterHide.length).toBe(0);
      expect(await isJobInactiveInD1(db, 'showroom-salesman-ctg')).toBe(true);
      expect(await queryInactiveJobIdsD1(db)).toContain('job_1795607141650_q92h');

      const adminJobsAfterHide = await queryJobsD1(db, true);
      expect(adminJobsAfterHide.length).toBe(1);

      // Republish and verify public visibility
      const publishedJob = await upsertJobD1(
        db,
        'job_1795607141650_q92h',
        { status: 'Published' },
        'mdmahmudulhashan0@gmail.com'
      );
      expect(publishedJob.status).toBe('Published');
      expect((await queryJobsD1(db, false)).length).toBe(1);
      expect((await getJobBySlugOrIdD1(db, 'showroom-salesman-ctg', false))?.id).toBe(
        'job_1795607141650_q92h'
      );

      // Soft archive hides from admin active list too, then hard delete purges completely
      const archived = await deleteJobD1(db, 'job_1795607141650_q92h', false);
      expect(archived).toEqual({ ok: true, mode: 'archived' });
      expect((await queryJobsD1(db, true)).length).toBe(0);

      const purged = await deleteJobD1(db, 'job_1795607141650_q92h', true);
      expect(purged).toEqual({ ok: true, mode: 'deleted' });
    } finally {
      close();
    }
  });

  it('submits public applications with monotonic codes, enforces duplicate locks, tracks zero-PII status, schedules exams/interviews, and cleans locks on delete', async () => {
    const { db, close } = createEmptySqliteD1Database();
    try {
      await ensureD1SchemaD1(db);
      const { startDate, deadline } = getBstTodayAndFuture();

      await upsertJobD1(
        db,
        'job_sales_01',
        {
          slug: 'showroom-sales-officer',
          title: 'শোরুম সেলস অফিসার',
          category: 'Showroom Sales',
          vacancies: 5,
          salary: '১৮,০০০ – ২২,০০০ টাকা',
          workplace: 'জিইসি শোরুম, চট্টগ্রাম',
          employmentType: 'Full-time',
          description: 'গ্রাহক সেবা ও দৈনিক সেলস পরিচালনা।',
          responsibilities: ['পণ্য প্রদর্শন'],
          requirements: ['এইচএসসি পাস'],
          startDate,
          deadline,
          status: 'Published',
        },
        'homerecipefoods.l@gmail.com'
      );

      // 1. Public application submission -> generates SN-JOB-YYYY-00001
      const sub1 = await submitApplicationD1(db, {
        jobId: 'job_sales_01',
        fullName: 'তানভীর আহমেদ',
        mobile: '+8801712345678',
        nidNumber: '1998123456789',
        presentAddress: 'নাসিরাবাদ হাউজিং সোসাইটি, চট্টগ্রাম',
        educationLevel: 'HSC / সমমান',
        email: 'tanvir@example.com',
      });
      const year = new Date().getFullYear();
      expect(sub1.applicationCode).toBe(`SN-JOB-${year}-00001`);
      expect(sub1.item.mobile).toBe('01712345678');

      // 2. Immediately visible in Admin Panel query
      const adminApps = await queryApplicationsD1(db);
      expect(adminApps.length).toBe(1);
      expect(adminApps[0].applicationCode).toBe(sub1.applicationCode);
      expect(adminApps[0].fullName).toBe('তানভীর আহমেদ');

      // 3. Duplicate mobile & NID rejected
      let mobileDupErr: unknown = null;
      try {
        await submitApplicationD1(db, {
          jobId: 'job_sales_01',
          fullName: 'Other Name',
          mobile: '01712345678',
          nidNumber: '1999987654321',
          presentAddress: 'Agrabad, Chattogram',
          educationLevel: 'Honors',
        });
      } catch (err) {
        mobileDupErr = err;
      }
      expect(mobileDupErr instanceof RecruitmentD1Error).toBe(true);
      expect((mobileDupErr as RecruitmentD1Error).code).toBe('DUPLICATE_MOBILE');

      let nidDupErr: unknown = null;
      try {
        await submitApplicationD1(db, {
          jobId: 'job_sales_01',
          fullName: 'Other Name 2',
          mobile: '01812345678',
          nidNumber: '1998 1234 56789',
          presentAddress: 'Agrabad, Chattogram',
          educationLevel: 'Honors',
        });
      } catch (err) {
        nidDupErr = err;
      }
      expect(nidDupErr instanceof RecruitmentD1Error).toBe(true);
      expect((nidDupErr as RecruitmentD1Error).code).toBe('DUPLICATE_NID');

      // 4. Create Exam Template + schedule candidate Exam & Interview
      const createdExam = await upsertJobExamD1(
        db,
        'exam_sales_written',
        {
          title: 'লিখিত ও মৌখিক মূল্যায়ন',
          jobId: 'job_sales_01',
          jobTitle: 'শোরুম সেলস অফিসার',
          examDate: deadline,
          startTime: '10:00 AM',
          endTime: '11:30 AM',
          duration: '৯০ মিনিট',
          location: 'প্রধান কার্যালয়, চট্টগ্রাম',
          examType: 'Written + Viva',
          totalMarks: 100,
          passMarks: 50,
        },
        'mdmahmudulhashan0@gmail.com'
      );
      expect(createdExam.id).toBe('exam_sales_written');
      expect((await queryJobExamsD1(db)).length).toBe(1);

      const updatedApp = await updateApplicationD1(db, sub1.id, {
        status: 'Interview',
        shortlisted: true,
        adminNotes: 'অভিজ্ঞতা ভালো, সরাসরি সাক্ষাৎকারের জন্য ডাকা হয়েছে।',
        exam: {
          examId: 'exam_sales_written',
          examTitle: 'লিখিত ও মৌখিক মূল্যায়ন',
          examDate: deadline,
          examTime: '10:00 AM – 11:30 AM',
          examLocation: 'প্রধান কার্যালয়, চট্টগ্রাম',
        },
        interview: {
          interviewDate: deadline,
          interviewTime: '03:00 PM',
          interviewLocation: 'জিইসি বোর্ড রুম',
          interviewStatus: 'scheduled',
        },
      });
      expect(updatedApp?.status).toBe('Interview');

      // 5. Public Zero-PII status tracker lookup works and strips PII
      const statusOk = await lookupApplicationStatusD1(db, sub1.applicationCode, '01712345678');
      expect(statusOk.ok).toBe(true);
      if (statusOk.ok) {
        expect(statusOk.summary.status).toBe('Interview');
        expect(statusOk.summary.examDate).toBe(deadline);
        expect(statusOk.summary.interviewTime).toBe('03:00 PM');
        expect('fullName' in statusOk.summary).toBe(false);
        expect('mobile' in statusOk.summary).toBe(false);
        expect('nidNumber' in statusOk.summary).toBe(false);
        expect('adminNotes' in statusOk.summary).toBe(false);
      }

      const statusWrongMob = await lookupApplicationStatusD1(db, sub1.applicationCode, '01900000000');
      expect(statusWrongMob).toEqual({ ok: false, code: 'MOBILE_MISMATCH' });

      // 6. Legacy application auto-ingest via fallbackApplication
      const ingestedLegacy = await updateApplicationD1(db, 'legacy_app_09', {
        status: 'Shortlisted',
        shortlisted: true,
        fallbackApplication: {
          id: 'legacy_app_09',
          applicationCode: `SN-JOB-${year}-00999`,
          jobId: 'job_sales_01',
          jobSlug: 'showroom-sales-officer',
          jobTitle: 'শোরুম সেলস অফিসার',
          jobCategory: 'Showroom Sales',
          fullName: 'সাব্বির হোসেন',
          mobile: '01611223344',
          presentAddress: 'হালিশহর, চট্টগ্রাম',
          educationLevel: 'BBA',
          status: 'Submitted',
        },
      });
      expect(ingestedLegacy?.applicationCode).toBe(`SN-JOB-${year}-00999`);
      expect(ingestedLegacy?.status).toBe('Shortlisted');

      // 7. Deleting application removes locks so candidate can apply again, and advances monotonically past ingested 00999
      await deleteApplicationD1(db, sub1.id);
      const afterDeleteLookup = await lookupApplicationStatusD1(db, sub1.applicationCode, '01712345678');
      expect(afterDeleteLookup).toEqual({ ok: false, code: 'NOT_FOUND' });

      const reapplied = await submitApplicationD1(db, {
        jobId: 'job_sales_01',
        fullName: 'তানভীর আহমেদ',
        mobile: '01712345678',
        nidNumber: '1998123456789',
        presentAddress: 'নাসিরাবাদ, চট্টগ্রাম',
        educationLevel: 'HSC / সমমান',
      });
      expect(reapplied.applicationCode).toBe(`SN-JOB-${year}-01000`);

      await deleteJobExamD1(db, 'exam_sales_written');
      expect((await queryJobExamsD1(db)).length).toBe(0);
    } finally {
      close();
    }
  });
});
