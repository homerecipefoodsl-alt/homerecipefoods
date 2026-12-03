import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  BadgeCheck,
  CheckCircle2,
  Edit3,
  Eye,
  EyeOff,
  KeyRound,
  Mail,
  Plus,
  RefreshCw,
  Search,
  Shield,
  ShieldCheck,
  SlidersHorizontal,
  Trash2,
  UserCheck,
  UserX,
  Users,
  X,
} from 'lucide-react';
import {
  collection,
  deleteField,
  doc,
  onSnapshot,
  orderBy,
  query,
  serverTimestamp,
  writeBatch,
} from 'firebase/firestore';
import {
  PRIMARY_SUPER_ADMIN_EMAIL,
  isProtectedSuperAdminEmail,
  useStore,
} from '../../context/StoreContext';
import {
  AdminAuthError,
  type VerifiedWriteSession,
  ensureVerifiedAdminWriteSession,
  fetchCollectionFromServer,
  fetchDocFromServer,
  formatAdminFirestoreError,
  hasValidFirestoreTimestamp,
  isValidFirestoreId,
} from '../../lib/adminDb';
import {
  auth,
  db,
  firebaseConnectionStatus,
  firebaseMissingFields,
  firebasePublicInfo,
  requireDb,
} from '../../lib/firebase';
import { tryFirestoreMirror } from '../../lib/r2Store';
import {
  deleteAdminInWorker,
  fetchAdminsFromWorker,
  updateAdminInWorker,
  upsertAdminInWorker,
  type AdminDirectoryRecord,
} from '../../lib/workerApi';
import { timestampToMillis } from '../../../shared/r2CatalogStore';
import {
  ALL_PERMISSION_DEFINITIONS,
  DEFAULT_ROLE_PERMISSIONS,
  isSuperAdminRole,
  type AccountStatus,
  type PermissionKey,
  type RbacRoleEntry,
  type StaffRole,
  type UserAccount,
  type UserRole,
} from '../../types';

const ROLE_LABEL: Record<UserRole, string> = {
  primary_super_admin: 'Primary Super Admin',
  super_admin: 'Super Admin',
  admin: 'Admin',
  manager: 'Manager',
  editor: 'Editor',
  moderator: 'Moderator',
  support_agent: 'Staff / Support Agent',
  customer: 'Customer',
};

const ALLOWED_ADMIN_RECORD_KEYS = new Set<string>([
  'uid',
  'email',
  'username',
  'name',
  'display_name',
  'phone',
  'manager_id',
  'manager_title',
  'permissions',
  'role',
  'active',
  'isActive',
  'status',
  'created_by',
  'created_at',
  'updated_at',
  'last_login_at',
]);

function buildNormalizedAdminUpdatePayload(params: {
  existingData: Record<string, unknown>;
  uid: string;
  email: string;
  fallbackDisplayName: string;
  fallbackCreatorEmail: string;
  now: ReturnType<typeof serverTimestamp>;
  patch: Record<string, unknown>;
}): Record<string, unknown> {
  const { existingData, uid, email, fallbackDisplayName, fallbackCreatorEmail, now, patch } = params;
  const hasLegacyFields =
    'displayName' in existingData ||
    'isOnline' in existingData ||
    'createdAt' in existingData ||
    'updatedAt' in existingData ||
    !('username' in existingData) ||
    !('display_name' in existingData) ||
    !('active' in existingData) ||
    !('created_at' in existingData);

  if (!hasLegacyFields) {
    const out: Record<string, unknown> = { ...patch, updated_at: now };
    for (const key of Object.keys(existingData)) {
      if (!ALLOWED_ADMIN_RECORD_KEYS.has(key) && !(key in out)) {
        out[key] = deleteField();
      }
    }
    return out;
  }

  const existingDisplayName =
    (typeof existingData.display_name === 'string' && existingData.display_name.trim()) ||
    (typeof existingData.displayName === 'string' && existingData.displayName.trim()) ||
    fallbackDisplayName;
  const cleanDisplay = String(existingDisplayName || email.split('@')[0] || 'Staff')
    .trim()
    .slice(0, 120);
  const resolvedCreatedAt = hasValidFirestoreTimestamp(existingData.created_at)
    ? existingData.created_at
    : hasValidFirestoreTimestamp(existingData.createdAt)
    ? existingData.createdAt
    : now;

  const out: Record<string, unknown> = {
    uid: typeof existingData.uid === 'string' && existingData.uid ? existingData.uid : uid,
    email: email.trim().toLowerCase(),
    username: typeof existingData.username === 'string' ? existingData.username.slice(0, 64) : '',
    name:
      typeof existingData.name === 'string' && existingData.name.trim()
        ? existingData.name.trim().slice(0, 120)
        : cleanDisplay,
    display_name: cleanDisplay,
    role: typeof existingData.role === 'string' ? existingData.role : 'support_agent',
    active:
      typeof existingData.active === 'boolean'
        ? existingData.active
        : typeof existingData.isActive === 'boolean'
        ? existingData.isActive
        : existingData.status !== 'disabled' && existingData.status !== 'suspended',
    created_by:
      typeof existingData.created_by === 'string' && existingData.created_by.trim()
        ? existingData.created_by.trim().slice(0, 254)
        : fallbackCreatorEmail,
    created_at: resolvedCreatedAt,
    updated_at: now,
    ...patch,
  };

  for (const key of Object.keys(existingData)) {
    if (!ALLOWED_ADMIN_RECORD_KEYS.has(key) && !(key in out)) {
      out[key] = deleteField();
    }
  }
  return out;
}

const ALLOWED_USER_DOC_KEYS = new Set<string>([
  'uid',
  'email',
  'name',
  'displayName',
  'photoUrl',
  'phone',
  'managerId',
  'permissions',
  'role',
  'status',
  'createdBy',
  'createdAt',
  'updatedAt',
  'lastLoginAt',
]);

function buildNormalizedUserUpdatePayload(params: {
  existingData: Record<string, unknown>;
  uid: string;
  email: string;
  fallbackDisplayName: string;
  now: ReturnType<typeof serverTimestamp>;
  patch: Record<string, unknown>;
}): Record<string, unknown> {
  const { existingData, uid, email, fallbackDisplayName, now, patch } = params;
  const out: Record<string, unknown> = {
    ...patch,
    updatedAt: now,
  };
  if (typeof existingData.uid !== 'string' || !isValidFirestoreId(existingData.uid)) {
    out.uid = uid;
  }
  if (typeof existingData.email !== 'string' || !existingData.email.includes('@')) {
    out.email = email.trim().toLowerCase();
  }
  if (
    !('displayName' in out) &&
    (typeof existingData.displayName !== 'string' || existingData.displayName.trim().length < 1)
  ) {
    out.displayName = (fallbackDisplayName || email.split('@')[0] || 'User').trim().slice(0, 120);
  }
  if (!('photoUrl' in out) && typeof existingData.photoUrl !== 'string') {
    out.photoUrl = '';
  }
  if (!hasValidFirestoreTimestamp(existingData.createdAt)) {
    out.createdAt = now;
  }
  if (!hasValidFirestoreTimestamp(existingData.lastLoginAt)) {
    out.lastLoginAt = now;
  }
  for (const key of Object.keys(existingData)) {
    if (!ALLOWED_USER_DOC_KEYS.has(key) && !(key in out)) {
      out[key] = deleteField();
    }
  }
  return out;
}

const ALLOWED_RBAC_ROLE_DOC_KEYS = new Set<string>([
  'email',
  'uid',
  'username',
  'name',
  'displayName',
  'phone',
  'managerId',
  'managerTitle',
  'permissions',
  'role',
  'status',
  'addedByEmail',
  'createdBy',
  'createdAt',
  'updatedAt',
  'lastLoginAt',
]);

function buildNormalizedRbacUpdatePayload(params: {
  existingData: Record<string, unknown>;
  email: string;
  fallbackUid?: string;
  fallbackDisplayName: string;
  fallbackAddedByEmail: string;
  now: ReturnType<typeof serverTimestamp>;
  patch: Record<string, unknown>;
}): Record<string, unknown> {
  const {
    existingData,
    email,
    fallbackUid = '',
    fallbackDisplayName,
    fallbackAddedByEmail,
    now,
    patch,
  } = params;
  const out: Record<string, unknown> = {
    ...patch,
    updatedAt: now,
  };
  if (typeof existingData.email !== 'string' || !existingData.email.includes('@')) {
    out.email = email.trim().toLowerCase();
  }
  if (!('uid' in out) && typeof existingData.uid !== 'string') {
    out.uid = fallbackUid;
  }
  if (
    !('displayName' in out) &&
    (typeof existingData.displayName !== 'string' || existingData.displayName.trim().length < 1)
  ) {
    out.displayName = (fallbackDisplayName || email.split('@')[0] || 'Staff').trim().slice(0, 120);
  }
  if (!('addedByEmail' in out) && typeof existingData.addedByEmail !== 'string') {
    out.addedByEmail = fallbackAddedByEmail.slice(0, 254);
  }
  if (!hasValidFirestoreTimestamp(existingData.createdAt)) {
    out.createdAt = now;
  }
  for (const key of Object.keys(existingData)) {
    if (!ALLOWED_RBAC_ROLE_DOC_KEYS.has(key) && !(key in out)) {
      out[key] = deleteField();
    }
  }
  return out;
}

const PERMISSION_PRESETS: ReadonlyArray<{
  label: string;
  permissions: PermissionKey[];
}> = [
  {
    label: 'Catalog Manager',
    permissions: [
      'dashboard_view',
      'products_view',
      'products_add',
      'products_edit',
      'categories_manage',
      'reports_view',
    ],
  },
  {
    label: 'Content Editor',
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
  },
  {
    label: 'Support Moderator',
    permissions: [
      'dashboard_view',
      'complaints_manage',
      'chat_manage',
      'recruitment_manage',
      'reports_view',
    ],
  },
  {
    label: 'Showroom & Support Manager',
    permissions: [
      'dashboard_view',
      'products_view',
      'showrooms_manage',
      'complaints_manage',
      'chat_manage',
      'reports_view',
    ],
  },
  {
    label: 'Full Operations Manager',
    permissions: [
      'dashboard_view',
      'products_view',
      'products_add',
      'products_edit',
      'categories_manage',
      'showrooms_manage',
      'banners_manage',
      'complaints_manage',
      'chat_manage',
      'reports_view',
      'seo_manage',
    ],
  },
];

function generateUniqueManagerId(existingRoles: RbacRoleEntry[]): string {
  const year = new Date().getFullYear();
  const existingIds = new Set(
    existingRoles
      .map((r) => (r.managerId || '').trim().toUpperCase())
      .filter(Boolean)
  );
  const chars = '23456789ABCDEFGHJKLMNPQRSTUVWXYZ';
  for (let attempt = 0; attempt < 40; attempt += 1) {
    let suffix = '';
    for (let i = 0; i < 4; i += 1) {
      suffix += chars[Math.floor(Math.random() * chars.length)];
    }
    const candidate = `MGR-${year}-${suffix}`;
    if (!existingIds.has(candidate)) {
      return candidate;
    }
  }
  return `MGR-${year}-${Date.now().toString().slice(-4)}`;
}

function formatFirestoreDate(val: unknown): string {
  if (!val) return '—';
  try {
    if (typeof val === 'object' && val !== null && 'toDate' in val) {
      const fn = (val as { toDate?: () => Date }).toDate;
      if (typeof fn === 'function') {
        const d = fn();
        if (d instanceof Date && !Number.isNaN(d.getTime())) {
          return d.toLocaleDateString('en-GB', {
            day: '2-digit',
            month: 'short',
            year: 'numeric',
          });
        }
      }
    }
    if (typeof val === 'string') {
      const d = new Date(val);
      if (!Number.isNaN(d.getTime())) {
        return d.toLocaleDateString('en-GB', {
          day: '2-digit',
          month: 'short',
          year: 'numeric',
        });
      }
    }
  } catch {
    return '—';
  }
  return '—';
}

function getPermissionLabel(key: PermissionKey): string {
  return ALL_PERMISSION_DEFINITIONS.find((p) => p.key === key)?.label || key;
}

// ========================
// 9. ADMIN MANAGEMENT & ADD NEW USER
// ========================
function mapWorkerAdminToRbacEntry(item: AdminDirectoryRecord): RbacRoleEntry {
  const email = (item.email || '').trim().toLowerCase();
  return {
    email,
    uid: item.uid || '',
    username: item.username || '',
    name: item.name || item.displayName || item.display_name || email,
    displayName: item.displayName || item.display_name || item.name || email,
    phone: item.phone || '',
    managerId: item.managerId || item.manager_id || '',
    managerTitle: item.managerTitle || item.manager_title || '',
    role: (item.role || 'support_agent') as StaffRole,
    permissions: (Array.isArray(item.permissions) ? item.permissions : []) as PermissionKey[],
    status: (item.status || 'active') as AccountStatus,
    addedByEmail: item.addedByEmail || '',
    createdBy: item.createdBy || '',
    createdAt: item.createdAt || '',
    updatedAt: item.updatedAt || '',
    lastLoginAt: item.lastLoginAt || '',
  };
}

export function AdminRoleManagementPanel() {
  const { user, d1User, isSuperAdmin, isPrimarySuperAdmin, hasPermission, logAdminActivity } =
    useStore();
  const activeSession = user || d1User;
  const canManageManagers = isSuperAdmin || hasPermission('manager_manage');

  const [fsRoles, setFsRoles] = useState<RbacRoleEntry[]>([]);
  const [d1Roles, setD1Roles] = useState<RbacRoleEntry[]>([]);
  const [rolesError, setRolesError] = useState<string | null>(null);
  const [refreshingRoles, setRefreshingRoles] = useState(false);
  const [hasAdminCredentials, setHasAdminCredentials] = useState<boolean | null>(null);
  const [firebaseAdminReady, setFirebaseAdminReady] = useState<boolean | null>(null);
  const [serviceAccountStatus, setServiceAccountStatus] = useState<string | null>(null);
  const [serviceAccountMessage, setServiceAccountMessage] = useState<string | null>(null);
  const [checkingSdkStatus, setCheckingSdkStatus] = useState(false);

  const roles = useMemo(() => {
    const merged = new Map<string, RbacRoleEntry>();
    for (const r of fsRoles) {
      const key = (r?.email || '').trim().toLowerCase();
      if (key) merged.set(key, { ...r, email: key });
    }
    for (const r of d1Roles) {
      const key = (r?.email || '').trim().toLowerCase();
      if (!key) continue;
      const existing = merged.get(key);
      if (!existing) {
        merged.set(key, { ...r, email: key });
        continue;
      }
      const d1Ms = timestampToMillis(r.updatedAt || r.createdAt);
      const fsMs = timestampToMillis(existing.updatedAt || existing.createdAt);
      merged.set(
        key,
        d1Ms >= fsMs
          ? { ...existing, ...r, email: key }
          : { ...r, ...existing, email: key }
      );
    }
    return Array.from(merged.values()).sort(
      (a, b) =>
        timestampToMillis(b.updatedAt || b.createdAt) -
        timestampToMillis(a.updatedAt || a.createdAt)
    );
  }, [fsRoles, d1Roles]);

  // Add New User Form State
  const [creationMode, setCreationMode] = useState<'new_auth' | 'existing_auth'>('new_auth');
  const [allowSuperAdminCreation, setAllowSuperAdminCreation] = useState(false);
  const [roleInput, setRoleInput] = useState<StaffRole>('admin');
  const [nameInput, setNameInput] = useState('');
  const [emailInput, setEmailInput] = useState('');
  const [phoneInput, setPhoneInput] = useState('');
  const [usernameInput, setUsernameInput] = useState('');
  const [passwordInput, setPasswordInput] = useState('');
  const [confirmPasswordInput, setConfirmPasswordInput] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [showConfirmPassword, setShowConfirmPassword] = useState(false);
  const [managerIdInput, setManagerIdInput] = useState('');
  const [managerTitleInput, setManagerTitleInput] = useState('');
  const [statusInput, setStatusInput] = useState<AccountStatus>('active');
  const [selectedPermissions, setSelectedPermissions] = useState<PermissionKey[]>(
    DEFAULT_ROLE_PERMISSIONS.admin
  );

  // Filters & Feedback
  const [searchQuery, setSearchQuery] = useState('');
  const [roleFilter, setRoleFilter] = useState<string>('all');
  const [statusFilter, setStatusFilter] = useState<string>('all');
  const [saving, setSaving] = useState(false);
  const [feedback, setFeedback] = useState<{ type: 'ok' | 'err'; text: string } | null>(null);

  // Modals: View / Edit / Role / Permissions / Password Reset / Delete
  const [viewingEntry, setViewingEntry] = useState<RbacRoleEntry | null>(null);
  const [editingEntry, setEditingEntry] = useState<RbacRoleEntry | null>(null);
  const [editMode, setEditMode] = useState<'full' | 'role' | 'permissions'>('full');
  const [editName, setEditName] = useState('');
  const [editPhone, setEditPhone] = useState('');
  const [editUsername, setEditUsername] = useState('');
  const [editManagerId, setEditManagerId] = useState('');
  const [editManagerTitle, setEditManagerTitle] = useState('');
  const [editRole, setEditRole] = useState<StaffRole>('manager');
  const [editStatus, setEditStatus] = useState<AccountStatus>('active');
  const [editNewPassword, setEditNewPassword] = useState('');
  const [editShowPassword, setEditShowPassword] = useState(false);
  const [editPermissions, setEditPermissions] = useState<PermissionKey[]>([]);
  const [editSaving, setEditSaving] = useState(false);

  const [resetTargetEntry, setResetTargetEntry] = useState<RbacRoleEntry | null>(null);
  const [resetNewPassword, setResetNewPassword] = useState('');
  const [resetConfirmPassword, setResetConfirmPassword] = useState('');
  const [resetShowPassword, setResetShowPassword] = useState(false);
  const [resetBusy, setResetBusy] = useState(false);

  const [deletingEntry, setDeletingEntry] = useState<RbacRoleEntry | null>(null);
  const [deleteLoading, setDeleteLoading] = useState(false);
  const [actionBusyEmail, setActionBusyEmail] = useState<string | null>(null);

  const refreshRolesDirectory = useCallback(async () => {
    if (!canManageManagers) return;
    setRefreshingRoles(true);
    setRolesError(null);
    let d1Succeeded = false;
    try {
      const idToken = await auth?.currentUser?.getIdToken().catch(() => undefined);
      try {
        const workerRes = await fetchAdminsFromWorker(idToken);
        if (workerRes?.ok && Array.isArray(workerRes.items)) {
          setD1Roles(workerRes.items.map(mapWorkerAdminToRbacEntry));
          d1Succeeded = true;
        }
      } catch (workerErr) {
        if (!db) {
          throw workerErr;
        }
      }

      if (db) {
        try {
          const snap = await fetchCollectionFromServer(
            query(collection(db, 'rbac_roles'), orderBy('updatedAt', 'desc'))
          );
          setFsRoles(snap.docs.map((d) => d.data() as RbacRoleEntry));
        } catch (fsErr) {
          if (!d1Succeeded) {
            throw fsErr;
          }
        }
      }
    } catch (err) {
      setRolesError(
        formatAdminFirestoreError(err, 'rbac_roles_refresh', {
          collection: 'rbac_roles',
          operation: 'READ',
        })
      );
    } finally {
      setRefreshingRoles(false);
    }
  }, [canManageManagers]);

  useEffect(() => {
    if (!canManageManagers) {
      setFsRoles([]);
      setD1Roles([]);
      setRolesError(null);
      return;
    }

    void refreshRolesDirectory();

    if (!db) return;
    const unsub = onSnapshot(
      query(collection(db, 'rbac_roles'), orderBy('updatedAt', 'desc')),
      (snap) => {
        setFsRoles(snap.docs.map((d) => d.data() as RbacRoleEntry));
        setRolesError(null);
      },
      (err) => {
        console.warn('Firestore rbac_roles listener warning (D1 primary active):', err);
      }
    );
    return () => unsub();
  }, [canManageManagers, refreshRolesDirectory]);

  const refreshAdminSdkStatus = useCallback(async () => {
    if (!user && !d1User) return;
    setCheckingSdkStatus(true);
    try {
      const idToken = await auth?.currentUser?.getIdToken().catch(() => undefined);
      const headers: Record<string, string> = {};
      if (idToken) {
        headers.Authorization = `Bearer ${idToken}`;
      }
      const resp = await fetch('/api/auth/session-init', {
        method: 'POST',
        credentials: 'include',
        headers,
      });
      if (!resp.ok) {
        setHasAdminCredentials(false);
        setFirebaseAdminReady(false);
        setServiceAccountStatus('probe_error');
        setServiceAccountMessage(
          `Admin SDK capability probe returned HTTP ${resp.status}. Verify Worker deployment or login session.`
        );
        return;
      }
      const data = (await resp.json()) as {
        hasAdminCredentials?: boolean;
        firebaseAdminReady?: boolean;
        d1Ready?: boolean;
        serviceAccountStatus?: string;
        serviceAccountMessage?: string;
      };
      const ready = Boolean(data.hasAdminCredentials || data.d1Ready);
      setHasAdminCredentials(ready);
      setFirebaseAdminReady(
        typeof data.firebaseAdminReady === 'boolean' ? data.firebaseAdminReady : ready
      );
      setServiceAccountStatus(
        typeof data.serviceAccountStatus === 'string'
          ? data.serviceAccountStatus
          : ready
          ? 'ready'
          : 'missing_secret'
      );
      setServiceAccountMessage(
        typeof data.serviceAccountMessage === 'string' ? data.serviceAccountMessage : null
      );
    } catch {
      setHasAdminCredentials(false);
      setFirebaseAdminReady(false);
      setServiceAccountStatus('probe_error');
      setServiceAccountMessage(
        'Could not reach /api/auth/session-init to verify server authentication status.'
      );
    } finally {
      setCheckingSdkStatus(false);
    }
  }, [user, d1User]);

  useEffect(() => {
    void refreshAdminSdkStatus();
  }, [refreshAdminSdkStatus]);

  useEffect(() => {
    if (!isSuperAdmin && roleInput !== 'manager') {
      setRoleInput('manager');
      setSelectedPermissions(DEFAULT_ROLE_PERMISSIONS.manager);
    }
  }, [isSuperAdmin, roleInput]);

  useEffect(() => {
    if (roleInput === 'manager' && !managerIdInput) {
      setManagerIdInput(generateUniqueManagerId(roles));
    }
  }, [roleInput, roles, managerIdInput]);

  // All hooks MUST run before any conditional return to satisfy React Rules of Hooks
  const filteredRoles = useMemo(() => {
    return roles.filter((r) => {
      if (!r) return false;
      if (roleFilter !== 'all' && r.role !== roleFilter) return false;
      if (statusFilter !== 'all' && r.status !== statusFilter) return false;
      if (searchQuery.trim()) {
        const q = searchQuery.trim().toLowerCase();
        return (
          (r.email || '').toLowerCase().includes(q) ||
          (r.displayName || r.name || '').toLowerCase().includes(q) ||
          (r.username || '').toLowerCase().includes(q) ||
          (r.managerId || '').toLowerCase().includes(q) ||
          (r.managerTitle || '').toLowerCase().includes(q) ||
          (r.phone || '').toLowerCase().includes(q)
        );
      }
      return true;
    });
  }, [roles, roleFilter, statusFilter, searchQuery]);

  if (!canManageManagers) {
    return null;
  }

  const handleRoleSelectChange = (nextRole: StaffRole) => {
    if (!isSuperAdmin) {
      setRoleInput('manager');
      setSelectedPermissions(DEFAULT_ROLE_PERMISSIONS.manager);
      return;
    }
    if (nextRole === 'super_admin' && (!isPrimarySuperAdmin || !allowSuperAdminCreation)) {
      return;
    }
    setRoleInput(nextRole);
    setSelectedPermissions(DEFAULT_ROLE_PERMISSIONS[nextRole]);
    if (nextRole === 'manager' && !managerIdInput) {
      setManagerIdInput(generateUniqueManagerId(roles));
    }
  };

  const handleSuperAdminOptInToggle = (checked: boolean) => {
    if (!isPrimarySuperAdmin) return;
    setAllowSuperAdminCreation(checked);
    if (!checked && roleInput === 'super_admin') {
      setRoleInput('admin');
      setSelectedPermissions(DEFAULT_ROLE_PERMISSIONS.admin);
    }
  };

  const toggleCreatePermission = (perm: PermissionKey) => {
    if (roleInput === 'super_admin') return;
    if (!isSuperAdmin && perm === 'admin_manage') return;
    setSelectedPermissions((prev) =>
      prev.includes(perm) ? prev.filter((p) => p !== perm) : [...prev, perm]
    );
  };

  const toggleEditPermission = (perm: PermissionKey) => {
    if (editRole === 'super_admin') return;
    if (!isSuperAdmin && perm === 'admin_manage') return;
    setEditPermissions((prev) =>
      prev.includes(perm) ? prev.filter((p) => p !== perm) : [...prev, perm]
    );
  };

  const handleAddUser = async (e: React.FormEvent) => {
    e.preventDefault();
    const effectiveRole: StaffRole = isSuperAdmin ? roleInput : 'manager';

    if (
      effectiveRole === 'super_admin' &&
      (!isPrimarySuperAdmin || !allowSuperAdminCreation)
    ) {
      setFeedback({
        type: 'err',
        text: 'Creating a Super Admin is disabled by default unless the primary Super Admin explicitly enables permission.',
      });
      return;
    }

    const cleanEmail = emailInput.trim().toLowerCase();
    const cleanName = nameInput.trim();
    const cleanPhone = phoneInput.trim().slice(0, 40);
    const cleanUsername = usernameInput
      .trim()
      .toLowerCase()
      .replace(/[^a-z0-9_-]/g, '');
    const cleanManagerId =
      effectiveRole === 'manager'
        ? (managerIdInput.trim() || generateUniqueManagerId(roles)).toUpperCase()
        : '';
    const cleanManagerTitle =
      effectiveRole === 'manager' ? managerTitleInput.trim().slice(0, 100) : '';

    if (!cleanName) {
      setFeedback({ type: 'err', text: 'Full Name is required.' });
      return;
    }
    if (!cleanEmail || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(cleanEmail)) {
      setFeedback({ type: 'err', text: 'Please enter a valid email address.' });
      return;
    }
    if (
      isProtectedSuperAdminEmail(cleanEmail) ||
      roles.some((r) => (r.email || '').toLowerCase() === cleanEmail)
    ) {
      setFeedback({ type: 'err', text: 'এই email দিয়ে ইতিমধ্যে একটি account রয়েছে।' });
      return;
    }
    if (cleanUsername && cleanUsername === 'mahmud') {
      setFeedback({ type: 'err', text: 'Username "mahmud" is reserved.' });
      return;
    }
    if (
      cleanUsername &&
      roles.some((r) => (r.username || '').toLowerCase() === cleanUsername)
    ) {
      setFeedback({
        type: 'err',
        text: `Username "@${cleanUsername}" is already in use.`,
      });
      return;
    }
    if (effectiveRole === 'manager') {
      if (!/^[A-Za-z0-9_-]{3,40}$/.test(cleanManagerId)) {
        setFeedback({
          type: 'err',
          text: 'Manager ID must be 3–40 characters using letters, numbers, - or _.',
        });
        return;
      }
      if (
        roles.some(
          (r) => (r.managerId || '').trim().toUpperCase() === cleanManagerId
        )
      ) {
        setFeedback({
          type: 'err',
          text: `Manager ID "${cleanManagerId}" is already assigned. Click Regenerate.`,
        });
        return;
      }
    }
    if (creationMode === 'new_auth') {
      if (!isSuperAdmin) {
        setFeedback({
          type: 'err',
          text: 'Only a verified Super Admin can create new Firebase Authentication user accounts.',
        });
        return;
      }
      if (passwordInput.length < 8) {
        setFeedback({
          type: 'err',
          text: 'Password must be at least 8 characters.',
        });
        return;
      }
      if (passwordInput !== confirmPasswordInput) {
        setFeedback({
          type: 'err',
          text: 'Password and Confirm Password do not match.',
        });
        return;
      }
    }

    const sanitizedPermissions =
      isSuperAdminRole(effectiveRole)
        ? DEFAULT_ROLE_PERMISSIONS.primary_super_admin
        : selectedPermissions.filter((p) => isSuperAdmin || p !== 'admin_manage');

    setSaving(true);
    setFeedback(null);

    let createdUid = '';
    let successHeadline = '';
    let authSession: VerifiedWriteSession | null = null;

    try {
      authSession = await ensureVerifiedAdminWriteSession({
        hasPermission,
        requiredPermission: isSuperAdmin ? 'admin_manage' : 'manager_manage',
        superAdminOnly: creationMode === 'new_auth' || effectiveRole !== 'manager',
      });

      const useServerAdminEndpoint =
        creationMode === 'new_auth' ||
        (creationMode === 'existing_auth' && hasAdminCredentials === true);

      if (useServerAdminEndpoint) {
        if (!activeSession) {
          throw new Error('Active Super Admin session not found.');
        }
        const idToken = await auth?.currentUser?.getIdToken().catch(() => undefined);
        const headers: Record<string, string> = {
          'Content-Type': 'application/json',
        };
        if (idToken) {
          headers.Authorization = `Bearer ${idToken}`;
        }
        const apiResp = await fetch('/api/admin/users', {
          method: 'POST',
          credentials: 'include',
          headers,
          body: JSON.stringify({
            mode: creationMode,
            name: cleanName,
            displayName: cleanName,
            email: cleanEmail,
            ...(creationMode === 'new_auth' ? { password: passwordInput } : {}),
            phone: cleanPhone,
            username: cleanUsername,
            role: effectiveRole,
            permissions: sanitizedPermissions,
            status: statusInput,
            ...(effectiveRole === 'manager'
              ? {
                  managerId: cleanManagerId,
                  managerTitle: cleanManagerTitle || 'Store Manager',
                }
              : {}),
            allowSuperAdminCreation:
              effectiveRole === 'super_admin' &&
              isPrimarySuperAdmin &&
              allowSuperAdminCreation,
          }),
        });

        const rawText = await apiResp.text();
        let apiJson: {
          success?: boolean;
          ok?: boolean;
          uid?: string;
          firestoreSynced?: boolean;
          message?: string;
          error?: string;
          code?: string;
        } = {};
        try {
          apiJson = JSON.parse(rawText) as typeof apiJson;
        } catch {
          throw new Error(
            `Unexpected server response (HTTP ${apiResp.status}). Verify Worker /api/admin/users route is deployed.`
          );
        }

        if (!apiResp.ok || !apiJson.uid || (!apiJson.success && !apiJson.ok)) {
          if (
            apiJson.code === 'FIREBASE_CONFIG_MISSING' ||
            apiJson.code === 'INVALID_JSON' ||
            apiJson.code === 'FIREBASE_ADMIN_INIT_FAILED'
          ) {
            void refreshAdminSdkStatus();
          }
          const detail = apiJson.message || apiJson.error || 'Failed to create Admin user.';
          throw new Error(
            apiJson.code && !detail.includes(apiJson.code)
              ? `${detail} [${apiJson.code}]`
              : detail
          );
        }

        createdUid = apiJson.uid;
        successHeadline =
          apiJson.message ||
          (creationMode === 'existing_auth'
            ? `Assigned ${ROLE_LABEL[effectiveRole]} permissions to existing Auth user ${cleanEmail}.`
            : effectiveRole === 'admin'
            ? 'Admin successfully created'
            : effectiveRole === 'manager'
            ? 'Manager successfully created'
            : `${ROLE_LABEL[effectiveRole]} successfully created`);
        void refreshRolesDirectory();
      } else {
        const firestore = requireDb();
        const now = serverTimestamp();
        const batch = writeBatch(firestore);
        const isActive = statusInput === 'active';
        const creatorEmail =
          authSession.email || user?.email?.toLowerCase() || PRIMARY_SUPER_ADMIN_EMAIL;

        const rbacRef = doc(firestore, 'rbac_roles', cleanEmail);
        const existingRbac = await fetchDocFromServer(rbacRef);
        if (existingRbac.exists()) {
          throw new AdminAuthError(
            'already-exists',
            `এই email (${cleanEmail}) দিয়ে ইতিমধ্যে rbac_roles ডকুমেন্ট রয়েছে।`
          );
        }

        const rbacPayload: Record<string, unknown> = {
          email: cleanEmail,
          uid: '',
          username: cleanUsername,
          name: cleanName,
          displayName: cleanName,
          phone: cleanPhone,
          permissions: sanitizedPermissions,
          role: effectiveRole,
          status: statusInput,
          addedByEmail: creatorEmail,
          createdBy: creatorEmail,
          createdAt: now,
          updatedAt: now,
        };
        if (effectiveRole === 'manager') {
          rbacPayload.managerId = cleanManagerId;
          rbacPayload.managerTitle = cleanManagerTitle || 'Store Manager';
        }
        batch.set(rbacRef, rbacPayload);

        if (cleanUsername) {
          const usernameRef = doc(firestore, 'admin_usernames', cleanUsername);
          const existingUsernameSnap = await fetchDocFromServer(usernameRef);
          if (existingUsernameSnap.exists()) {
            const ownerEmail = String(
              (existingUsernameSnap.data() as Record<string, unknown>).email || ''
            )
              .trim()
              .toLowerCase();
            if (ownerEmail && ownerEmail !== cleanEmail) {
              throw new AdminAuthError(
                'already-exists',
                `Username "@${cleanUsername}" ইতিমধ্যে অন্য অ্যাডমিন (${ownerEmail}) ব্যবহার করছেন।`
              );
            }
          }
          batch.set(usernameRef, {
            username: cleanUsername,
            email: cleanEmail,
            active: isActive,
            updatedAt: now,
          });
        }

        await batch.commit();
        const fallbackToken = await auth?.currentUser?.getIdToken().catch(() => undefined);
        void upsertAdminInWorker(
          {
            email: cleanEmail,
            username: cleanUsername || undefined,
            name: cleanName,
            displayName: cleanName,
            phone: cleanPhone || undefined,
            managerId: effectiveRole === 'manager' ? cleanManagerId : undefined,
            managerTitle: effectiveRole === 'manager' ? cleanManagerTitle || 'Store Manager' : undefined,
            role: effectiveRole,
            permissions: sanitizedPermissions,
            status: statusInput,
          },
          fallbackToken
        ).catch(() => undefined);
        void refreshRolesDirectory();
        successHeadline = `Assigned ${ROLE_LABEL[effectiveRole]} permissions to existing Auth user ${cleanEmail} (admins/{uid} will sync automatically on first login).`;
      }

      try {
        await logAdminActivity(
          'create_user',
          'admins',
          cleanEmail,
          cleanManagerId || cleanUsername || cleanEmail,
          `Created ${effectiveRole} (${cleanName}, status: ${statusInput})${
            cleanManagerId ? ` [${cleanManagerId}]` : ''
          }`
        );
      } catch {
        // Activity logging must never fail the created user flow
      }

      setNameInput('');
      setEmailInput('');
      setPhoneInput('');
      setUsernameInput('');
      setPasswordInput('');
      setConfirmPasswordInput('');
      setManagerTitleInput('');
      setManagerIdInput(
        effectiveRole === 'manager' ? generateUniqueManagerId(roles) : ''
      );
      setStatusInput('active');

      setFeedback({
        type: 'ok',
        text: createdUid
          ? `${successHeadline} · "${cleanName}" (${cleanEmail}) · UID: ${createdUid}. Your Super Admin session remains active.`
          : successHeadline,
      });
    } catch (err) {
      setFeedback({
        type: 'err',
        text: formatAdminFirestoreError(err, 'rbac_create_user', {
          collection: 'rbac_roles',
          documentId: cleanEmail,
          path: `rbac_roles/${cleanEmail}`,
          operation: 'CREATE',
          authSession,
        }),
      });
    } finally {
      setSaving(false);
    }
  };

  const openEditModal = (
    entry: RbacRoleEntry,
    mode: 'full' | 'role' | 'permissions' = 'full'
  ) => {
    if (isProtectedSuperAdminEmail(entry.email)) return;
    if (!isSuperAdmin && entry.role !== 'manager') return;
    setEditingEntry(entry);
    setEditMode(mode);
    setEditName(entry.displayName || '');
    setEditPhone(entry.phone || '');
    setEditUsername(entry.username || '');
    setEditManagerId(entry.managerId || '');
    setEditManagerTitle(entry.managerTitle || '');
    setEditRole(entry.role);
    setEditStatus(entry.status || 'active');
    setEditNewPassword('');
    setEditShowPassword(false);
    setEditPermissions(
      Array.isArray(entry.permissions)
        ? entry.permissions
        : DEFAULT_ROLE_PERMISSIONS[entry.role] ?? []
    );
  };

  const handleSaveEdit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!editingEntry || isProtectedSuperAdminEmail(editingEntry.email)) return;

    const cleanName = editName.trim();
    const cleanPhone = editPhone.trim().slice(0, 40);
    const cleanUsername = editUsername
      .trim()
      .toLowerCase()
      .replace(/[^a-z0-9_-]/g, '');
    const cleanNewPassword = editNewPassword.trim();

    let targetRole: StaffRole = isSuperAdmin ? editRole : 'manager';
    if (
      isSuperAdminRole(targetRole) &&
      !isSuperAdminRole(editingEntry.role) &&
      !isPrimarySuperAdmin
    ) {
      targetRole = 'admin';
    }

    const cleanManagerId =
      targetRole === 'manager'
        ? (editManagerId.trim() || generateUniqueManagerId(roles)).toUpperCase()
        : '';
    const cleanManagerTitle =
      targetRole === 'manager' ? editManagerTitle.trim().slice(0, 100) : '';

    if (!cleanName) {
      setFeedback({ type: 'err', text: 'Full Name cannot be empty.' });
      return;
    }
    if (cleanNewPassword && cleanNewPassword.length < 8) {
      setFeedback({ type: 'err', text: 'New password must be at least 8 characters.' });
      return;
    }
    if (
      cleanUsername &&
      roles.some(
        (r) =>
          r.email !== editingEntry.email &&
          (r.username || '').toLowerCase() === cleanUsername
      )
    ) {
      setFeedback({ type: 'err', text: `Username "@${cleanUsername}" is already taken.` });
      return;
    }
    if (
      targetRole === 'manager' &&
      roles.some(
        (r) =>
          r.email !== editingEntry.email &&
          (r.managerId || '').trim().toUpperCase() === cleanManagerId
      )
    ) {
      setFeedback({ type: 'err', text: `Manager ID "${cleanManagerId}" is already assigned.` });
      return;
    }

    const sanitizedPerms =
      isSuperAdminRole(targetRole)
        ? DEFAULT_ROLE_PERMISSIONS.primary_super_admin
        : editPermissions.filter((p) => isSuperAdmin || p !== 'admin_manage');

    setEditSaving(true);
    setFeedback(null);
    let authSession: VerifiedWriteSession | null = null;
    try {
      authSession = await ensureVerifiedAdminWriteSession({
        hasPermission,
        requiredPermission: isSuperAdmin ? 'admin_manage' : 'manager_manage',
        superAdminOnly: editingEntry.role !== 'manager' || targetRole !== 'manager',
      });

      const idToken = await auth?.currentUser?.getIdToken().catch(() => undefined);
      const targetId = editingEntry.uid || editingEntry.email;
      const isActive = editStatus === 'active';

      // 1. Primary Update in Cloudflare D1 (/api/admins/:id)
      await updateAdminInWorker(
        targetId,
        {
          email: editingEntry.email,
          name: cleanName,
          displayName: cleanName,
          phone: cleanPhone,
          username: cleanUsername,
          role: targetRole,
          permissions: sanitizedPerms,
          status: editStatus,
          ...(targetRole === 'manager'
            ? { managerId: cleanManagerId, managerTitle: cleanManagerTitle || 'Store Manager' }
            : {}),
          ...(cleanNewPassword ? { newPassword: cleanNewPassword } : {}),
        },
        idToken
      );

      // 2. Sync Firebase Auth status/claims if applicable
      if (editingEntry.uid && (editStatus !== editingEntry.status || targetRole !== editingEntry.role)) {
        try {
          const headers: Record<string, string> = { 'Content-Type': 'application/json' };
          if (idToken) headers.Authorization = `Bearer ${idToken}`;
          await fetch('/api/admin/update-user-status', {
            method: 'POST',
            credentials: 'include',
            headers,
            body: JSON.stringify({
              uid: editingEntry.uid,
              email: editingEntry.email,
              role: targetRole,
              disabled: !isActive,
            }),
          });
        } catch {
          // Non-fatal Auth sync
        }
      }

      // 3. Non-blocking best-effort Firestore mirror (never fails for D1-only accounts)
      if (db && auth?.currentUser) {
        const firestore = db;
        const entrySnapshot = { ...editingEntry };
        const actorEmail =
          authSession.email || activeSession?.email?.toLowerCase() || PRIMARY_SUPER_ADMIN_EMAIL;
        void tryFirestoreMirror(`rbac_roles/${entrySnapshot.email}`, async () => {
          const rbacRef = doc(firestore, 'rbac_roles', entrySnapshot.email);
          const existingRbacSnap = await fetchDocFromServer(rbacRef).catch(() => null);
          const now = serverTimestamp();
          const batch = writeBatch(firestore);

          if (existingRbacSnap?.exists()) {
            const rbacUpdate: Record<string, unknown> = {
              displayName: cleanName,
              phone: cleanPhone,
              username: cleanUsername,
              permissions: sanitizedPerms,
              status: editStatus,
            };
            if (isSuperAdmin) rbacUpdate.role = targetRole;
            if (targetRole === 'manager') {
              rbacUpdate.managerId = cleanManagerId;
              rbacUpdate.managerTitle = cleanManagerTitle || 'Store Manager';
            }
            batch.update(
              rbacRef,
              buildNormalizedRbacUpdatePayload({
                existingData: existingRbacSnap.data() as Record<string, unknown>,
                email: entrySnapshot.email,
                fallbackUid: entrySnapshot.uid || '',
                fallbackDisplayName: cleanName,
                fallbackAddedByEmail: actorEmail,
                now,
                patch: rbacUpdate,
              })
            );
          }

          if (entrySnapshot.uid && isValidFirestoreId(entrySnapshot.uid)) {
            const adminRef = doc(firestore, 'admins', entrySnapshot.uid);
            const adminSnap = await fetchDocFromServer(adminRef).catch(() => null);
            if (adminSnap?.exists()) {
              const adminUpdate: Record<string, unknown> = {
                display_name: cleanName,
                phone: cleanPhone,
                username: cleanUsername,
                permissions: sanitizedPerms,
                role: targetRole,
                active: isActive,
                isActive,
                status: editStatus,
                updated_at: now,
              };
              if (targetRole === 'manager') {
                adminUpdate.manager_id = cleanManagerId;
                adminUpdate.manager_title = cleanManagerTitle || 'Store Manager';
              }
              batch.update(
                adminRef,
                buildNormalizedAdminUpdatePayload({
                  existingData: adminSnap.data() as Record<string, unknown>,
                  uid: entrySnapshot.uid,
                  email: entrySnapshot.email,
                  fallbackDisplayName: cleanName,
                  fallbackCreatorEmail:
                    entrySnapshot.createdBy || entrySnapshot.addedByEmail || actorEmail,
                  now,
                  patch: adminUpdate,
                })
              );
            }

            if (isSuperAdmin) {
              const userRef = doc(firestore, 'users', entrySnapshot.uid);
              const userSnap = await fetchDocFromServer(userRef).catch(() => null);
              if (userSnap?.exists()) {
                batch.update(
                  userRef,
                  buildNormalizedUserUpdatePayload({
                    existingData: userSnap.data() as Record<string, unknown>,
                    uid: entrySnapshot.uid,
                    email: entrySnapshot.email,
                    fallbackDisplayName: cleanName,
                    now,
                    patch: {
                      displayName: cleanName,
                      phone: cleanPhone,
                      ...(targetRole === 'manager' ? { managerId: cleanManagerId } : {}),
                      permissions: sanitizedPerms,
                      role: targetRole,
                      status: editStatus,
                    },
                  })
                );
              }
            }
          }

          const oldUsername = (entrySnapshot.username || '').trim().toLowerCase();
          if (isSuperAdmin && oldUsername && oldUsername !== cleanUsername) {
            batch.delete(doc(firestore, 'admin_usernames', oldUsername));
          }
          if (cleanUsername) {
            batch.set(
              doc(firestore, 'admin_usernames', cleanUsername),
              {
                username: cleanUsername,
                email: entrySnapshot.email.toLowerCase(),
                active: isActive,
                updatedAt: now,
              },
              { merge: true }
            );
          }

          await batch.commit();
        });
      }

      await logAdminActivity(
        'update_user',
        'admins',
        editingEntry.email,
        cleanManagerId || cleanName,
        `Updated ${editingEntry.email} (${targetRole}, ${editStatus})`
      );
      setEditingEntry(null);
      setEditNewPassword('');
      setFeedback({
        type: 'ok',
        text: cleanNewPassword
          ? `Updated profile, permissions, and password for ${editingEntry.email}.`
          : `Updated profile and permissions for ${editingEntry.email}.`,
      });
      void refreshRolesDirectory();
    } catch (err) {
      setFeedback({
        type: 'err',
        text: formatAdminFirestoreError(err, 'rbac_update_user', {
          collection: 'rbac_roles',
          documentId: editingEntry.email,
          path: `rbac_roles/${editingEntry.email}`,
          operation: 'UPDATE',
          authSession,
        }),
      });
    } finally {
      setEditSaving(false);
    }
  };

  const handleToggleStatus = async (entry: RbacRoleEntry) => {
    if (
      isProtectedSuperAdminEmail(entry.email) ||
      (entry.uid && entry.uid === activeSession?.uid)
    ) {
      return;
    }
    if (!isSuperAdmin && entry.role !== 'manager') return;
    const nextStatus: AccountStatus = entry.status === 'active' ? 'suspended' : 'active';
    setActionBusyEmail(entry.email);
    setFeedback(null);
    let authSession: VerifiedWriteSession | null = null;
    try {
      authSession = await ensureVerifiedAdminWriteSession({
        hasPermission,
        requiredPermission: isSuperAdmin ? 'admin_manage' : 'manager_manage',
        superAdminOnly: entry.role !== 'manager',
      });

      const idToken = await auth?.currentUser?.getIdToken().catch(() => undefined);
      const isActive = nextStatus === 'active';

      // 1. Primary Update in Cloudflare D1
      await updateAdminInWorker(
        entry.uid || entry.email,
        {
          email: entry.email,
          status: nextStatus,
        },
        idToken
      );

      let authSynced = false;
      try {
        const headers: Record<string, string> = { 'Content-Type': 'application/json' };
        if (idToken) headers.Authorization = `Bearer ${idToken}`;
        const resp = await fetch('/api/admin/update-user-status', {
          method: 'POST',
          credentials: 'include',
          headers,
          body: JSON.stringify({
            uid: entry.uid || entry.email,
            email: entry.email,
            role: entry.role,
            disabled: !isActive,
          }),
        });
        if (resp.ok) {
          const json = (await resp.json()) as { authSynced?: boolean };
          authSynced = Boolean(json.authSynced);
        }
      } catch {
        // Non-fatal
      }

      // 2. Non-blocking best-effort Firestore mirror
      if (db && auth?.currentUser) {
        const firestore = db;
        const fallbackActor =
          authSession.email || activeSession?.email?.toLowerCase() || PRIMARY_SUPER_ADMIN_EMAIL;
        void tryFirestoreMirror(`rbac_roles/${entry.email}/status`, async () => {
          const rbacRef = doc(firestore, 'rbac_roles', entry.email);
          const rbacSnap = await fetchDocFromServer(rbacRef).catch(() => null);
          const batch = writeBatch(firestore);
          const now = serverTimestamp();

          if (rbacSnap?.exists()) {
            batch.update(
              rbacRef,
              buildNormalizedRbacUpdatePayload({
                existingData: rbacSnap.data() as Record<string, unknown>,
                email: entry.email,
                fallbackUid: entry.uid || '',
                fallbackDisplayName: entry.displayName || entry.email.split('@')[0] || 'Staff',
                fallbackAddedByEmail: fallbackActor,
                now,
                patch: { status: nextStatus },
              })
            );
          }
          if (entry.username) {
            batch.set(
              doc(firestore, 'admin_usernames', entry.username.toLowerCase()),
              {
                username: entry.username.toLowerCase(),
                email: entry.email,
                active: isActive,
                updatedAt: now,
              },
              { merge: true }
            );
          }
          if (entry.uid && isValidFirestoreId(entry.uid)) {
            const adminRef = doc(firestore, 'admins', entry.uid);
            const adminSnap = await fetchDocFromServer(adminRef).catch(() => null);
            if (adminSnap?.exists()) {
              batch.update(
                adminRef,
                buildNormalizedAdminUpdatePayload({
                  existingData: adminSnap.data() as Record<string, unknown>,
                  uid: entry.uid,
                  email: entry.email,
                  fallbackDisplayName: entry.displayName || entry.email.split('@')[0] || 'Staff',
                  fallbackCreatorEmail: fallbackActor,
                  now,
                  patch: {
                    active: isActive,
                    isActive,
                    status: nextStatus,
                  },
                })
              );
            }
            if (isSuperAdmin) {
              const userRef = doc(firestore, 'users', entry.uid);
              const userSnap = await fetchDocFromServer(userRef).catch(() => null);
              if (userSnap?.exists()) {
                batch.update(
                  userRef,
                  buildNormalizedUserUpdatePayload({
                    existingData: userSnap.data() as Record<string, unknown>,
                    uid: entry.uid,
                    email: entry.email,
                    fallbackDisplayName: entry.displayName || entry.email.split('@')[0] || 'Staff',
                    now,
                    patch: { status: nextStatus },
                  })
                );
              }
            }
          }
          await batch.commit();
        });
      }

      await logAdminActivity('toggle_user_status', 'admins', entry.email, nextStatus);
      setFeedback({
        type: 'ok',
        text: `${entry.email} is now ${nextStatus === 'active' ? 'Active' : 'Suspended'}${
          authSynced ? ' (Auth status synced)' : ''
        }.`,
      });
      void refreshRolesDirectory();
    } catch (err) {
      setFeedback({
        type: 'err',
        text: formatAdminFirestoreError(err, 'rbac_toggle_status', {
          collection: 'rbac_roles',
          documentId: entry.email,
          path: `rbac_roles/${entry.email}`,
          operation: 'UPDATE',
          authSession,
        }),
      });
    } finally {
      setActionBusyEmail(null);
    }
  };

  const openResetPasswordModal = (entry: RbacRoleEntry) => {
    if (!isSuperAdmin) return;
    setResetTargetEntry(entry);
    setResetNewPassword('');
    setResetConfirmPassword('');
    setResetShowPassword(false);
    setFeedback(null);
  };

  const handleResetPasswordAction = async (mode: 'direct' | 'email') => {
    if (!isSuperAdmin || !activeSession || !resetTargetEntry || resetBusy) return;
    if (mode === 'direct') {
      if (resetNewPassword.length < 8) {
        setFeedback({ type: 'err', text: 'New password must be at least 8 characters.' });
        return;
      }
      if (resetNewPassword !== resetConfirmPassword) {
        setFeedback({ type: 'err', text: 'Password and Confirm Password do not match.' });
        return;
      }
    }

    setResetBusy(true);
    setActionBusyEmail(resetTargetEntry.email);
    setFeedback(null);
    try {
      const idToken = await auth?.currentUser?.getIdToken().catch(() => undefined);
      const headers: Record<string, string> = { 'Content-Type': 'application/json' };
      if (idToken) {
        headers.Authorization = `Bearer ${idToken}`;
      }
      const resp = await fetch('/api/admin/reset-password', {
        method: 'POST',
        credentials: 'include',
        headers,
        body: JSON.stringify({
          uid: resetTargetEntry.uid || undefined,
          email: resetTargetEntry.email,
          ...(mode === 'direct' ? { newPassword: resetNewPassword } : {}),
        }),
      });
      const json = (await resp.json().catch(() => ({}))) as {
        ok?: boolean;
        message?: string;
        error?: string;
      };
      if (!resp.ok || json.ok === false) {
        throw new Error(json.message || json.error || 'Failed to update/reset password.');
      }

      await logAdminActivity(
        mode === 'direct' ? 'set_user_password' : 'send_password_reset',
        'admins',
        resetTargetEntry.email,
        resetTargetEntry.displayName,
        mode === 'direct'
          ? `Updated password for ${resetTargetEntry.email}`
          : `Sent password reset email to ${resetTargetEntry.email}`
      );
      setFeedback({
        type: 'ok',
        text:
          json.message ||
          (mode === 'direct'
            ? `Password updated for ${resetTargetEntry.email}. They can now log in immediately.`
            : `Password reset email sent to ${resetTargetEntry.email}.`),
      });
      setResetTargetEntry(null);
      setResetNewPassword('');
      setResetConfirmPassword('');
    } catch (err) {
      setFeedback({
        type: 'err',
        text: err instanceof Error ? err.message : 'Unable to reset password.',
      });
    } finally {
      setResetBusy(false);
      setActionBusyEmail(null);
    }
  };

  const handleConfirmDeleteUser = async () => {
    if (
      !deletingEntry ||
      !isSuperAdmin ||
      isProtectedSuperAdminEmail(deletingEntry.email) ||
      (deletingEntry.uid && deletingEntry.uid === activeSession?.uid)
    ) {
      return;
    }

    setDeleteLoading(true);
    setFeedback(null);
    let authSession: VerifiedWriteSession | null = null;
    try {
      authSession = await ensureVerifiedAdminWriteSession({
        hasPermission,
        requiredPermission: 'admin_manage',
        superAdminOnly: true,
      });

      const idToken = await auth?.currentUser?.getIdToken().catch(() => undefined);
      let authDeleted = false;

      // 1. Primary Deletion via Server (/api/admin/delete-user removes Firebase Auth + D1 records)
      const headers: Record<string, string> = { 'Content-Type': 'application/json' };
      if (idToken) headers.Authorization = `Bearer ${idToken}`;
      const delResp = await fetch('/api/admin/delete-user', {
        method: 'POST',
        credentials: 'include',
        headers,
        body: JSON.stringify({
          uid: deletingEntry.uid || deletingEntry.email,
          email: deletingEntry.email,
        }),
      });
      if (delResp.ok) {
        const delJson = (await delResp.json().catch(() => ({}))) as { authDeleted?: boolean };
        authDeleted = Boolean(delJson.authDeleted);
      } else {
        await deleteAdminInWorker(deletingEntry.uid || deletingEntry.email, idToken);
      }

      // 2. Non-blocking best-effort Firestore cleanup
      if (db && auth?.currentUser) {
        const firestore = db;
        const entrySnap = { ...deletingEntry };
        void tryFirestoreMirror(`rbac_roles/${entrySnap.email}/delete`, async () => {
          const batch = writeBatch(firestore);
          const rbacRef = doc(firestore, 'rbac_roles', entrySnap.email);
          const rbacSnap = await fetchDocFromServer(rbacRef).catch(() => null);
          if (rbacSnap && rbacSnap.exists()) {
            batch.delete(rbacRef);
          }
          if (entrySnap.username) {
            const usernameRef = doc(
              firestore,
              'admin_usernames',
              entrySnap.username.toLowerCase()
            );
            const usernameSnap = await fetchDocFromServer(usernameRef).catch(() => null);
            if (usernameSnap && usernameSnap.exists()) {
              batch.delete(usernameRef);
            }
          }
          if (entrySnap.uid && isValidFirestoreId(entrySnap.uid)) {
            const adminRef = doc(firestore, 'admins', entrySnap.uid);
            const userRef = doc(firestore, 'users', entrySnap.uid);
            const [adminDoc, userDoc] = await Promise.all([
              fetchDocFromServer(adminRef).catch(() => null),
              fetchDocFromServer(userRef).catch(() => null),
            ]);
            if (adminDoc && adminDoc.exists()) batch.delete(adminRef);
            if (userDoc && userDoc.exists()) batch.delete(userRef);
          }
          await batch.commit();
        });
      }

      await logAdminActivity(
        'delete_user',
        'admins',
        deletingEntry.email,
        deletingEntry.displayName,
        `Deleted user ${deletingEntry.email}${authDeleted ? ' (incl. Firebase Auth)' : ''}`
      );

      setFeedback({
        type: 'ok',
        text: authDeleted
          ? `Deleted ${deletingEntry.email} from Firebase Authentication, D1, and Firestore.`
          : `Removed ${deletingEntry.email} access records.`,
      });
      setDeletingEntry(null);
      void refreshRolesDirectory();
    } catch (err) {
      setFeedback({
        type: 'err',
        text: formatAdminFirestoreError(err, 'rbac_delete_user', {
          collection: 'rbac_roles',
          documentId: deletingEntry.email,
          path: `rbac_roles/${deletingEntry.email}`,
          operation: 'DELETE',
          authSession,
        }),
      });
    } finally {
      setDeleteLoading(false);
    }
  };

  const adminCount = roles.filter((r) => r.role === 'admin' && r.status === 'active').length;
  const managerCount = roles.filter((r) => r.role === 'manager' && r.status === 'active').length;
  const editorCount = roles.filter((r) => r.role === 'editor' && r.status === 'active').length;
  const moderatorCount = roles.filter((r) => r.role === 'moderator' && r.status === 'active').length;
  const supportCount = roles.filter(
    (r) => r.role === 'support_agent' && r.status === 'active'
  ).length;
  const superAdminCount = roles.filter(
    (r) => isSuperAdminRole(r.role) && r.status === 'active'
  ).length;

  const passwordMismatch =
    creationMode === 'new_auth' &&
    confirmPasswordInput.length > 0 &&
    passwordInput !== confirmPasswordInput;

  return (
    <div className="space-y-6">
      {/* Governance Header Banner */}
      <div className="rounded-xl border border-[#FDE047] bg-[#FEFCE8] p-4">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="flex items-start gap-3">
            <ShieldCheck className="mt-0.5 h-5 w-5 shrink-0 text-[#DC1F26]" />
            <div>
              <h3 className="text-sm font-bold text-[#1C1917]">
                Admin Management · Role-Based Access Control (Firebase Auth + Firestore)
              </h3>
              <p className="mt-0.5 text-xs text-[#57534E]">
                Primary Super Admin:{' '}
                <span className="font-mono font-semibold text-[#1C1917]">
                  {PRIMARY_SUPER_ADMIN_EMAIL}
                </span>
                . Server-side creation uses Firebase Admin SDK and keeps your current Super Admin
                session signed in. Passwords are never stored in Firestore or client storage.
              </p>
              <div className="mt-1.5 flex flex-wrap items-center gap-2 text-[11px] font-medium text-[#44403C]">
                <span>
                  Auth System:{' '}
                  {checkingSdkStatus && hasAdminCredentials === null ? (
                    <span className="font-semibold text-[#57534E]">Checking...</span>
                  ) : hasAdminCredentials ? (
                    <span className="font-semibold text-emerald-700">
                      {firebaseAdminReady ? 'Ready (Firebase Admin + D1)' : 'Ready (Cloudflare D1)'}
                    </span>
                  ) : (
                    <span className="font-semibold text-[#B91C1C]">
                      Not Ready ({serviceAccountStatus || 'missing_secret'})
                      {serviceAccountMessage ? ` — ${serviceAccountMessage}` : ''}
                    </span>
                  )}
                </span>
                <button
                  type="button"
                  disabled={checkingSdkStatus}
                  onClick={() => void refreshAdminSdkStatus()}
                  className="inline-flex cursor-pointer items-center gap-1 rounded border border-[#D6D3D1] bg-white px-2 py-0.5 text-[10px] font-semibold text-[#1C1917] hover:border-[#1C1917] disabled:opacity-50"
                >
                  <RefreshCw className={`h-2.5 w-2.5 ${checkingSdkStatus ? 'animate-spin' : ''}`} />
                  <span>Refresh Status</span>
                </button>
              </div>
              {firebaseAdminReady === false && hasAdminCredentials === true && (
                <p className="mt-1 text-[11px] text-[#78716C]">
                  New user accounts are saved securely in Cloudflare D1 and work immediately with email/username + password login.
                </p>
              )}
              {hasAdminCredentials === false && (
                <p className="mt-1 text-[11px] text-[#78716C]">
                  Configure Cloudflare D1 (<span className="font-mono font-semibold text-[#1C1917]">DB</span>) and <span className="font-mono font-semibold text-[#1C1917]">SESSION_SECRET</span> or <span className="font-mono font-semibold text-[#1C1917]">FIREBASE_SERVICE_ACCOUNT_JSON</span>, then click Refresh Status.
                </p>
              )}
            </div>
          </div>
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] font-semibold tabular-nums text-[#44403C]">
            <span className="text-[#1C1917]">Super Admins: {Math.max(1, superAdminCount)}</span>
            <span>· Admins: {adminCount}</span>
            <span className="text-[#DC1F26]">· Managers: {managerCount}</span>
            <span>· Editors: {editorCount}</span>
            <span>· Moderators: {moderatorCount}</span>
            <span className="text-emerald-700">· Support: {supportCount}</span>
          </div>
        </div>
      </div>

      {/* Add New User Form */}
      <form
        onSubmit={handleAddUser}
        className="rounded-xl border border-[#E7E5E4] bg-white p-5 sm:p-6"
      >
        <div className="flex flex-col justify-between gap-3 border-b border-[#F5F4F0] pb-4 sm:flex-row sm:items-center">
          <div>
            <h2 className="font-display text-2xl font-bold text-[#1C1917]">
              Add New User
            </h2>
            <p className="mt-0.5 text-xs text-[#57534E]">
              {isSuperAdmin
                ? 'Create a new Admin, Manager (with Unique Manager ID), or Staff / Support Agent account.'
                : 'Create a new Manager account with Unique Manager ID and scoped permissions.'}
            </p>
          </div>
          <div className="inline-flex rounded-lg border border-[#E7E5E4] bg-[#FAFAF8] p-1 text-xs font-semibold">
            <button
              type="button"
              onClick={() => setCreationMode('new_auth')}
              className={`cursor-pointer rounded-md px-3 py-1.5 transition-colors ${
                creationMode === 'new_auth'
                  ? 'bg-[#1C1917] text-white'
                  : 'text-[#57534E] hover:text-[#1C1917]'
              }`}
            >
              Create New Auth User
            </button>
            <button
              type="button"
              onClick={() => setCreationMode('existing_auth')}
              className={`cursor-pointer rounded-md px-3 py-1.5 transition-colors ${
                creationMode === 'existing_auth'
                  ? 'bg-[#1C1917] text-white'
                  : 'text-[#57534E] hover:text-[#1C1917]'
              }`}
            >
              Existing Auth User
            </button>
          </div>
        </div>

        {feedback && (
          <div
            className={`mt-4 rounded-lg border px-3.5 py-2.5 text-xs font-semibold ${
              feedback.type === 'ok'
                ? 'border-emerald-200 bg-emerald-50 text-emerald-800'
                : 'border-red-200 bg-red-50 text-[#B91C1C]'
            }`}
          >
            {feedback.text}
          </div>
        )}

        <div className="mt-4 grid grid-cols-1 gap-3.5 sm:grid-cols-2 lg:grid-cols-3">
          <div>
            <label className="mb-1 block text-xs font-semibold text-[#1C1917]">
              Full Name *
            </label>
            <input
              type="text"
              required
              value={nameInput}
              onChange={(e) => setNameInput(e.target.value)}
              placeholder="e.g. Tariqul Islam"
              className="w-full rounded-lg border border-[#D6D3D1] px-3 py-2 text-xs focus:border-[#DC1F26] focus:outline-none"
            />
          </div>

          <div>
            <label className="mb-1 block text-xs font-semibold text-[#1C1917]">
              Email *
            </label>
            <input
              type="email"
              required
              value={emailInput}
              onChange={(e) => setEmailInput(e.target.value)}
              placeholder="staff@homerecipefoods.com"
              className="w-full rounded-lg border border-[#D6D3D1] px-3 py-2 text-xs focus:border-[#DC1F26] focus:outline-none"
            />
          </div>

          <div>
            <label className="mb-1 block text-xs font-semibold text-[#1C1917]">
              Phone
            </label>
            <input
              type="tel"
              value={phoneInput}
              onChange={(e) => setPhoneInput(e.target.value)}
              placeholder="+880 1XXX-XXXXXX"
              className="w-full rounded-lg border border-[#D6D3D1] px-3 py-2 text-xs focus:border-[#DC1F26] focus:outline-none"
            />
          </div>

          {creationMode === 'new_auth' && (
            <>
              <div>
                <label className="mb-1 block text-xs font-semibold text-[#1C1917]">
                  Password * (min 8 chars)
                </label>
                <div className="relative">
                  <input
                    type={showPassword ? 'text' : 'password'}
                    required
                    minLength={8}
                    autoComplete="new-password"
                    value={passwordInput}
                    onChange={(e) => setPasswordInput(e.target.value)}
                    placeholder="Minimum 8 characters"
                    className="w-full rounded-lg border border-[#D6D3D1] py-2 pr-9 pl-3 text-xs focus:border-[#DC1F26] focus:outline-none"
                  />
                  <button
                    type="button"
                    aria-label={showPassword ? 'Hide password' : 'Show password'}
                    onClick={() => setShowPassword((prev) => !prev)}
                    className="absolute inset-y-0 right-0 flex cursor-pointer items-center px-2.5 text-[#78716C] hover:text-[#1C1917]"
                  >
                    {showPassword ? (
                      <EyeOff className="h-3.5 w-3.5" />
                    ) : (
                      <Eye className="h-3.5 w-3.5" />
                    )}
                  </button>
                </div>
              </div>

              <div>
                <label className="mb-1 block text-xs font-semibold text-[#1C1917]">
                  Confirm Password *
                </label>
                <div className="relative">
                  <input
                    type={showConfirmPassword ? 'text' : 'password'}
                    required
                    minLength={8}
                    autoComplete="new-password"
                    value={confirmPasswordInput}
                    onChange={(e) => setConfirmPasswordInput(e.target.value)}
                    placeholder="Re-enter password"
                    className={`w-full rounded-lg border py-2 pr-9 pl-3 text-xs focus:outline-none ${
                      passwordMismatch
                        ? 'border-red-500 focus:border-red-600'
                        : 'border-[#D6D3D1] focus:border-[#DC1F26]'
                    }`}
                  />
                  <button
                    type="button"
                    aria-label={showConfirmPassword ? 'Hide confirm password' : 'Show confirm password'}
                    onClick={() => setShowConfirmPassword((prev) => !prev)}
                    className="absolute inset-y-0 right-0 flex cursor-pointer items-center px-2.5 text-[#78716C] hover:text-[#1C1917]"
                  >
                    {showConfirmPassword ? (
                      <EyeOff className="h-3.5 w-3.5" />
                    ) : (
                      <Eye className="h-3.5 w-3.5" />
                    )}
                  </button>
                </div>
                {passwordMismatch && (
                  <p className="mt-1 text-[11px] font-semibold text-[#B91C1C]">
                    Passwords do not match.
                  </p>
                )}
              </div>
            </>
          )}

          <div>
            <label className="mb-1 block text-xs font-semibold text-[#1C1917]">
              Role *
            </label>
            <select
              value={isSuperAdmin ? roleInput : 'manager'}
              disabled={!isSuperAdmin}
              onChange={(e) => handleRoleSelectChange(e.target.value as StaffRole)}
              className="w-full rounded-lg border border-[#D6D3D1] bg-white px-3 py-2 text-xs font-semibold focus:border-[#DC1F26] focus:outline-none disabled:bg-[#F5F4F0]"
            >
              {isSuperAdmin && <option value="admin">Admin (Catalog &amp; Operations)</option>}
              <option value="manager">Manager (Selected Management + Manager ID)</option>
              {isSuperAdmin && <option value="editor">Editor (Products, Outlets &amp; CMS)</option>}
              {isSuperAdmin && <option value="moderator">Moderator (Complaints, Chat &amp; Hiring)</option>}
              {isSuperAdmin && (
                <option value="support_agent">Staff / Support Agent (Assigned Permissions)</option>
              )}
              {isPrimarySuperAdmin && allowSuperAdminCreation && (
                <option value="super_admin">Super Admin (Primary Authorized Only)</option>
              )}
            </select>
          </div>

          <div>
            <label className="mb-1 block text-xs font-semibold text-[#1C1917]">
              Status *
            </label>
            <select
              value={statusInput}
              onChange={(e) => setStatusInput(e.target.value as AccountStatus)}
              className="w-full rounded-lg border border-[#D6D3D1] bg-white px-3 py-2 text-xs font-semibold focus:border-[#DC1F26] focus:outline-none"
            >
              <option value="active">Active</option>
              <option value="suspended">Suspended</option>
              <option value="disabled">Disabled</option>
            </select>
          </div>

          <div>
            <label className="mb-1 block text-xs font-semibold text-[#1C1917]">
              Username (Optional)
            </label>
            <input
              type="text"
              value={usernameInput}
              onChange={(e) => setUsernameInput(e.target.value)}
              placeholder="e.g. admin_tariq"
              className="w-full rounded-lg border border-[#D6D3D1] px-3 py-2 font-mono text-xs focus:border-[#DC1F26] focus:outline-none"
            />
          </div>

          {(isSuperAdmin ? roleInput : 'manager') === 'manager' && (
            <>
              <div>
                <label className="mb-1 block text-xs font-semibold text-[#1C1917]">
                  Unique Manager ID *
                </label>
                <div className="flex gap-1.5">
                  <input
                    type="text"
                    required
                    value={managerIdInput}
                    onChange={(e) => setManagerIdInput(e.target.value.toUpperCase())}
                    placeholder="MGR-2026-4821"
                    className="w-full rounded-lg border border-[#D6D3D1] bg-[#FAFAF8] px-3 py-2 font-mono text-xs font-bold text-[#1C1917] focus:border-[#DC1F26] focus:bg-white focus:outline-none"
                  />
                  <button
                    type="button"
                    title="Generate New Unique Manager ID"
                    onClick={() => setManagerIdInput(generateUniqueManagerId(roles))}
                    className="inline-flex shrink-0 cursor-pointer items-center gap-1 rounded-lg border border-[#D6D3D1] bg-white px-2.5 py-2 text-[11px] font-semibold text-[#1C1917] hover:border-[#DC1F26]"
                  >
                    <RefreshCw className="h-3.5 w-3.5" />
                  </button>
                </div>
              </div>

              <div>
                <label className="mb-1 block text-xs font-semibold text-[#1C1917]">
                  Manager Role Title
                </label>
                <input
                  type="text"
                  value={managerTitleInput}
                  onChange={(e) => setManagerTitleInput(e.target.value)}
                  placeholder="e.g. Catalog & Showroom Manager"
                  className="w-full rounded-lg border border-[#D6D3D1] px-3 py-2 text-xs focus:border-[#DC1F26] focus:outline-none"
                />
              </div>
            </>
          )}
        </div>

        {/* Explicit Super Admin Creation Safety Toggle (Primary Super Admin Only) */}
        {isPrimarySuperAdmin && (
          <div className="mt-4 rounded-xl border border-amber-200 bg-amber-50/70 p-3.5">
            <label className="flex cursor-pointer items-start gap-2.5 text-xs">
              <input
                type="checkbox"
                checked={allowSuperAdminCreation}
                onChange={(e) => handleSuperAdminOptInToggle(e.target.checked)}
                className="mt-0.5 rounded border-amber-400 text-[#DC1F26] focus:ring-[#DC1F26]"
              />
              <div>
                <span className="font-bold text-[#1C1917]">
                  Explicitly allow creating another Super Admin (disabled by default)
                </span>
                <p className="mt-0.5 text-[11px] text-[#57534E]">
                  Only the primary Super Admin ({PRIMARY_SUPER_ADMIN_EMAIL}) can unlock the Super Admin role option. Leave unchecked for normal Admin, Manager, and Staff creation.
                </p>
              </div>
            </label>
          </div>
        )}

        {/* Granular Permissions Selection */}
        <div className="mt-5 rounded-xl border border-[#E7E5E4] bg-[#FAFAF8] p-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <p className="text-xs font-bold text-[#1C1917]">
                Permissions ({selectedPermissions.length} selected)
              </p>
              <p className="text-[11px] text-[#57534E]">
                Enforced dynamically across both Admin Dashboard navigation and Firestore Security Rules.
              </p>
            </div>
            {!isSuperAdminRole(roleInput) && (
              <div className="flex flex-wrap gap-1.5">
                {PERMISSION_PRESETS.map((preset) => (
                  <button
                    key={preset.label}
                    type="button"
                    onClick={() =>
                      setSelectedPermissions(
                        preset.permissions.filter((p) => isSuperAdmin || p !== 'admin_manage')
                      )
                    }
                    className="cursor-pointer rounded border border-[#D6D3D1] bg-white px-2 py-1 text-[10px] font-semibold text-[#44403C] hover:border-[#DC1F26] hover:text-[#DC1F26]"
                  >
                    {preset.label}
                  </button>
                ))}
                {isSuperAdmin && (
                  <button
                    type="button"
                    onClick={() => setSelectedPermissions(ALL_PERMISSION_DEFINITIONS.map((p) => p.key))}
                    className="cursor-pointer rounded border border-[#1C1917] bg-white px-2 py-1 text-[10px] font-semibold text-[#1C1917] hover:bg-[#1C1917] hover:text-white"
                  >
                    Select All
                  </button>
                )}
              </div>
            )}
          </div>

          <div className="mt-3 grid grid-cols-1 gap-2 sm:grid-cols-2 lg:grid-cols-3">
            {ALL_PERMISSION_DEFINITIONS.map((perm) => {
              const locked =
                isSuperAdminRole(roleInput) || (!isSuperAdmin && perm.key === 'admin_manage');
              const checked =
                isSuperAdminRole(roleInput) || selectedPermissions.includes(perm.key);
              return (
                <label
                  key={perm.key}
                  className={`flex cursor-pointer items-start gap-2 rounded-lg border px-2.5 py-2 text-xs transition-colors ${
                    checked
                      ? 'border-[#1C1917] bg-white'
                      : 'border-[#E7E5E4] bg-white/60 text-[#57534E]'
                  } ${locked ? 'cursor-not-allowed opacity-60' : ''}`}
                >
                  <input
                    type="checkbox"
                    disabled={locked}
                    checked={checked}
                    onChange={() => toggleCreatePermission(perm.key)}
                    className="mt-0.5 rounded border-[#D6D3D1] text-[#DC1F26] focus:ring-[#DC1F26]"
                  />
                  <div>
                    <p className="font-semibold text-[#1C1917]">{perm.label}</p>
                    <p className="text-[10px] text-[#78716C]">{perm.labelBn}</p>
                  </div>
                </label>
              );
            })}
          </div>
        </div>

        {creationMode === 'new_auth' && hasAdminCredentials === false && (
          <div className="mt-4 flex items-start gap-2.5 rounded-lg border border-amber-300 bg-amber-50 px-3.5 py-2.5 text-xs text-[#78350F]">
            <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-amber-700" />
            <div>
              <p className="font-bold">
                Server user creation endpoint is not ready yet.
              </p>
              <p className="mt-0.5 text-[11px]">
                Ensure Worker D1 binding (<span className="font-mono font-semibold">DB</span> + <span className="font-mono font-semibold">SESSION_SECRET</span>) or <span className="font-mono font-semibold">FIREBASE_SERVICE_ACCOUNT_JSON</span> is configured, then click Refresh Status.
              </p>
            </div>
          </div>
        )}

        <div className="mt-4 flex justify-end">
          <button
            type="submit"
            disabled={saving || passwordMismatch}
            className="inline-flex cursor-pointer items-center gap-2 rounded-lg bg-[#DC1F26] px-5 py-2.5 text-xs font-semibold text-white transition-colors hover:bg-[#B91C1C] disabled:opacity-50"
          >
            <Plus className="h-4 w-4" />
            <span>
              {saving
                ? 'Creating User...'
                : creationMode === 'new_auth'
                ? 'Create User Account'
                : 'Assign Role to Existing User'}
            </span>
          </button>
        </div>
      </form>

      {/* View User Modal */}
      {viewingEntry && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4">
          <div className="max-h-[90vh] w-full max-w-xl overflow-y-auto rounded-2xl border border-[#E7E5E4] bg-white p-6 shadow-xl">
            <div className="flex items-start justify-between border-b border-[#F5F4F0] pb-3">
              <div>
                <h3 className="font-display text-xl font-bold text-[#1C1917]">
                  {viewingEntry.displayName}
                </h3>
                <p className="font-mono text-xs text-[#57534E]">{viewingEntry.email}</p>
              </div>
              <button
                type="button"
                onClick={() => setViewingEntry(null)}
                className="cursor-pointer rounded-lg p-1.5 text-[#78716C] hover:bg-[#F5F4F0]"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <div className="mt-4 grid grid-cols-1 gap-3 text-xs sm:grid-cols-2">
              <div className="rounded-lg bg-[#FAFAF8] p-3">
                <p className="text-[#78716C]">Role</p>
                <p className="mt-0.5 font-bold text-[#1C1917]">
                  {ROLE_LABEL[viewingEntry.role] || viewingEntry.role || 'Staff'}
                </p>
              </div>
              <div className="rounded-lg bg-[#FAFAF8] p-3">
                <p className="text-[#78716C]">Status</p>
                <p className="mt-0.5 font-bold capitalize text-[#1C1917]">{viewingEntry.status}</p>
              </div>
              <div className="rounded-lg bg-[#FAFAF8] p-3">
                <p className="text-[#78716C]">Phone</p>
                <p className="mt-0.5 font-semibold text-[#1C1917]">{viewingEntry.phone || '—'}</p>
              </div>
              <div className="rounded-lg bg-[#FAFAF8] p-3">
                <p className="text-[#78716C]">Username</p>
                <p className="mt-0.5 font-mono text-[#1C1917]">
                  {viewingEntry.username ? `@${viewingEntry.username}` : '—'}
                </p>
              </div>
              {viewingEntry.managerId && (
                <div className="rounded-lg bg-[#FEFCE8] p-3">
                  <p className="text-[#78716C]">Manager ID / Title</p>
                  <p className="mt-0.5 font-mono font-bold text-[#9A3412]">
                    {viewingEntry.managerId}
                    {viewingEntry.managerTitle ? ` · ${viewingEntry.managerTitle}` : ''}
                  </p>
                </div>
              )}
              <div className="rounded-lg bg-[#FAFAF8] p-3">
                <p className="text-[#78716C]">Firebase UID</p>
                <p className="mt-0.5 break-all font-mono text-[11px] text-[#1C1917]">
                  {viewingEntry.uid || 'Pending first login'}
                </p>
              </div>
              <div className="rounded-lg bg-[#FAFAF8] p-3">
                <p className="text-[#78716C]">Created</p>
                <p className="mt-0.5 font-semibold text-[#1C1917]">
                  {formatFirestoreDate(viewingEntry.createdAt)}
                </p>
              </div>
              <div className="rounded-lg bg-[#FAFAF8] p-3">
                <p className="text-[#78716C]">Created By</p>
                <p className="mt-0.5 font-mono text-[11px] text-[#1C1917]">
                  {viewingEntry.createdBy || viewingEntry.addedByEmail || '—'}
                </p>
              </div>
            </div>

            <div className="mt-4 rounded-xl border border-[#E7E5E4] bg-[#FAFAF8] p-3.5">
              <p className="mb-2 text-xs font-bold text-[#1C1917]">Assigned Permissions</p>
              <div className="flex flex-wrap gap-1.5">
                {(isSuperAdminRole(viewingEntry.role)
                  ? ALL_PERMISSION_DEFINITIONS.map((p) => p.key)
                  : Array.isArray(viewingEntry.permissions)
                  ? viewingEntry.permissions
                  : DEFAULT_ROLE_PERMISSIONS[viewingEntry.role] || []
                ).map((perm) => (
                  <span
                    key={perm}
                    className="rounded border border-[#E7E5E4] bg-white px-2 py-0.5 text-[11px] font-medium text-[#1C1917]"
                  >
                    {getPermissionLabel(perm)}
                  </span>
                ))}
              </div>
            </div>

            <div className="mt-5 flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setViewingEntry(null)}
                className="cursor-pointer rounded-lg bg-[#1C1917] px-4 py-2 text-xs font-semibold text-white"
              >
                Close
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Edit / Change Role / Permissions Modal */}
      {editingEntry && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4">
          <form
            onSubmit={handleSaveEdit}
            className="max-h-[90vh] w-full max-w-2xl overflow-y-auto rounded-2xl border border-[#E7E5E4] bg-white p-6 shadow-xl"
          >
            <div className="flex items-center justify-between border-b border-[#F5F4F0] pb-3">
              <div>
                <h3 className="font-display text-xl font-bold text-[#1C1917]">
                  {editMode === 'permissions'
                    ? 'Manage User Permissions'
                    : editMode === 'role'
                    ? 'Change User Role & Access'
                    : 'Edit User Profile & Permissions'}
                </h3>
                <p className="font-mono text-xs text-[#57534E]">{editingEntry.email}</p>
              </div>
              <button
                type="button"
                onClick={() => setEditingEntry(null)}
                className="cursor-pointer rounded-lg p-1.5 text-[#78716C] hover:bg-[#F5F4F0]"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            {editMode !== 'permissions' && (
              <div className="mt-4 grid grid-cols-1 gap-3 sm:grid-cols-2">
                <div>
                  <label className="mb-1 block text-xs font-semibold text-[#1C1917]">
                    Full Name *
                  </label>
                  <input
                    type="text"
                    required
                    value={editName}
                    onChange={(e) => setEditName(e.target.value)}
                    className="w-full rounded-lg border border-[#D6D3D1] px-3 py-2 text-xs"
                  />
                </div>
                <div>
                  <label className="mb-1 block text-xs font-semibold text-[#1C1917]">
                    Phone
                  </label>
                  <input
                    type="tel"
                    value={editPhone}
                    onChange={(e) => setEditPhone(e.target.value)}
                    className="w-full rounded-lg border border-[#D6D3D1] px-3 py-2 text-xs"
                  />
                </div>
                <div>
                  <label className="mb-1 block text-xs font-semibold text-[#1C1917]">
                    Username
                  </label>
                  <input
                    type="text"
                    value={editUsername}
                    onChange={(e) => setEditUsername(e.target.value)}
                    className="w-full rounded-lg border border-[#D6D3D1] px-3 py-2 font-mono text-xs"
                  />
                </div>
                <div>
                  <label className="mb-1 block text-xs font-semibold text-[#1C1917]">
                    Role
                  </label>
                  <select
                    value={editRole}
                    disabled={!isSuperAdmin}
                    onChange={(e) => {
                      const next = e.target.value as StaffRole;
                      setEditRole(next);
                      setEditPermissions(DEFAULT_ROLE_PERMISSIONS[next]);
                      if (next === 'manager' && !editManagerId) {
                        setEditManagerId(generateUniqueManagerId(roles));
                      }
                    }}
                    className="w-full rounded-lg border border-[#D6D3D1] bg-white px-3 py-2 text-xs font-semibold disabled:bg-[#F5F4F0]"
                  >
                    <option value="manager">Manager</option>
                    {isSuperAdmin && <option value="admin">Admin</option>}
                    {isSuperAdmin && <option value="editor">Editor</option>}
                    {isSuperAdmin && <option value="moderator">Moderator</option>}
                    {isSuperAdmin && <option value="support_agent">Staff / Support Agent</option>}
                    {isPrimarySuperAdmin && (
                      <option value="super_admin">Super Admin</option>
                    )}
                  </select>
                </div>
                {editRole === 'manager' && (
                  <>
                    <div>
                      <label className="mb-1 block text-xs font-semibold text-[#1C1917]">
                        Manager ID
                      </label>
                      <input
                        type="text"
                        value={editManagerId}
                        onChange={(e) => setEditManagerId(e.target.value.toUpperCase())}
                        className="w-full rounded-lg border border-[#D6D3D1] px-3 py-2 font-mono text-xs font-bold"
                      />
                    </div>
                    <div>
                      <label className="mb-1 block text-xs font-semibold text-[#1C1917]">
                        Manager Title
                      </label>
                      <input
                        type="text"
                        value={editManagerTitle}
                        onChange={(e) => setEditManagerTitle(e.target.value)}
                        className="w-full rounded-lg border border-[#D6D3D1] px-3 py-2 text-xs"
                      />
                    </div>
                  </>
                )}
                <div>
                  <label className="mb-1 block text-xs font-semibold text-[#1C1917]">
                    Status
                  </label>
                  <select
                    value={editStatus}
                    onChange={(e) => setEditStatus(e.target.value as AccountStatus)}
                    className="w-full rounded-lg border border-[#D6D3D1] bg-white px-3 py-2 text-xs font-semibold"
                  >
                    <option value="active">Active</option>
                    <option value="suspended">Suspended</option>
                    <option value="disabled">Disabled</option>
                  </select>
                </div>
                {isSuperAdmin && editMode === 'full' && (
                  <div className="sm:col-span-2">
                    <label className="mb-1 block text-xs font-semibold text-[#1C1917]">
                      Set New Password (Optional, min 8 chars)
                    </label>
                    <div className="relative">
                      <input
                        type={editShowPassword ? 'text' : 'password'}
                        minLength={8}
                        autoComplete="new-password"
                        value={editNewPassword}
                        onChange={(e) => setEditNewPassword(e.target.value)}
                        placeholder="Leave blank to keep existing password"
                        className="w-full rounded-lg border border-[#D6D3D1] py-2 pr-9 pl-3 text-xs"
                      />
                      <button
                        type="button"
                        aria-label={editShowPassword ? 'Hide password' : 'Show password'}
                        onClick={() => setEditShowPassword((p) => !p)}
                        className="absolute inset-y-0 right-0 flex cursor-pointer items-center px-2.5 text-[#78716C] hover:text-[#1C1917]"
                      >
                        {editShowPassword ? (
                          <EyeOff className="h-3.5 w-3.5" />
                        ) : (
                          <Eye className="h-3.5 w-3.5" />
                        )}
                      </button>
                    </div>
                  </div>
                )}
              </div>
            )}

            <div className="mt-4 rounded-xl border border-[#E7E5E4] bg-[#FAFAF8] p-3.5">
              <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
                <p className="text-xs font-bold text-[#1C1917]">
                  Permissions ({isSuperAdminRole(editRole) ? ALL_PERMISSION_DEFINITIONS.length : editPermissions.length})
                </p>
                {!isSuperAdminRole(editRole) && (
                  <div className="flex flex-wrap gap-1.5">
                    {PERMISSION_PRESETS.map((preset) => (
                      <button
                        key={preset.label}
                        type="button"
                        onClick={() =>
                          setEditPermissions(
                            preset.permissions.filter((p) => isSuperAdmin || p !== 'admin_manage')
                          )
                        }
                        className="cursor-pointer rounded border border-[#D6D3D1] bg-white px-2 py-0.5 text-[10px] font-semibold text-[#44403C] hover:border-[#DC1F26]"
                      >
                        {preset.label}
                      </button>
                    ))}
                  </div>
                )}
              </div>
              <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                {ALL_PERMISSION_DEFINITIONS.map((perm) => {
                  const locked =
                    isSuperAdminRole(editRole) || (!isSuperAdmin && perm.key === 'admin_manage');
                  const checked =
                    isSuperAdminRole(editRole) || editPermissions.includes(perm.key);
                  return (
                    <label
                      key={perm.key}
                      className={`flex cursor-pointer items-center gap-2 rounded border border-[#E7E5E4] bg-white px-2.5 py-1.5 text-xs ${
                        locked ? 'cursor-not-allowed opacity-60' : ''
                      }`}
                    >
                      <input
                        type="checkbox"
                        disabled={locked}
                        checked={checked}
                        onChange={() => toggleEditPermission(perm.key)}
                        className="rounded border-[#D6D3D1] text-[#DC1F26]"
                      />
                      <span className="font-medium text-[#1C1917]">{perm.label}</span>
                    </label>
                  );
                })}
              </div>
            </div>

            <div className="mt-5 flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setEditingEntry(null)}
                className="cursor-pointer rounded-lg border border-[#D6D3D1] px-4 py-2 text-xs font-semibold text-[#44403C]"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={editSaving}
                className="cursor-pointer rounded-lg bg-[#1C1917] px-5 py-2 text-xs font-semibold text-white hover:bg-[#DC1F26] disabled:opacity-50"
              >
                {editSaving ? 'Saving...' : 'Save Changes'}
              </button>
            </div>
          </form>
        </div>
      )}

      {/* Password Reset / Direct Set Modal */}
      {resetTargetEntry && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4">
          <div className="w-full max-w-md rounded-2xl border border-[#E7E5E4] bg-white p-6 shadow-xl">
            <div className="flex items-start justify-between border-b border-[#F5F4F0] pb-3">
              <div>
                <h3 className="font-display text-lg font-bold text-[#1C1917]">
                  Set or Reset Password
                </h3>
                <p className="font-mono text-xs text-[#57534E]">{resetTargetEntry.email}</p>
              </div>
              <button
                type="button"
                onClick={() => setResetTargetEntry(null)}
                className="cursor-pointer rounded-lg p-1.5 text-[#78716C] hover:bg-[#F5F4F0]"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <div className="mt-4 space-y-3">
              <div>
                <label className="mb-1 block text-xs font-semibold text-[#1C1917]">
                  New Password (min 8 chars)
                </label>
                <div className="relative">
                  <input
                    type={resetShowPassword ? 'text' : 'password'}
                    minLength={8}
                    autoComplete="new-password"
                    value={resetNewPassword}
                    onChange={(e) => setResetNewPassword(e.target.value)}
                    placeholder="Enter new password for this user"
                    className="w-full rounded-lg border border-[#D6D3D1] py-2 pr-9 pl-3 text-xs"
                  />
                  <button
                    type="button"
                    aria-label={resetShowPassword ? 'Hide password' : 'Show password'}
                    onClick={() => setResetShowPassword((p) => !p)}
                    className="absolute inset-y-0 right-0 flex cursor-pointer items-center px-2.5 text-[#78716C]"
                  >
                    {resetShowPassword ? <EyeOff className="h-3.5 w-3.5" /> : <Eye className="h-3.5 w-3.5" />}
                  </button>
                </div>
              </div>

              <div>
                <label className="mb-1 block text-xs font-semibold text-[#1C1917]">
                  Confirm New Password
                </label>
                <input
                  type={resetShowPassword ? 'text' : 'password'}
                  minLength={8}
                  autoComplete="new-password"
                  value={resetConfirmPassword}
                  onChange={(e) => setResetConfirmPassword(e.target.value)}
                  placeholder="Re-enter new password"
                  className="w-full rounded-lg border border-[#D6D3D1] px-3 py-2 text-xs"
                />
              </div>
            </div>

            <div className="mt-5 flex flex-wrap items-center justify-end gap-2">
              {firebaseAdminReady && !resetTargetEntry.uid?.startsWith('adm_') && (
                <button
                  type="button"
                  disabled={resetBusy}
                  onClick={() => void handleResetPasswordAction('email')}
                  className="cursor-pointer rounded-lg border border-[#D6D3D1] px-3 py-2 text-xs font-semibold text-[#1C1917] hover:border-[#1C1917] disabled:opacity-50"
                >
                  Send Reset Email
                </button>
              )}
              <button
                type="button"
                disabled={resetBusy || resetNewPassword.length < 8}
                onClick={() => void handleResetPasswordAction('direct')}
                className="cursor-pointer rounded-lg bg-[#DC1F26] px-4 py-2 text-xs font-semibold text-white hover:bg-[#B91C1C] disabled:opacity-50"
              >
                {resetBusy ? 'Updating...' : 'Save New Password'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Delete User Confirmation Modal */}
      {deletingEntry && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4">
          <div className="w-full max-w-md rounded-2xl border border-red-200 bg-white p-6 shadow-xl">
            <div className="flex items-start gap-3">
              <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-red-50 text-[#DC1F26]">
                <AlertTriangle className="h-5 w-5" />
              </div>
              <div>
                <h3 className="font-display text-lg font-bold text-[#1C1917]">
                  Delete User Account?
                </h3>
                <p className="mt-1 text-xs leading-relaxed text-[#57534E]">
                  This will permanently remove{' '}
                  <span className="font-semibold text-[#1C1917]">{deletingEntry.displayName}</span>{' '}
                  (<span className="font-mono">{deletingEntry.email}</span>) from admin role
                  records{deletingEntry.uid && hasAdminCredentials ? ' and Firebase Authentication' : ''}.
                </p>
              </div>
            </div>
            <div className="mt-5 flex justify-end gap-2">
              <button
                type="button"
                disabled={deleteLoading}
                onClick={() => setDeletingEntry(null)}
                className="cursor-pointer rounded-lg border border-[#D6D3D1] px-4 py-2 text-xs font-semibold text-[#44403C]"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={deleteLoading}
                onClick={handleConfirmDeleteUser}
                className="cursor-pointer rounded-lg bg-[#DC1F26] px-4 py-2 text-xs font-semibold text-white hover:bg-[#B91C1C] disabled:opacity-50"
              >
                {deleteLoading ? 'Deleting...' : 'Confirm Delete'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* User & Role Management Table */}
      <div className="overflow-hidden rounded-xl border border-[#E7E5E4] bg-white">
        <div className="flex flex-col justify-between gap-3 border-b border-[#E7E5E4] bg-[#FAFAF8] px-5 py-3.5 sm:flex-row sm:items-center">
          <div className="flex items-center gap-2">
            <h3 className="text-sm font-bold text-[#1C1917]">
              Admin &amp; Staff Directory ({filteredRoles.length})
            </h3>
            <button
              type="button"
              disabled={refreshingRoles}
              onClick={() => void refreshRolesDirectory()}
              className="inline-flex cursor-pointer items-center gap-1 rounded-md border border-[#D6D3D1] bg-white px-2.5 py-1 text-[11px] font-semibold text-[#1C1917] hover:bg-[#F5F4F0] disabled:opacity-50"
            >
              <RefreshCw className={`h-3 w-3 ${refreshingRoles ? 'animate-spin' : ''}`} />
              <span>Refresh</span>
            </button>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <div className="relative">
              <Search className="pointer-events-none absolute top-1/2 left-2.5 h-3.5 w-3.5 -translate-y-1/2 text-[#78716C]" />
              <input
                type="text"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="Search name, email, MGR ID..."
                className="rounded-lg border border-[#D6D3D1] bg-white py-1.5 pr-3 pl-8 text-xs focus:border-[#DC1F26] focus:outline-none"
              />
            </div>
            <select
              value={roleFilter}
              onChange={(e) => setRoleFilter(e.target.value)}
              className="rounded-lg border border-[#D6D3D1] bg-white px-2.5 py-1.5 text-xs"
            >
              <option value="all">All Roles</option>
              <option value="super_admin">Super Admin</option>
              <option value="admin">Admin</option>
              <option value="manager">Manager</option>
              <option value="editor">Editor</option>
              <option value="moderator">Moderator</option>
              <option value="support_agent">Staff / Support Agent</option>
            </select>
            <select
              value={statusFilter}
              onChange={(e) => setStatusFilter(e.target.value)}
              className="rounded-lg border border-[#D6D3D1] bg-white px-2.5 py-1.5 text-xs"
            >
              <option value="all">All Status</option>
              <option value="active">Active</option>
              <option value="suspended">Suspended</option>
              <option value="disabled">Disabled</option>
            </select>
          </div>
        </div>

        {rolesError && (
          <div className="mx-5 mt-4 rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-xs font-semibold text-[#B91C1C]">
            {rolesError}
          </div>
        )}

        <div className="overflow-x-auto">
          <table className="w-full text-left text-xs">
            <thead className="border-b border-[#E7E5E4] text-[#57534E]">
              <tr>
                <th className="px-4 py-3 font-semibold">Name</th>
                <th className="px-4 py-3 font-semibold">Email</th>
                <th className="px-4 py-3 font-semibold">Role</th>
                <th className="px-4 py-3 font-semibold">Status</th>
                <th className="px-4 py-3 font-semibold">Created</th>
                <th className="px-4 py-3 text-right font-semibold">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[#F5F4F0]">
              {filteredRoles.length === 0 ? (
                <tr>
                  <td colSpan={6} className="px-4 py-8 text-center text-[#78716C]">
                    No staff or admin records found.
                  </td>
                </tr>
              ) : (
                filteredRoles.map((r) => {
                  const isPrimary =
                    isProtectedSuperAdminEmail(r.email) || r.role === 'primary_super_admin';
                  const isSelf = r.uid && activeSession?.uid === r.uid;
                  const canEditRow =
                    !isPrimary && (isSuperAdmin || r.role === 'manager');
                  const permCount =
                    isSuperAdminRole(r.role)
                      ? ALL_PERMISSION_DEFINITIONS.length
                      : Array.isArray(r.permissions)
                      ? r.permissions.length
                      : (DEFAULT_ROLE_PERMISSIONS[r.role] || []).length;
                  const isBusy = actionBusyEmail === r.email;

                  return (
                    <tr key={r.email} className="hover:bg-[#FAFAF8]">
                      <td className="px-4 py-3">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <span className="font-semibold text-[#1C1917]">{r.displayName}</span>
                          {r.managerId && (
                            <span className="inline-flex items-center gap-1 rounded bg-[#FEFCE8] px-1.5 py-0.5 font-mono text-[10px] font-bold text-[#9A3412] ring-1 ring-[#FDE047]">
                              <BadgeCheck className="h-3 w-3" />
                              {r.managerId}
                            </span>
                          )}
                          {r.username && (
                            <span className="rounded bg-[#F5F4F0] px-1.5 py-0.5 font-mono text-[10px] text-[#57534E]">
                              @{r.username}
                            </span>
                          )}
                        </div>
                        {(r.managerTitle || r.phone) && (
                          <p className="mt-0.5 text-[11px] text-[#78716C]">
                            {r.managerTitle ? `${r.managerTitle}` : ''}
                            {r.managerTitle && r.phone ? ' · ' : ''}
                            {r.phone ? `${r.phone}` : ''}
                          </p>
                        )}
                      </td>

                      <td className="px-4 py-3">
                        <p className="font-mono text-[11px] text-[#1C1917]">{r.email}</p>
                        {!r.uid && (
                          <p className="mt-0.5 text-[10px] text-[#78716C]">
                            Pending first login
                          </p>
                        )}
                      </td>

                      <td className="px-4 py-3">
                        {isSuperAdminRole(r.role) ? (
                          <span className="inline-flex items-center gap-1 text-[11px] font-bold text-[#1C1917]">
                            <Shield className="h-3 w-3 text-[#DC1F26]" />
                            <span>{ROLE_LABEL[r.role] || 'Super Admin'}</span>
                          </span>
                        ) : (
                          <div className="space-y-0.5">
                            <span
                              className={`text-[11px] font-bold ${
                                r.role === 'admin'
                                  ? 'text-[#1C1917]'
                                  : r.role === 'manager'
                                  ? 'text-[#DC1F26]'
                                  : r.role === 'editor'
                                  ? 'text-[#9A3412]'
                                  : r.role === 'moderator'
                                  ? 'text-[#44403C]'
                                  : 'text-emerald-700'
                              }`}
                            >
                              {ROLE_LABEL[r.role] || r.role}
                            </span>
                            <p className="text-[11px] tabular-nums text-[#78716C]">
                              {permCount} permissions
                            </p>
                          </div>
                        )}
                      </td>

                      <td className="px-4 py-3">
                        <span
                          className={`rounded px-2 py-0.5 text-[11px] font-semibold ${
                            r.status === 'active'
                              ? 'bg-emerald-50 text-emerald-700'
                              : r.status === 'suspended'
                              ? 'bg-amber-50 text-amber-800'
                              : 'bg-red-50 text-[#B91C1C]'
                          }`}
                        >
                          {r.status === 'active'
                            ? 'Active'
                            : r.status === 'suspended'
                            ? 'Suspended'
                            : 'Disabled'}
                        </span>
                      </td>

                      <td className="px-4 py-3 text-[11px] text-[#57534E]">
                        {formatFirestoreDate(r.createdAt)}
                      </td>

                      <td className="px-4 py-3 text-right">
                        <div className="inline-flex flex-wrap items-center justify-end gap-1">
                          <button
                            type="button"
                            onClick={() => setViewingEntry(r)}
                            title="View Details"
                            className="inline-flex cursor-pointer items-center gap-1 rounded-md border border-[#E7E5E4] px-2 py-1 text-[11px] font-semibold text-[#1C1917] hover:border-[#1C1917]"
                          >
                            <Eye className="h-3 w-3" />
                            <span>View</span>
                          </button>

                          {isPrimary ? (
                            <span className="ml-1 text-[11px] font-medium text-[#78716C]">
                              Protected
                            </span>
                          ) : !canEditRow ? (
                            <span className="ml-1 text-[11px] text-[#78716C]">
                              Super Admin Only
                            </span>
                          ) : (
                            <>
                              <button
                                type="button"
                                onClick={() => openEditModal(r, 'full')}
                                title="Edit User"
                                className="inline-flex cursor-pointer items-center gap-1 rounded-md border border-[#E7E5E4] px-2 py-1 text-[11px] font-semibold text-[#1C1917] hover:border-[#1C1917]"
                              >
                                <Edit3 className="h-3 w-3" />
                                <span>Edit</span>
                              </button>
                              {isSuperAdmin && (
                                <button
                                  type="button"
                                  onClick={() => openEditModal(r, 'role')}
                                  title="Change Role"
                                  className="inline-flex cursor-pointer items-center gap-1 rounded-md border border-[#E7E5E4] px-2 py-1 text-[11px] font-semibold text-[#1C1917] hover:border-[#DC1F26]"
                                >
                                  <Shield className="h-3 w-3" />
                                  <span>Role</span>
                                </button>
                              )}
                              <button
                                type="button"
                                onClick={() => openEditModal(r, 'permissions')}
                                title="Edit Permissions"
                                className="inline-flex cursor-pointer items-center gap-1 rounded-md border border-[#E7E5E4] px-2 py-1 text-[11px] font-semibold text-[#1C1917] hover:border-[#DC1F26]"
                              >
                                <SlidersHorizontal className="h-3 w-3" />
                                <span>Permissions</span>
                              </button>
                              {!isSelf && (
                                <button
                                  type="button"
                                  disabled={isBusy}
                                  onClick={() => handleToggleStatus(r)}
                                  className="inline-flex cursor-pointer items-center gap-1 rounded-md border border-[#E7E5E4] px-2 py-1 text-[11px] font-semibold text-[#1C1917] hover:border-[#DC1F26] disabled:opacity-50"
                                >
                                  {r.status === 'active' ? (
                                    <>
                                      <UserX className="h-3 w-3 text-amber-700" />
                                      <span>Suspend</span>
                                    </>
                                  ) : (
                                    <>
                                      <UserCheck className="h-3 w-3 text-emerald-700" />
                                      <span>Activate</span>
                                    </>
                                  )}
                                </button>
                              )}
                              {isSuperAdmin && (
                                <button
                                  type="button"
                                  disabled={isBusy}
                                  onClick={() => openResetPasswordModal(r)}
                                  title="Set or Reset Password"
                                  className="inline-flex cursor-pointer items-center gap-1 rounded-md border border-[#E7E5E4] px-2 py-1 text-[11px] font-semibold text-[#1C1917] hover:border-[#1C1917] disabled:opacity-50"
                                >
                                  <KeyRound className="h-3 w-3" />
                                  <span>Reset</span>
                                </button>
                              )}
                              {isSuperAdmin && !isSelf && (
                                <button
                                  type="button"
                                  disabled={isBusy}
                                  onClick={() => setDeletingEntry(r)}
                                  title="Delete User"
                                  className="inline-flex cursor-pointer items-center gap-1 rounded-md border border-[#E7E5E4] px-2 py-1 text-[11px] font-semibold text-red-700 hover:bg-red-50 disabled:opacity-50"
                                >
                                  <Trash2 className="h-3 w-3" />
                                  <span>Delete</span>
                                </button>
                              )}
                            </>
                          )}
                        </div>
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
}

// ========================
// 10. USER MANAGEMENT (Super Admin Only — All Registered Accounts)
// ========================
export function AdminUserManagementPanel() {
  const { user, d1User, isSuperAdmin, isPrimarySuperAdmin, hasPermission, logAdminActivity } = useStore();
  const activeSession = user || d1User;
  const [users, setUsers] = useState<UserAccount[]>([]);
  const [usersError, setUsersError] = useState<string | null>(null);
  const [refreshingUsers, setRefreshingUsers] = useState(false);
  const [search, setSearch] = useState('');
  const [roleFilter, setRoleFilter] = useState<string>('all');
  const [statusFilter, setStatusFilter] = useState<string>('all');
  const [feedback, setFeedback] = useState<{ type: 'ok' | 'err'; text: string } | null>(null);
  const [viewingUser, setViewingUser] = useState<UserAccount | null>(null);
  const [editingPermsUser, setEditingPermsUser] = useState<UserAccount | null>(null);
  const [editPerms, setEditPerms] = useState<PermissionKey[]>([]);
  const [deletingUser, setDeletingUser] = useState<UserAccount | null>(null);
  const [busyUid, setBusyUid] = useState<string | null>(null);

  useEffect(() => {
    if (!db || !isSuperAdmin) {
      setUsers([]);
      setUsersError(null);
      return;
    }
    const unsub = onSnapshot(
      query(collection(db, 'users'), orderBy('lastLoginAt', 'desc')),
      (snap) => {
        setUsers(snap.docs.map((d) => d.data() as UserAccount));
        setUsersError(null);
      },
      (err) => {
        setUsersError(
          formatAdminFirestoreError(err, 'users_list', {
            collection: 'users',
            operation: 'READ',
          })
        );
      }
    );
    return () => unsub();
  }, [isSuperAdmin]);

  const refreshUsersDirectory = useCallback(async () => {
    if (!isSuperAdmin) return;
    setRefreshingUsers(true);
    setUsersError(null);
    try {
      const firestore = requireDb();
      const snap = await fetchCollectionFromServer(
        query(collection(firestore, 'users'), orderBy('lastLoginAt', 'desc'))
      );
      setUsers(snap.docs.map((d) => d.data() as UserAccount));
    } catch (err) {
      setUsersError(
        formatAdminFirestoreError(err, 'users_refresh', {
          collection: 'users',
          operation: 'READ',
        })
      );
    } finally {
      setRefreshingUsers(false);
    }
  }, [isSuperAdmin]);

  if (!isSuperAdmin) return null;

  const updateUserRole = async (
    target: UserAccount,
    nextRole:
      | 'customer'
      | 'admin'
      | 'manager'
      | 'editor'
      | 'moderator'
      | 'support_agent'
      | 'super_admin'
  ) => {
    if (isProtectedSuperAdminEmail(target.email) || target.uid === activeSession?.uid) return;
    if (nextRole === 'super_admin' && !isPrimarySuperAdmin) return;
    setBusyUid(target.uid);
    setFeedback(null);
    let authSession: VerifiedWriteSession | null = null;
    try {
      authSession = await ensureVerifiedAdminWriteSession({
        hasPermission,
        requiredPermission: 'admin_manage',
        superAdminOnly: true,
      });
      if (!isValidFirestoreId(target.uid)) {
        throw new AdminAuthError('validation/preflight-failed', 'ব্যবহারকারীর UID সঠিক নয়।');
      }

      const firestore = requireDb();
      const userRef = doc(firestore, 'users', target.uid);
      const userSnap = await fetchDocFromServer(userRef);
      if (!userSnap.exists()) {
        throw new AdminAuthError(
          'not-found',
          `ব্যবহারকারীর ডকুমেন্ট (users/${target.uid}) পাওয়া যায়নি। রিফ্রেশ করে আবার চেষ্টা করুন।`
        );
      }

      const now = serverTimestamp();
      const batch = writeBatch(firestore);
      const nextPermissions =
        nextRole === 'customer' ? [] : DEFAULT_ROLE_PERMISSIONS[nextRole as StaffRole];
      const isActive = target.status === 'active';
      const cleanEmail = target.email.toLowerCase();

      batch.update(
        userRef,
        buildNormalizedUserUpdatePayload({
          existingData: userSnap.data() as Record<string, unknown>,
          uid: target.uid,
          email: cleanEmail,
          fallbackDisplayName: target.displayName || cleanEmail.split('@')[0] || 'User',
          now,
          patch: {
            role: nextRole,
            permissions: nextPermissions,
          },
        })
      );
      if (nextRole === 'customer') {
        batch.delete(doc(firestore, 'rbac_roles', cleanEmail));
        batch.delete(doc(firestore, 'admins', target.uid));
      } else {
        const cleanDisplayName = (target.displayName || cleanEmail.split('@')[0] || 'Staff').slice(0, 120);
        const creatorEmail =
          authSession.email || user?.email?.toLowerCase() || PRIMARY_SUPER_ADMIN_EMAIL;
        const rbacRef = doc(firestore, 'rbac_roles', cleanEmail);
        const existingRbacSnap = await fetchDocFromServer(rbacRef);
        if (existingRbacSnap.exists()) {
          const rbacPatch: Record<string, unknown> = {
            uid: target.uid,
            displayName: cleanDisplayName,
            permissions: nextPermissions,
            role: nextRole as StaffRole,
            status: target.status,
          };
          if (target.phone) {
            rbacPatch.phone = target.phone;
          }
          batch.update(
            rbacRef,
            buildNormalizedRbacUpdatePayload({
              existingData: existingRbacSnap.data() as Record<string, unknown>,
              email: cleanEmail,
              fallbackUid: target.uid,
              fallbackDisplayName: cleanDisplayName,
              fallbackAddedByEmail: creatorEmail,
              now,
              patch: rbacPatch,
            })
          );
        } else {
          batch.set(rbacRef, {
            email: cleanEmail,
            uid: target.uid,
            displayName: cleanDisplayName,
            ...(target.phone ? { phone: target.phone } : {}),
            permissions: nextPermissions,
            role: nextRole as StaffRole,
            status: target.status,
            addedByEmail: creatorEmail,
            createdBy: creatorEmail,
            createdAt: now,
            updatedAt: now,
          });
        }

        const adminRef = doc(firestore, 'admins', target.uid);
        const adminSnap = await fetchDocFromServer(adminRef);
        if (adminSnap.exists()) {
          const existingAdminData = adminSnap.data() as Record<string, unknown>;
          batch.update(
            adminRef,
            buildNormalizedAdminUpdatePayload({
              existingData: existingAdminData,
              uid: target.uid,
              email: cleanEmail,
              fallbackDisplayName: cleanDisplayName,
              fallbackCreatorEmail: creatorEmail,
              now,
              patch: {
                role: nextRole as StaffRole,
                permissions: nextPermissions,
                active: isActive,
                isActive,
                status: target.status,
              },
            })
          );
        } else {
          batch.set(adminRef, {
            uid: target.uid,
            email: cleanEmail,
            username: '',
            name: cleanDisplayName,
            display_name: cleanDisplayName,
            ...(target.phone ? { phone: target.phone } : {}),
            permissions: nextPermissions,
            role: nextRole as StaffRole,
            active: isActive,
            isActive,
            status: target.status,
            created_by: creatorEmail,
            created_at: now,
            updated_at: now,
          });
        }
      }
      await batch.commit();

      if (activeSession) {
        try {
          const idToken = await auth?.currentUser?.getIdToken().catch(() => undefined);
          const headers: Record<string, string> = { 'Content-Type': 'application/json' };
          if (idToken) headers.Authorization = `Bearer ${idToken}`;
          await fetch('/api/admin/update-user-status', {
            method: 'POST',
            credentials: 'include',
            headers,
            body: JSON.stringify({
              uid: target.uid,
              email: cleanEmail,
              role: nextRole,
              disabled: !isActive,
            }),
          });
        } catch {
          // Non-fatal Auth claims sync
        }
      }

      await logAdminActivity(
        'change_user_role',
        'users',
        target.email,
        nextRole,
        `Changed role for ${target.email} to ${nextRole}`
      );
      setFeedback({
        type: 'ok',
        text: `${target.email} role updated to ${ROLE_LABEL[nextRole]}.`,
      });
    } catch (err) {
      setFeedback({
        type: 'err',
        text: formatAdminFirestoreError(err, 'users_update_role', {
          collection: 'users',
          documentId: target.uid,
          path: `users/${target.uid}`,
          operation: 'UPDATE',
          authSession,
        }),
      });
    } finally {
      setBusyUid(null);
    }
  };

  const toggleUserStatus = async (target: UserAccount) => {
    if (isProtectedSuperAdminEmail(target.email) || target.uid === activeSession?.uid) return;
    const nextStatus: AccountStatus = target.status === 'active' ? 'suspended' : 'active';
    setBusyUid(target.uid);
    setFeedback(null);
    let authSession: VerifiedWriteSession | null = null;
    try {
      authSession = await ensureVerifiedAdminWriteSession({
        hasPermission,
        requiredPermission: 'admin_manage',
        superAdminOnly: true,
      });
      if (!isValidFirestoreId(target.uid)) {
        throw new AdminAuthError('validation/preflight-failed', 'ব্যবহারকারীর UID সঠিক নয়।');
      }

      const firestore = requireDb();
      const userRef = doc(firestore, 'users', target.uid);
      const userSnap = await fetchDocFromServer(userRef);
      if (!userSnap.exists()) {
        throw new AdminAuthError(
          'not-found',
          `ব্যবহারকারীর ডকুমেন্ট (users/${target.uid}) পাওয়া যায়নি। রিফ্রেশ করে আবার চেষ্টা করুন।`
        );
      }

      const now = serverTimestamp();
      const batch = writeBatch(firestore);
      const isActive = nextStatus === 'active';
      const cleanEmail = target.email.toLowerCase();
      batch.update(
        userRef,
        buildNormalizedUserUpdatePayload({
          existingData: userSnap.data() as Record<string, unknown>,
          uid: target.uid,
          email: cleanEmail,
          fallbackDisplayName: target.displayName || cleanEmail.split('@')[0] || 'User',
          now,
          patch: { status: nextStatus },
        })
      );

      const rbacRef = doc(firestore, 'rbac_roles', cleanEmail);
      const rbacSnap = await fetchDocFromServer(rbacRef);
      if (rbacSnap.exists()) {
        batch.update(
          rbacRef,
          buildNormalizedRbacUpdatePayload({
            existingData: rbacSnap.data() as Record<string, unknown>,
            email: cleanEmail,
            fallbackUid: target.uid,
            fallbackDisplayName: target.displayName || cleanEmail.split('@')[0] || 'Staff',
            fallbackAddedByEmail:
              authSession.email || user?.email?.toLowerCase() || PRIMARY_SUPER_ADMIN_EMAIL,
            now,
            patch: { status: nextStatus },
          })
        );
      }

      const adminRef = doc(firestore, 'admins', target.uid);
      const adminSnap = await fetchDocFromServer(adminRef);
      if (adminSnap.exists()) {
        const existingAdminData = adminSnap.data() as Record<string, unknown>;
        batch.update(
          adminRef,
          buildNormalizedAdminUpdatePayload({
            existingData: existingAdminData,
            uid: target.uid,
            email: cleanEmail,
            fallbackDisplayName: target.displayName || cleanEmail.split('@')[0] || 'Staff',
            fallbackCreatorEmail:
              authSession.email || user?.email?.toLowerCase() || PRIMARY_SUPER_ADMIN_EMAIL,
            now,
            patch: {
              active: isActive,
              isActive,
              status: nextStatus,
            },
          })
        );
      }

      await batch.commit();

      if (activeSession) {
        try {
          const idToken = await auth?.currentUser?.getIdToken().catch(() => undefined);
          const headers: Record<string, string> = { 'Content-Type': 'application/json' };
          if (idToken) headers.Authorization = `Bearer ${idToken}`;
          await fetch('/api/admin/update-user-status', {
            method: 'POST',
            credentials: 'include',
            headers,
            body: JSON.stringify({
              uid: target.uid,
              email: cleanEmail,
              role: target.role,
              disabled: !isActive,
            }),
          });
        } catch {
          // Non-fatal
        }
      }

      await logAdminActivity('toggle_user_status', 'users', target.email, nextStatus);
      setFeedback({
        type: 'ok',
        text: `${target.email} status updated to ${nextStatus}.`,
      });
    } catch (err) {
      setFeedback({
        type: 'err',
        text: formatAdminFirestoreError(err, 'users_toggle_status', {
          collection: 'users',
          documentId: target.uid,
          path: `users/${target.uid}`,
          operation: 'UPDATE',
          authSession,
        }),
      });
    } finally {
      setBusyUid(null);
    }
  };

  const handleSaveUserPermissions = async (e: React.FormEvent) => {
    e.preventDefault();
    if (
      !editingPermsUser ||
      editingPermsUser.role === 'customer' ||
      isProtectedSuperAdminEmail(editingPermsUser.email)
    ) {
      return;
    }
    setBusyUid(editingPermsUser.uid);
    setFeedback(null);
    let authSession: VerifiedWriteSession | null = null;
    try {
      authSession = await ensureVerifiedAdminWriteSession({
        hasPermission,
        requiredPermission: 'admin_manage',
        superAdminOnly: true,
      });
      if (!isValidFirestoreId(editingPermsUser.uid)) {
        throw new AdminAuthError('validation/preflight-failed', 'ব্যবহারকারীর UID সঠিক নয়।');
      }

      const firestore = requireDb();
      const userRef = doc(firestore, 'users', editingPermsUser.uid);
      const userSnap = await fetchDocFromServer(userRef);
      if (!userSnap.exists()) {
        throw new AdminAuthError(
          'not-found',
          `ব্যবহারকারীর ডকুমেন্ট (users/${editingPermsUser.uid}) পাওয়া যায়নি। রিফ্রেশ করে আবার চেষ্টা করুন।`
        );
      }

      const now = serverTimestamp();
      const batch = writeBatch(firestore);
      const cleanEmail = editingPermsUser.email.toLowerCase();
      batch.update(
        userRef,
        buildNormalizedUserUpdatePayload({
          existingData: userSnap.data() as Record<string, unknown>,
          uid: editingPermsUser.uid,
          email: cleanEmail,
          fallbackDisplayName: editingPermsUser.displayName || cleanEmail.split('@')[0] || 'User',
          now,
          patch: { permissions: editPerms },
        })
      );

      const rbacRef = doc(firestore, 'rbac_roles', cleanEmail);
      const rbacSnap = await fetchDocFromServer(rbacRef);
      if (rbacSnap.exists()) {
        batch.update(
          rbacRef,
          buildNormalizedRbacUpdatePayload({
            existingData: rbacSnap.data() as Record<string, unknown>,
            email: cleanEmail,
            fallbackUid: editingPermsUser.uid,
            fallbackDisplayName:
              editingPermsUser.displayName || cleanEmail.split('@')[0] || 'Staff',
            fallbackAddedByEmail:
              authSession.email || user?.email?.toLowerCase() || PRIMARY_SUPER_ADMIN_EMAIL,
            now,
            patch: { permissions: editPerms },
          })
        );
      }

      const adminRef = doc(firestore, 'admins', editingPermsUser.uid);
      const adminSnap = await fetchDocFromServer(adminRef);
      if (adminSnap.exists()) {
        const existingAdminData = adminSnap.data() as Record<string, unknown>;
        batch.update(
          adminRef,
          buildNormalizedAdminUpdatePayload({
            existingData: existingAdminData,
            uid: editingPermsUser.uid,
            email: cleanEmail,
            fallbackDisplayName:
              editingPermsUser.displayName || cleanEmail.split('@')[0] || 'Staff',
            fallbackCreatorEmail:
              authSession.email || user?.email?.toLowerCase() || PRIMARY_SUPER_ADMIN_EMAIL,
            now,
            patch: {
              permissions: editPerms,
            },
          })
        );
      }

      await batch.commit();
      setFeedback({
        type: 'ok',
        text: `Updated permissions for ${editingPermsUser.email}.`,
      });
      setEditingPermsUser(null);
    } catch (err) {
      setFeedback({
        type: 'err',
        text: formatAdminFirestoreError(err, 'users_update_permissions', {
          collection: 'users',
          documentId: editingPermsUser.uid,
          path: `users/${editingPermsUser.uid}`,
          operation: 'UPDATE',
          authSession,
        }),
      });
    } finally {
      setBusyUid(null);
    }
  };

  const handleResetPassword = async (target: UserAccount) => {
    if (!activeSession) return;
    setBusyUid(target.uid);
    setFeedback(null);
    try {
      const idToken = await auth?.currentUser?.getIdToken().catch(() => undefined);
      const headers: Record<string, string> = { 'Content-Type': 'application/json' };
      if (idToken) headers.Authorization = `Bearer ${idToken}`;
      const resp = await fetch('/api/admin/reset-password', {
        method: 'POST',
        credentials: 'include',
        headers,
        body: JSON.stringify({ uid: target.uid, email: target.email }),
      });
      const json = (await resp.json().catch(() => ({}))) as { error?: string; message?: string };
      if (!resp.ok) throw new Error(json.message || json.error || 'Failed to send reset link.');
      setFeedback({
        type: 'ok',
        text: json.message || `Password reset email sent to ${target.email}.`,
      });
    } catch (err) {
      setFeedback({
        type: 'err',
        text: err instanceof Error ? err.message : 'Unable to send reset email.',
      });
    } finally {
      setBusyUid(null);
    }
  };

  const handleConfirmDelete = async () => {
    if (
      !deletingUser ||
      isProtectedSuperAdminEmail(deletingUser.email) ||
      deletingUser.uid === activeSession?.uid
    ) {
      return;
    }
    setBusyUid(deletingUser.uid);
    setFeedback(null);
    let authSession: VerifiedWriteSession | null = null;
    try {
      authSession = await ensureVerifiedAdminWriteSession({
        hasPermission,
        requiredPermission: 'admin_manage',
        superAdminOnly: true,
      });
      if (!isValidFirestoreId(deletingUser.uid)) {
        throw new AdminAuthError('validation/preflight-failed', 'ব্যবহারকারীর UID সঠিক নয়।');
      }

      let authDeleted = false;
      if (activeSession) {
        const idToken = await auth?.currentUser?.getIdToken().catch(() => undefined);
        const headers: Record<string, string> = { 'Content-Type': 'application/json' };
        if (idToken) headers.Authorization = `Bearer ${idToken}`;
        const resp = await fetch('/api/admin/delete-user', {
          method: 'POST',
          credentials: 'include',
          headers,
          body: JSON.stringify({ uid: deletingUser.uid, email: deletingUser.email }),
        });
        if (!resp.ok) {
          const errJson = (await resp.json().catch(() => ({}))) as { error?: string; message?: string };
          throw new Error(errJson.message || errJson.error || 'Auth delete failed.');
        }
        const json = (await resp.json()) as { authDeleted?: boolean };
        authDeleted = Boolean(json.authDeleted);
      }

      const firestore = requireDb();
      const cleanEmail = deletingUser.email.toLowerCase();
      const rbacRef = doc(firestore, 'rbac_roles', cleanEmail);
      const rbacSnap = await fetchDocFromServer(rbacRef).catch(() => null);
      const rbacUsername =
        rbacSnap && rbacSnap.exists() && typeof rbacSnap.data().username === 'string'
          ? rbacSnap.data().username.trim().toLowerCase()
          : '';
      const batch = writeBatch(firestore);
      batch.delete(doc(firestore, 'users', deletingUser.uid));
      batch.delete(rbacRef);
      batch.delete(doc(firestore, 'admins', deletingUser.uid));
      if (rbacUsername && rbacUsername !== 'mahmud' && isValidFirestoreId(rbacUsername)) {
        batch.delete(doc(firestore, 'admin_usernames', rbacUsername));
      }
      await batch.commit();

      await logAdminActivity('delete_user', 'users', deletingUser.email, deletingUser.displayName);
      setFeedback({
        type: 'ok',
        text: authDeleted
          ? `Deleted ${deletingUser.email} from Firebase Auth and Firestore.`
          : `Removed ${deletingUser.email} records from Firestore.`,
      });
      setDeletingUser(null);
    } catch (err) {
      setFeedback({
        type: 'err',
        text: formatAdminFirestoreError(err, 'users_delete', {
          collection: 'users',
          documentId: deletingUser.uid,
          path: `users/${deletingUser.uid}`,
          operation: 'DELETE',
          authSession,
        }),
      });
    } finally {
      setBusyUid(null);
    }
  };

  const filtered = users.filter((u) => {
    if (!u) return false;
    if (roleFilter !== 'all' && u.role !== roleFilter) return false;
    if (statusFilter !== 'all' && u.status !== statusFilter) return false;
    if (search.trim()) {
      const q = search.toLowerCase();
      return (
        (u.email || '').toLowerCase().includes(q) ||
        (u.displayName || u.name || '').toLowerCase().includes(q) ||
        (u.phone || '').toLowerCase().includes(q)
      );
    }
    return true;
  });

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="font-display text-2xl font-bold text-[#1C1917]">
            User Management
          </h2>
          <p className="text-xs text-[#57534E]">
            View registered users, change roles, inspect permissions, activate/suspend accounts, send password resets, or delete accounts.
          </p>
        </div>
        <button
          type="button"
          disabled={refreshingUsers}
          onClick={() => void refreshUsersDirectory()}
          className="inline-flex cursor-pointer items-center gap-1.5 rounded-lg border border-[#E7E5E4] bg-white px-3 py-2 text-xs font-semibold text-[#1C1917] hover:bg-[#F5F4F0] disabled:opacity-50"
        >
          <RefreshCw className={`h-3.5 w-3.5 ${refreshingUsers ? 'animate-spin' : ''}`} />
          <span>Refresh</span>
        </button>
      </div>

      {usersError && (
        <div className="rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-xs font-semibold text-[#B91C1C]">
          {usersError}
        </div>
      )}

      {feedback && (
        <div
          className={`rounded-lg border px-3 py-2 text-xs font-semibold ${
            feedback.type === 'ok'
              ? 'border-emerald-200 bg-emerald-50 text-emerald-800'
              : 'border-red-200 bg-red-50 text-[#B91C1C]'
          }`}
        >
          {feedback.text}
        </div>
      )}

      <div className="flex flex-wrap items-center gap-3">
        <input
          type="text"
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          placeholder="Search by name, email, or phone..."
          className="w-full max-w-xs rounded-lg border border-[#D6D3D1] bg-white px-3 py-2 text-xs"
        />
        <select
          value={roleFilter}
          onChange={(e) => setRoleFilter(e.target.value)}
          className="rounded-lg border border-[#D6D3D1] bg-white px-3 py-2 text-xs"
        >
          <option value="all">All Roles</option>
          <option value="super_admin">Super Admin</option>
          <option value="admin">Admin</option>
          <option value="manager">Manager</option>
          <option value="editor">Editor</option>
          <option value="moderator">Moderator</option>
          <option value="support_agent">Staff / Support Agent</option>
          <option value="customer">Customer</option>
        </select>
        <select
          value={statusFilter}
          onChange={(e) => setStatusFilter(e.target.value)}
          className="rounded-lg border border-[#D6D3D1] bg-white px-3 py-2 text-xs"
        >
          <option value="all">All Status</option>
          <option value="active">Active</option>
          <option value="suspended">Suspended</option>
          <option value="disabled">Disabled</option>
        </select>
      </div>

      {/* View Modal */}
      {viewingUser && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4">
          <div className="w-full max-w-lg rounded-2xl border border-[#E7E5E4] bg-white p-6 shadow-xl">
            <div className="flex items-start justify-between border-b border-[#F5F4F0] pb-3">
              <div>
                <h3 className="font-display text-xl font-bold text-[#1C1917]">
                  {viewingUser.displayName}
                </h3>
                <p className="font-mono text-xs text-[#57534E]">{viewingUser.email}</p>
              </div>
              <button
                type="button"
                onClick={() => setViewingUser(null)}
                className="cursor-pointer rounded-lg p-1.5 text-[#78716C] hover:bg-[#F5F4F0]"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
            <div className="mt-4 grid grid-cols-2 gap-3 text-xs">
              <div className="rounded-lg bg-[#FAFAF8] p-3">
                <p className="text-[#78716C]">Role</p>
                <p className="mt-0.5 font-bold">{ROLE_LABEL[viewingUser.role] || viewingUser.role}</p>
              </div>
              <div className="rounded-lg bg-[#FAFAF8] p-3">
                <p className="text-[#78716C]">Status</p>
                <p className="mt-0.5 font-bold capitalize">{viewingUser.status}</p>
              </div>
              <div className="rounded-lg bg-[#FAFAF8] p-3">
                <p className="text-[#78716C]">Phone</p>
                <p className="mt-0.5 font-semibold">{viewingUser.phone || '—'}</p>
              </div>
              <div className="rounded-lg bg-[#FAFAF8] p-3">
                <p className="text-[#78716C]">Created</p>
                <p className="mt-0.5 font-semibold">{formatFirestoreDate(viewingUser.createdAt)}</p>
              </div>
              <div className="col-span-2 rounded-lg bg-[#FAFAF8] p-3">
                <p className="text-[#78716C]">UID</p>
                <p className="mt-0.5 break-all font-mono text-[11px]">{viewingUser.uid}</p>
              </div>
            </div>
            <div className="mt-5 flex justify-end">
              <button
                type="button"
                onClick={() => setViewingUser(null)}
                className="cursor-pointer rounded-lg bg-[#1C1917] px-4 py-2 text-xs font-semibold text-white"
              >
                Close
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Permissions Modal */}
      {editingPermsUser && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4">
          <form
            onSubmit={handleSaveUserPermissions}
            className="max-h-[90vh] w-full max-w-xl overflow-y-auto rounded-2xl border border-[#E7E5E4] bg-white p-6 shadow-xl"
          >
            <div className="flex items-start justify-between border-b border-[#F5F4F0] pb-3">
              <div>
                <h3 className="font-display text-lg font-bold text-[#1C1917]">
                  Edit Permissions · {editingPermsUser.displayName}
                </h3>
                <p className="font-mono text-xs text-[#57534E]">{editingPermsUser.email}</p>
              </div>
              <button
                type="button"
                onClick={() => setEditingPermsUser(null)}
                className="cursor-pointer rounded-lg p-1.5 text-[#78716C] hover:bg-[#F5F4F0]"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
            <div className="mt-4 grid grid-cols-1 gap-2 sm:grid-cols-2">
              {ALL_PERMISSION_DEFINITIONS.map((perm) => (
                <label
                  key={perm.key}
                  className="flex cursor-pointer items-center gap-2 rounded border border-[#E7E5E4] bg-[#FAFAF8] px-2.5 py-2 text-xs"
                >
                  <input
                    type="checkbox"
                    checked={editPerms.includes(perm.key)}
                    onChange={() =>
                      setEditPerms((prev) =>
                        prev.includes(perm.key)
                          ? prev.filter((p) => p !== perm.key)
                          : [...prev, perm.key]
                      )
                    }
                    className="rounded border-[#D6D3D1] text-[#DC1F26]"
                  />
                  <span className="font-medium text-[#1C1917]">{perm.label}</span>
                </label>
              ))}
            </div>
            <div className="mt-5 flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setEditingPermsUser(null)}
                className="cursor-pointer rounded-lg border border-[#D6D3D1] px-4 py-2 text-xs font-semibold text-[#44403C]"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={busyUid === editingPermsUser.uid}
                className="cursor-pointer rounded-lg bg-[#1C1917] px-5 py-2 text-xs font-semibold text-white hover:bg-[#DC1F26]"
              >
                Save Permissions
              </button>
            </div>
          </form>
        </div>
      )}

      {/* Delete Confirmation Modal */}
      {deletingUser && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4">
          <div className="w-full max-w-md rounded-2xl border border-red-200 bg-white p-6 shadow-xl">
            <h3 className="font-display text-lg font-bold text-[#1C1917]">
              Delete User Account?
            </h3>
            <p className="mt-1 text-xs text-[#57534E]">
              Permanently remove <span className="font-semibold">{deletingUser.displayName}</span>{' '}
              (<span className="font-mono">{deletingUser.email}</span>)?
            </p>
            <div className="mt-5 flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setDeletingUser(null)}
                className="cursor-pointer rounded-lg border border-[#D6D3D1] px-4 py-2 text-xs font-semibold text-[#44403C]"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={busyUid === deletingUser.uid}
                onClick={handleConfirmDelete}
                className="cursor-pointer rounded-lg bg-[#DC1F26] px-4 py-2 text-xs font-semibold text-white hover:bg-[#B91C1C]"
              >
                Confirm Delete
              </button>
            </div>
          </div>
        </div>
      )}

      <div className="overflow-hidden rounded-xl border border-[#E7E5E4] bg-white">
        <div className="overflow-x-auto">
          <table className="w-full text-left text-xs">
            <thead className="border-b border-[#E7E5E4] bg-[#FAFAF8] text-[#57534E]">
              <tr>
                <th className="px-4 py-3 font-semibold">Name</th>
                <th className="px-4 py-3 font-semibold">Email</th>
                <th className="px-4 py-3 font-semibold">Role</th>
                <th className="px-4 py-3 font-semibold">Status</th>
                <th className="px-4 py-3 font-semibold">Created</th>
                <th className="px-4 py-3 text-right font-semibold">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[#F5F4F0]">
              {filtered.length === 0 ? (
                <tr>
                  <td colSpan={6} className="px-4 py-8 text-center text-[#78716C]">
                    No registered users found.
                  </td>
                </tr>
              ) : (
                filtered.map((u) => {
                  const isPrimary =
                    isProtectedSuperAdminEmail(u.email) || u.role === 'primary_super_admin';
                  const isSelf = u.uid === user?.uid;
                  const busy = busyUid === u.uid;
                  return (
                    <tr key={u.uid} className="hover:bg-[#FAFAF8]">
                      <td className="px-4 py-3">
                        <div className="flex items-center gap-2">
                          <Users className="h-4 w-4 shrink-0 text-[#78716C]" />
                          <div>
                            <p className="font-semibold text-[#1C1917]">{u.displayName}</p>
                            {u.phone && <p className="text-[11px] text-[#78716C]">{u.phone}</p>}
                          </div>
                        </div>
                      </td>
                      <td className="px-4 py-3 font-mono text-[11px] text-[#57534E]">
                        {u.email}
                      </td>
                      <td className="px-4 py-3">
                        {isPrimary || isSelf ? (
                          <span className="inline-flex items-center gap-1 rounded bg-[#1C1917] px-2.5 py-1 text-[11px] font-bold text-[#FACC15]">
                            {ROLE_LABEL[u.role] || u.role}
                          </span>
                        ) : (
                          <select
                            disabled={busy}
                            value={u.role}
                            onChange={(e) =>
                              updateUserRole(
                                u,
                                e.target.value as
                                  | 'customer'
                                  | 'admin'
                                  | 'manager'
                                  | 'editor'
                                  | 'moderator'
                                  | 'support_agent'
                                  | 'super_admin'
                              )
                            }
                            className="rounded-md border border-[#D6D3D1] bg-white px-2 py-1 text-xs font-semibold"
                          >
                            <option value="customer">Customer</option>
                            <option value="support_agent">Staff / Support Agent</option>
                            <option value="moderator">Moderator</option>
                            <option value="editor">Editor</option>
                            <option value="manager">Manager</option>
                            <option value="admin">Admin</option>
                            {isPrimarySuperAdmin && u.role === 'super_admin' && (
                              <option value="super_admin">Super Admin</option>
                            )}
                          </select>
                        )}
                      </td>
                      <td className="px-4 py-3">
                        <span
                          className={`rounded px-2 py-0.5 text-[11px] font-semibold ${
                            u.status === 'active'
                              ? 'bg-emerald-50 text-emerald-700'
                              : u.status === 'suspended'
                              ? 'bg-amber-50 text-amber-800'
                              : 'bg-red-50 text-[#B91C1C]'
                          }`}
                        >
                          {u.status === 'active'
                            ? 'Active'
                            : u.status === 'suspended'
                            ? 'Suspended'
                            : 'Disabled'}
                        </span>
                      </td>
                      <td className="px-4 py-3 text-[11px] text-[#57534E]">
                        {formatFirestoreDate(u.createdAt)}
                      </td>
                      <td className="px-4 py-3 text-right">
                        <div className="inline-flex flex-wrap items-center justify-end gap-1">
                          <button
                            type="button"
                            onClick={() => setViewingUser(u)}
                            className="inline-flex cursor-pointer items-center gap-1 rounded-md border border-[#E7E5E4] px-2 py-1 text-[11px] font-semibold text-[#1C1917] hover:border-[#1C1917]"
                          >
                            <Eye className="h-3 w-3" />
                            <span>View</span>
                          </button>

                          {!isPrimary && !isSelf ? (
                            <>
                              {u.role !== 'customer' && !isSuperAdminRole(u.role) && (
                                <button
                                  type="button"
                                  onClick={() => {
                                    setEditingPermsUser(u);
                                    setEditPerms(
                                      Array.isArray(u.permissions)
                                        ? u.permissions
                                        : DEFAULT_ROLE_PERMISSIONS[u.role as StaffRole] || []
                                    );
                                  }}
                                  className="inline-flex cursor-pointer items-center gap-1 rounded-md border border-[#E7E5E4] px-2 py-1 text-[11px] font-semibold text-[#1C1917] hover:border-[#DC1F26]"
                                >
                                  <SlidersHorizontal className="h-3 w-3" />
                                  <span>Permissions</span>
                                </button>
                              )}
                              <button
                                type="button"
                                disabled={busy}
                                onClick={() => toggleUserStatus(u)}
                                className="cursor-pointer rounded-md border border-[#E7E5E4] px-2 py-1 text-[11px] font-semibold text-[#1C1917] hover:border-[#DC1F26] disabled:opacity-50"
                              >
                                {u.status === 'active' ? 'Suspend' : 'Activate'}
                              </button>
                              <button
                                type="button"
                                disabled={busy}
                                onClick={() => handleResetPassword(u)}
                                className="cursor-pointer rounded-md border border-[#E7E5E4] px-2 py-1 text-[11px] font-semibold text-[#1C1917] hover:border-[#1C1917] disabled:opacity-50"
                              >
                                Reset
                              </button>
                              <button
                                type="button"
                                disabled={busy}
                                onClick={() => setDeletingUser(u)}
                                className="cursor-pointer rounded-md border border-[#E7E5E4] px-2 py-1 text-[11px] font-semibold text-red-700 hover:bg-red-50 disabled:opacity-50"
                              >
                                Delete
                              </button>
                            </>
                          ) : (
                            <span className="ml-1 text-[11px] text-[#78716C]">Protected</span>
                          )}
                        </div>
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
}

// ========================
// 11. SECURITY & FIREBASE APP OVERVIEW (Super Admin Only)
// ========================
export function AdminSecurityConfigPanel() {
  const { isSuperAdmin } = useStore();
  if (!isSuperAdmin) return null;

  return (
    <div className="space-y-6">
      <div>
        <h2 className="font-display text-2xl font-bold text-[#1C1917]">
          Security &amp; Firebase Application Settings
        </h2>
        <p className="text-xs text-[#57534E]">
          Firebase project ({firebasePublicInfo.expectedProjectId}), 4-tier RBAC hierarchy, and server-side user governance.
        </p>
      </div>

      {/* Public Non-Secret Firebase Configuration */}
      <div className="rounded-xl border border-[#E7E5E4] bg-white p-5">
        <div className="flex items-center justify-between gap-2 border-b border-[#F5F4F0] pb-3">
          <div className="flex items-center gap-2">
            <KeyRound className="h-4 w-4 text-[#DC1F26]" />
            <h3 className="text-sm font-bold text-[#1C1917]">
              Target Firebase Project (Public Identifiers Only)
            </h3>
          </div>
          <span
            className={`rounded px-2 py-0.5 text-[11px] font-bold ${
              firebaseConnectionStatus === 'connected'
                ? 'bg-emerald-50 text-emerald-700'
                : 'bg-amber-50 text-amber-800'
            }`}
          >
            {firebaseConnectionStatus}
          </span>
        </div>

        <div className="mt-4 grid grid-cols-1 gap-3 text-xs sm:grid-cols-2">
          <div className="rounded-lg bg-[#FAFAF8] p-3">
            <p className="text-[#78716C]">Expected Firebase Project ID</p>
            <p className="mt-0.5 font-mono font-semibold text-[#1C1917]">
              {firebasePublicInfo.expectedProjectId}
            </p>
          </div>
          <div className="rounded-lg bg-[#FAFAF8] p-3">
            <p className="text-[#78716C]">Configured Project ID</p>
            <p className="mt-0.5 font-mono font-semibold text-[#1C1917]">
              {firebasePublicInfo.projectId || '(Not set in VITE_FIREBASE_PROJECT_ID)'}
            </p>
          </div>
          <div className="rounded-lg bg-[#FAFAF8] p-3">
            <p className="text-[#78716C]">Auth Domain</p>
            <p className="mt-0.5 font-mono font-semibold text-[#1C1917]">
              {firebasePublicInfo.authDomain || '(Not set)'}
            </p>
          </div>
          <div className="rounded-lg bg-[#FAFAF8] p-3">
            <p className="text-[#78716C]">Primary Super Admin</p>
            <p className="mt-0.5 font-mono font-semibold text-[#DC1F26]">
              {PRIMARY_SUPER_ADMIN_EMAIL}
            </p>
          </div>
        </div>

        <div className="mt-4 rounded-lg border border-[#E7E5E4] bg-[#FAFAF8] p-3 text-xs text-[#44403C]">
          <p className="font-bold text-[#1C1917]">
            Cloudflare Worker Secret for Admin SDK Pre-Verified User Creation
          </p>
          <p className="mt-1 text-[11px]">
            Required: Add <code className="font-mono font-semibold">FIREBASE_SERVICE_ACCOUNT_JSON</code> as a Cloudflare Worker secret (<code className="font-mono">npx wrangler secret put FIREBASE_SERVICE_ACCOUNT_JSON</code>) for project <code className="font-mono font-semibold">{firebasePublicInfo.expectedProjectId}</code> so Admin and Manager creation runs atomically on the Worker with pre-verified Auth accounts and Firestore profile sync. Never commit service account keys to Git or frontend code.
          </p>
        </div>

        {firebaseMissingFields.length > 0 && (
          <div className="mt-4 rounded-lg border border-amber-200 bg-amber-50 p-3 text-xs text-amber-900">
            Missing env variables: {firebaseMissingFields.join(', ')}
          </div>
        )}
      </div>

      {/* Role Hierarchy Matrix */}
      <div className="rounded-xl border border-[#E7E5E4] bg-white p-5">
        <h3 className="font-display text-lg font-bold text-[#1C1917]">
          Enforced Role Hierarchy &amp; Permission Guarantees
        </h3>
        <div className="mt-4 grid grid-cols-1 gap-4 md:grid-cols-2 lg:grid-cols-3">
          <div className="rounded-lg border border-[#1C1917] bg-[#1C1917] p-4 text-white">
            <p className="text-xs font-bold text-[#FACC15]">1. Super Admin</p>
            <p className="mt-1 font-mono text-[11px] text-[#D6D3D1]">
              {PRIMARY_SUPER_ADMIN_EMAIL}
            </p>
            <ul className="mt-3 space-y-1.5 text-[11px] text-[#E7E5E4]">
              <li className="flex items-center gap-1.5">
                <CheckCircle2 className="h-3.5 w-3.5 text-[#FACC15]" />
                <span>Full catalog, CMS, SEO, media &amp; settings</span>
              </li>
              <li className="flex items-center gap-1.5">
                <CheckCircle2 className="h-3.5 w-3.5 text-[#FACC15]" />
                <span>Complaints, Live Chat, AI &amp; Reports</span>
              </li>
              <li className="flex items-center gap-1.5">
                <CheckCircle2 className="h-3.5 w-3.5 text-[#FACC15]" />
                <span>Admin, Manager, Editor, Moderator &amp; User Creation</span>
              </li>
            </ul>
          </div>

          <div className="rounded-lg border border-[#E7E5E4] bg-[#FAFAF8] p-4">
            <p className="text-xs font-bold text-[#DC1F26]">2. Admin</p>
            <p className="mt-1 text-[11px] text-[#57534E]">Catalog &amp; CMS Operations</p>
            <ul className="mt-3 space-y-1.5 text-[11px] text-[#44403C]">
              <li>• Manage Products, Categories &amp; Occasions</li>
              <li>• Manage Showrooms, Banners &amp; Greetings</li>
              <li>• View Reports &amp; optional delegated modules</li>
            </ul>
          </div>

          <div className="rounded-lg border border-[#FDE047] bg-[#FEFCE8] p-4">
            <p className="text-xs font-bold text-[#9A3412]">3. Manager</p>
            <p className="mt-1 text-[11px] text-[#57534E]">Unique Manager ID + Granular Scope</p>
            <ul className="mt-3 space-y-1.5 text-[11px] text-[#44403C]">
              <li>• Tracked via unique MGR-YYYY-XXXX ID</li>
              <li>• Custom module permissions enforced in Rules</li>
              <li>• Cannot alter Super Admin or Admin roles</li>
            </ul>
          </div>

          <div className="rounded-lg border border-[#E7E5E4] bg-[#FAFAF8] p-4">
            <p className="text-xs font-bold text-[#1C1917]">4. Editor</p>
            <p className="mt-1 text-[11px] text-[#57534E]">Catalog, Outlets &amp; Editorial Content</p>
            <ul className="mt-3 space-y-1.5 text-[11px] text-[#44403C]">
              <li>• Edit Products, Categories, Showrooms &amp; About/Contact</li>
              <li>• Manage Hero Banners, Greetings &amp; SEO</li>
              <li>• Blocked from Admin Governance &amp; System Security</li>
            </ul>
          </div>

          <div className="rounded-lg border border-[#E7E5E4] bg-[#FAFAF8] p-4">
            <p className="text-xs font-bold text-[#44403C]">5. Moderator</p>
            <p className="mt-1 text-[11px] text-[#57534E]">Care, Hiring &amp; Community Review</p>
            <ul className="mt-3 space-y-1.5 text-[11px] text-[#44403C]">
              <li>• Manage Customer Complaints &amp; Live Chat</li>
              <li>• Review Recruitment Job Applications</li>
              <li>• View Activity Reports within scope</li>
            </ul>
          </div>

          <div className="rounded-lg border border-[#E7E5E4] bg-[#FAFAF8] p-4">
            <p className="text-xs font-bold text-emerald-700">6. Staff / Support Agent</p>
            <p className="mt-1 text-[11px] text-[#57534E]">Customer Care Access</p>
            <ul className="mt-3 space-y-1.5 text-[11px] text-[#44403C]">
              <li>• Manage Customer Live Chat &amp; Online status</li>
              <li>• View &amp; resolve Customer Complaints</li>
              <li>• Blocked from Admins &amp; Site Settings</li>
            </ul>
          </div>
        </div>
      </div>
    </div>
  );
}
