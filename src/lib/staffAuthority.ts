import {
  DEFAULT_ROLE_PERMISSIONS,
  type AccountStatus,
  type AdminRecord,
  type PermissionKey,
  type RbacRoleEntry,
  type StaffRole,
  type UserRole,
} from '../types';
import type { WorkerSessionUser } from './workerApi';

export const VALID_STAFF_ROLES: readonly StaffRole[] = [
  'primary_super_admin',
  'super_admin',
  'admin',
  'manager',
  'editor',
  'moderator',
  'support_agent',
] as const;

export function toValidStaffRoleValue(role: unknown): StaffRole | null {
  return typeof role === 'string' &&
    (VALID_STAFF_ROLES as readonly string[]).includes(role)
    ? (role as StaffRole)
    : null;
}

export function sanitizeStaffPermissions(
  rawPerms: unknown,
  fallbackRole: StaffRole
): PermissionKey[] {
  const allowed = new Set<string>(DEFAULT_ROLE_PERMISSIONS.primary_super_admin);
  const list = Array.isArray(rawPerms)
    ? rawPerms.filter((p): p is PermissionKey => typeof p === 'string' && allowed.has(p))
    : [];
  return list.length > 0 ? list : DEFAULT_ROLE_PERMISSIONS[fallbackRole] ?? [];
}

export interface AuthorityEvaluationResult {
  role: UserRole;
  permissions: PermissionKey[];
  status: AccountStatus;
  docMissing: boolean;
}

export function evaluateFirestoreAuthorityDocs(params: {
  emailLower: string;
  adminDocData: AdminRecord | null;
  rbacDocData: RbacRoleEntry | null;
  userStatusValue: AccountStatus;
}): AuthorityEvaluationResult {
  const { emailLower, adminDocData, rbacDocData, userStatusValue } = params;

  if (userStatusValue === 'disabled' || userStatusValue === 'suspended') {
    return {
      role: 'customer',
      permissions: [],
      status: userStatusValue,
      docMissing: false,
    };
  }

  const rbacDisabledOrMismatched =
    rbacDocData !== null &&
    ((typeof rbacDocData.email === 'string' &&
      rbacDocData.email.trim() !== '' &&
      rbacDocData.email.trim().toLowerCase() !== emailLower) ||
      rbacDocData.status === 'disabled' ||
      rbacDocData.status === 'suspended');

  if (rbacDisabledOrMismatched) {
    return {
      role: 'customer',
      permissions: [],
      status: rbacDocData?.status === 'suspended' ? 'suspended' : 'disabled',
      docMissing: false,
    };
  }

  // Primary Authority: /admins/{uid} (with safe fallback to active /rbac_roles/{email} if incomplete)
  if (adminDocData) {
    const docEmail =
      typeof adminDocData.email === 'string'
        ? adminDocData.email.trim().toLowerCase()
        : '';
    if (docEmail && docEmail !== emailLower) {
      return {
        role: 'customer',
        permissions: [],
        status: 'disabled',
        docMissing: false,
      };
    }
    const isExplicitlyInactive =
      adminDocData.active === false ||
      adminDocData.isActive === false ||
      adminDocData.status === 'disabled' ||
      adminDocData.status === 'suspended';
    if (isExplicitlyInactive) {
      return {
        role: 'customer',
        permissions: [],
        status: adminDocData.status === 'suspended' ? 'suspended' : 'disabled',
        docMissing: false,
      };
    }
    const rawStatus =
      typeof adminDocData.status === 'string'
        ? adminDocData.status.trim().toLowerCase()
        : '';
    const hasExplicitActivityFlag =
      typeof adminDocData.active === 'boolean' ||
      typeof adminDocData.isActive === 'boolean' ||
      rawStatus !== '';
    const isExplicitlyActive =
      adminDocData.active === true ||
      adminDocData.isActive === true ||
      rawStatus === 'active' ||
      (!hasExplicitActivityFlag && adminDocData.isOnline === true);
    const adminRole = toValidStaffRoleValue(
      typeof adminDocData.role === 'string' ? adminDocData.role.trim().toLowerCase() : ''
    );
    if (isExplicitlyActive && adminRole) {
      return {
        role: adminRole,
        permissions: Array.isArray(adminDocData.permissions)
          ? adminDocData.permissions
          : rbacDocData && Array.isArray(rbacDocData.permissions)
          ? rbacDocData.permissions
          : DEFAULT_ROLE_PERMISSIONS[adminRole] ?? [],
        status: 'active',
        docMissing: false,
      };
    }
    // Fall through to rbac_roles if admins/{uid} is not explicitly disabled yet lacks role/active
    if (!rbacDocData) {
      return {
        role: 'customer',
        permissions: [],
        status: 'disabled',
        docMissing: false,
      };
    }
  }

  // Fallback Authority: /rbac_roles/{email}
  if (rbacDocData) {
    const rbacRole = toValidStaffRoleValue(
      typeof rbacDocData.role === 'string' ? rbacDocData.role.trim().toLowerCase() : ''
    );
    if (rbacDocData.status !== 'active' || !rbacRole) {
      return {
        role: 'customer',
        permissions: [],
        status: rbacDocData.status === 'suspended' ? 'suspended' : 'disabled',
        docMissing: false,
      };
    }
    return {
      role: rbacRole,
      permissions: Array.isArray(rbacDocData.permissions)
        ? rbacDocData.permissions
        : DEFAULT_ROLE_PERMISSIONS[rbacRole] ?? [],
      status: 'active',
      docMissing: false,
    };
  }

  return {
    role: 'customer',
    permissions: [],
    status: 'active',
    docMissing: true,
  };
}

export interface VerifiedWorkerAuthoritySnapshot {
  role: StaffRole;
  permissions: PermissionKey[];
  user: WorkerSessionUser;
}

/**
 * Merges Firestore authority evaluation with a verified Worker/D1 staff authority.
 * When Firestore lacks admins/{uid} & rbac_roles/{email} (docMissing === true),
 * preserves active D1 staff authority rather than reverting userRole to 'customer'.
 * Always honors explicit 'disabled' or 'suspended' flags from Firestore.
 */
export function resolveEffectiveAuthorityWithWorkerFallback(
  firestoreEval: AuthorityEvaluationResult,
  workerAuthority: VerifiedWorkerAuthoritySnapshot | null
): AuthorityEvaluationResult & { usedWorkerFallback: boolean } {
  if (firestoreEval.status === 'disabled' || firestoreEval.status === 'suspended') {
    return { ...firestoreEval, usedWorkerFallback: false };
  }
  if (firestoreEval.docMissing && workerAuthority) {
    return {
      role: workerAuthority.role,
      permissions: workerAuthority.permissions,
      status: 'active',
      docMissing: false,
      usedWorkerFallback: true,
    };
  }
  return { ...firestoreEval, usedWorkerFallback: false };
}
