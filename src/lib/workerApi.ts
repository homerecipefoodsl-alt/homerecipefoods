export class WorkerApiError extends Error {
  code: string;
  status: number;

  constructor(code: string, message: string, status = 500) {
    super(message);
    this.name = 'WorkerApiError';
    this.code = code;
    this.status = status;
  }
}

export interface WorkerSessionUser {
  uid: string;
  email: string;
  username?: string;
  displayName?: string;
  role: string;
  permissions: string[];
  isSuperAdmin?: boolean;
  isPrimarySuperAdmin?: boolean;
}

function mapFriendlyApiErrorMessage(status: number, code: string, fallbackMessage: string): string {
  if (status === 401 || code === 'UNAUTHORIZED') {
    return 'আপনার লগইন সেশন শেষ হয়ে গেছে। অনুগ্রহ করে পুনরায় লগইন করুন।';
  }
  if (code === 'ACCOUNT_DISABLED') {
    return 'এই অ্যাডমিন বা স্টাফ অ্যাকাউন্টটি নিষ্ক্রিয় বা সাসপেন্ড করা হয়েছে।';
  }
  if (code === 'PASSWORD_ENROLLMENT_REQUIRED') {
    return 'এই অ্যাকাউন্টটির পাসওয়ার্ড এখনো D1-এ সেট করা হয়নি। সুপার অ্যাডমিনের মাধ্যমে পাসওয়ার্ড রিসেট করুন অথবা Firebase পাসওয়ার্ড দিয়ে লগইন করুন।';
  }
  if (status === 403 || code === 'PERMISSION_DENIED') {
    return 'এই কাজটি করার জন্য আপনার পর্যাপ্ত প্রশাসনিক অনুমতি নেই।';
  }
  if (status === 429) {
    return 'অনুরোধের সীমা অতিক্রম করেছে। অনুগ্রহ করে কয়েক সেকেন্ড অপেক্ষা করে আবার চেষ্টা করুন।';
  }
  if (code === 'D1_NOT_CONFIGURED') {
    return 'Cloudflare Worker-এ D1 ডাটাবেজ বাইন্ডিং (DB) যুক্ত নেই (d1_not_configured)। Dashboard → Worker → Settings → Bindings-এ D1 বাইন্ডিং যুক্ত করুন অথবা wrangler.jsonc-এ d1_databases যোগ করে ডিপ্লয় করুন।';
  }
  if (code === 'SESSION_SECRET_MISSING') {
    return 'Cloudflare Worker-এ SESSION_SECRET ভ্যারিয়েবলটি কনফিগার করা নেই। কমপক্ষে ১৬ অক্ষরের SESSION_SECRET সেট করুন।';
  }
  if (status >= 500 || code === 'D1_QUERY_ERROR') {
    return `সার্ভার বা D1 ডাটাবেজে ত্রুটি হয়েছে (${code}): ${fallbackMessage}`;
  }
  return fallbackMessage;
}

async function workerApiFetch<T>(
  url: string,
  options?: {
    method?: 'GET' | 'POST' | 'PATCH' | 'DELETE';
    body?: unknown;
    bearerToken?: string;
  }
): Promise<T> {
  const headers: Record<string, string> = {};
  if (options?.body !== undefined) {
    headers['Content-Type'] = 'application/json';
  }
  if (options?.bearerToken) {
    headers.Authorization = `Bearer ${options.bearerToken}`;
  }

  let resp: Response;
  try {
    resp = await fetch(url, {
      method: options?.method ?? 'GET',
      credentials: 'include',
      headers,
      body: options?.body !== undefined ? JSON.stringify(options.body) : undefined,
      cache: 'no-store',
    });
  } catch {
    throw new WorkerApiError(
      'NETWORK_ERROR',
      'সার্ভারের সাথে সংযোগ স্থাপন করা যায়নি। আপনার ইন্টারনেট সংযোগ পরীক্ষা করে আবার চেষ্টা করুন।',
      0
    );
  }

  const data = (await resp.json().catch(() => ({}))) as Record<string, unknown>;
  if (!resp.ok || data.ok === false) {
    const code = typeof data.code === 'string' ? data.code : `HTTP_${resp.status}`;
    const rawMsg =
      typeof data.message === 'string' && data.message.trim()
        ? data.message.trim()
        : `Server request failed (${resp.status}).`;
    throw new WorkerApiError(code, mapFriendlyApiErrorMessage(resp.status, code, rawMsg), resp.status);
  }

  return data as T;
}

export async function loginAdminSession(
  identifier: string,
  password: string
): Promise<{ ok: true; user: WorkerSessionUser; expiresAt: string }> {
  return workerApiFetch('/api/auth/login', {
    method: 'POST',
    body: { identifier, password },
  });
}

export async function logoutAdminSession(): Promise<{ ok: true }> {
  return workerApiFetch('/api/auth/logout', { method: 'POST' });
}

export async function fetchCurrentAdminSession(
  bearerToken?: string
): Promise<{ ok: true; user: WorkerSessionUser }> {
  return workerApiFetch('/api/auth/me', { method: 'GET', bearerToken });
}

export async function setAdminPassword(params: {
  targetUidOrEmail?: string;
  newPassword: string;
  bearerToken?: string;
}): Promise<{ ok: true }> {
  return workerApiFetch('/api/auth/set-password', {
    method: 'POST',
    body: {
      ...(params.targetUidOrEmail ? { targetUidOrEmail: params.targetUidOrEmail } : {}),
      newPassword: params.newPassword,
    },
    bearerToken: params.bearerToken,
  });
}

export async function fetchProductsFromWorker(options?: {
  includeHidden?: boolean;
  category?: string;
  search?: string;
  bearerToken?: string;
}): Promise<{ ok: true; items: Record<string, unknown>[]; total: number }> {
  const params = new URLSearchParams();
  if (options?.includeHidden) params.set('includeHidden', '1');
  if (options?.category) params.set('category', options.category);
  if (options?.search) params.set('search', options.search);
  const qs = params.toString();
  return workerApiFetch(`/api/products${qs ? `?${qs}` : ''}`, {
    method: 'GET',
    bearerToken: options?.bearerToken,
  });
}

export async function saveProductToWorker(
  id: string,
  data: Record<string, unknown>,
  isNew = false,
  bearerToken?: string
): Promise<{ ok: true; item: Record<string, unknown> }> {
  return workerApiFetch(isNew ? '/api/products' : `/api/products/${encodeURIComponent(id)}`, {
    method: isNew ? 'POST' : 'PATCH',
    body: { ...data, id },
    bearerToken,
  });
}

export async function deleteProductFromWorker(
  id: string,
  bearerToken?: string
): Promise<{ ok: true; deletedId: string }> {
  return workerApiFetch(`/api/products/${encodeURIComponent(id)}`, {
    method: 'DELETE',
    bearerToken,
  });
}

export async function fetchCategoriesFromWorker(
  includeHidden = false,
  bearerToken?: string
): Promise<{ ok: true; items: Record<string, unknown>[] }> {
  return workerApiFetch(`/api/categories${includeHidden ? '?includeHidden=1' : ''}`, {
    method: 'GET',
    bearerToken,
  });
}

export async function fetchOutletsFromWorker(
  includeHidden = false,
  bearerToken?: string
): Promise<{ ok: true; items: Record<string, unknown>[] }> {
  return workerApiFetch(`/api/outlets${includeHidden ? '?includeHidden=1' : ''}`, {
    method: 'GET',
    bearerToken,
  });
}

export interface AdminDirectoryRecord {
  id: string;
  uid: string;
  email: string;
  username?: string;
  name?: string;
  displayName?: string;
  display_name?: string;
  phone?: string;
  managerId?: string;
  manager_id?: string;
  managerTitle?: string;
  manager_title?: string;
  role: string;
  permissions: string[];
  active?: boolean;
  isActive?: boolean;
  status: string;
  passwordConfigured?: boolean;
  createdBy?: string;
  addedByEmail?: string;
  createdAt?: string;
  updatedAt?: string;
  lastLoginAt?: string;
}

export async function fetchAdminsFromWorker(
  bearerToken?: string
): Promise<{ ok: true; items: AdminDirectoryRecord[] }> {
  return workerApiFetch('/api/admins', {
    method: 'GET',
    bearerToken,
  });
}

export async function upsertAdminInWorker(
  payload: Record<string, unknown>,
  bearerToken?: string
): Promise<{ ok: true; item?: AdminDirectoryRecord; uid?: string }> {
  return workerApiFetch('/api/admins', {
    method: 'POST',
    body: payload,
    bearerToken,
  });
}

export async function updateAdminInWorker(
  idOrEmail: string,
  payload: Record<string, unknown>,
  bearerToken?: string
): Promise<{ ok: true; item?: AdminDirectoryRecord }> {
  return workerApiFetch(`/api/admins/${encodeURIComponent(idOrEmail)}`, {
    method: 'PATCH',
    body: payload,
    bearerToken,
  });
}

export async function deleteAdminInWorker(
  idOrEmail: string,
  bearerToken?: string
): Promise<{ ok: true; deleted?: boolean }> {
  return workerApiFetch(`/api/admins/${encodeURIComponent(idOrEmail)}`, {
    method: 'DELETE',
    bearerToken,
  });
}

export async function fetchComplaintsFromWorker(
  bearerToken?: string
): Promise<{ ok: true; items: Record<string, unknown>[] }> {
  return workerApiFetch('/api/complaints', {
    method: 'GET',
    bearerToken,
  });
}

export async function submitComplaintToWorker(payload: {
  id?: string;
  referenceCode?: string;
  customerName: string;
  phone: string;
  email?: string;
  category: string;
  showroomId?: string;
  showroomName?: string;
  message: string;
  attachmentImage?: string;
}): Promise<{ ok: true; id: string; referenceCode: string }> {
  return workerApiFetch('/api/complaints', {
    method: 'POST',
    body: payload,
  });
}

export async function updateComplaintInWorker(
  id: string,
  payload: {
    status?: string;
    priority?: string;
    adminNote?: string;
    complaint?: Record<string, unknown>;
  },
  bearerToken?: string
): Promise<{ ok: true; item: Record<string, unknown> }> {
  return workerApiFetch(`/api/complaints/${encodeURIComponent(id)}`, {
    method: 'PATCH',
    body: payload,
    bearerToken,
  });
}

export async function deleteComplaintInWorker(
  id: string,
  bearerToken?: string
): Promise<{ ok: true; deletedId: string }> {
  return workerApiFetch(`/api/complaints/${encodeURIComponent(id)}`, {
    method: 'DELETE',
    bearerToken,
  });
}

export async function submitContactToWorker(payload: {
  name: string;
  phone?: string;
  email?: string;
  message: string;
}): Promise<{ ok: true; id: string; referenceCode: string }> {
  return workerApiFetch('/api/contact', {
    method: 'POST',
    body: payload,
  });
}

export async function fetchJobsFromWorker(
  includeHidden = false,
  bearerToken?: string
): Promise<{ ok: true; items: Record<string, unknown>[]; inactiveIds?: string[] }> {
  return workerApiFetch(`/api/jobs${includeHidden ? '?includeHidden=1' : ''}`, {
    method: 'GET',
    bearerToken,
  });
}

export async function fetchJobDetailFromWorker(
  slugOrId: string,
  includeHidden = false,
  bearerToken?: string
): Promise<{ ok: true; item: Record<string, unknown> }> {
  return workerApiFetch(
    `/api/jobs/${encodeURIComponent(slugOrId)}${includeHidden ? '?includeHidden=1' : ''}`,
    {
      method: 'GET',
      bearerToken,
    }
  );
}

export async function saveJobToWorker(
  id: string,
  data: Record<string, unknown>,
  options?: {
    isNew?: boolean;
    fallbackJob?: Record<string, unknown>;
    bearerToken?: string;
  }
): Promise<{ ok: true; id: string; item: Record<string, unknown> }> {
  const isNew = Boolean(options?.isNew);
  return workerApiFetch(isNew ? '/api/jobs' : `/api/jobs/${encodeURIComponent(id)}`, {
    method: isNew ? 'POST' : 'PATCH',
    body: {
      ...data,
      id,
      ...(options?.fallbackJob ? { fallbackJob: options.fallbackJob } : {}),
    },
    bearerToken: options?.bearerToken,
  });
}

export async function deleteJobFromWorker(
  id: string,
  options?: {
    hardDelete?: boolean;
    fallbackJob?: Record<string, unknown>;
    bearerToken?: string;
  }
): Promise<{ ok: true; deletedId: string; mode?: string }> {
  return workerApiFetch(
    `/api/jobs/${encodeURIComponent(id)}${options?.hardDelete ? '?hard=1' : ''}`,
    {
      method: 'DELETE',
      body: options?.fallbackJob ? { fallbackJob: options.fallbackJob } : undefined,
      bearerToken: options?.bearerToken,
    }
  );
}

export async function fetchApplicationsFromWorker(
  bearerToken?: string
): Promise<{ ok: true; items: Record<string, unknown>[] }> {
  return workerApiFetch('/api/applications', {
    method: 'GET',
    bearerToken,
  });
}

export async function submitApplicationToWorker(
  payload: Record<string, unknown>
): Promise<{ ok: true; id: string; applicationCode: string; item: Record<string, unknown> }> {
  return workerApiFetch('/api/applications', {
    method: 'POST',
    body: payload,
  });
}

export async function updateApplicationInWorker(
  id: string,
  payload: Record<string, unknown>,
  bearerToken?: string
): Promise<{ ok: true; id: string; item: Record<string, unknown> }> {
  return workerApiFetch(`/api/applications/${encodeURIComponent(id)}`, {
    method: 'PATCH',
    body: payload,
    bearerToken,
  });
}

export async function deleteApplicationInWorker(
  id: string,
  payload?: {
    applicationCode?: string;
    jobId?: string;
    mobile?: string;
    nidNumber?: string;
  },
  bearerToken?: string
): Promise<{ ok: true; deletedId: string }> {
  return workerApiFetch(`/api/applications/${encodeURIComponent(id)}`, {
    method: 'DELETE',
    body: payload,
    bearerToken,
  });
}

export async function lookupApplicationStatusFromWorker(
  code: string,
  mobile: string
): Promise<{ ok: true; summary: Record<string, unknown> }> {
  return workerApiFetch('/api/applications/status', {
    method: 'POST',
    body: { code, mobile },
  });
}

export async function fetchJobExamsFromWorker(
  bearerToken?: string
): Promise<{ ok: true; items: Record<string, unknown>[] }> {
  return workerApiFetch('/api/job-exams', {
    method: 'GET',
    bearerToken,
  });
}

export async function saveJobExamToWorker(
  payload: Record<string, unknown>,
  bearerToken?: string
): Promise<{ ok: true; id: string; item: Record<string, unknown> }> {
  return workerApiFetch('/api/job-exams', {
    method: 'POST',
    body: payload,
    bearerToken,
  });
}

export async function deleteJobExamFromWorker(
  id: string,
  bearerToken?: string
): Promise<{ ok: true; deletedId: string }> {
  return workerApiFetch(`/api/job-exams/${encodeURIComponent(id)}`, {
    method: 'DELETE',
    bearerToken,
  });
}
