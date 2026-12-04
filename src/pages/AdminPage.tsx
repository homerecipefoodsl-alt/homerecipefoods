import React, { Suspense, lazy, useCallback, useEffect, useMemo, useState } from 'react';
import {
  Activity,
  AlertTriangle,
  BadgeCheck,
  BarChart3,
  Briefcase,
  Building2,
  Calendar,
  CheckCircle2,
  ClipboardList,
  Database,
  Eye,
  EyeOff,
  FileImage,
  Grid,
  Image,
  KeyRound,
  LayoutDashboard,
  LayoutTemplate,
  Lock,
  LogOut,
  MapPin,
  MessageCircle,
  MessageSquareText,
  Package,
  RefreshCw,
  Search,
  Server,
  Settings,
  Shield,
  ShieldAlert,
  UserCog,
  Users,
} from 'lucide-react';
import { collection, limit, onSnapshot, orderBy, query } from 'firebase/firestore';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { BrandLogo } from '../components/BrandLogo';
import { useStore } from '../context/StoreContext';
import {
  OperationType,
  auth,
  db,
  firebaseConnectionStatus,
  firebaseMissingFields,
  firebasePublicInfo,
  handleFirestoreError,
  isFirebaseConfigured,
} from '../lib/firebase';
import {
  fetchCollectionFromServer,
  formatAdminFirestoreError,
} from '../lib/adminDb';
import {
  fetchAdminsFromWorker,
  fetchComplaintsFromWorker,
} from '../lib/workerApi';
import { timestampToMillis } from '../../shared/r2CatalogStore';
import type {
  ActivityLog,
  ChatSession,
  Complaint,
  RbacRoleEntry,
  StaffRole,
  UserAccount,
} from '../types';

const AdminProductsPanel = lazy(() =>
  import('../components/admin/AdminCatalogPanels').then((m) => ({
    default: m.AdminProductsPanel,
  }))
);
const AdminCategoriesPanel = lazy(() =>
  import('../components/admin/AdminCatalogPanels').then((m) => ({
    default: m.AdminCategoriesPanel,
  }))
);
const AdminOccasionsPanel = lazy(() =>
  import('../components/admin/AdminCatalogPanels').then((m) => ({
    default: m.AdminOccasionsPanel,
  }))
);
const AdminShowroomsPanel = lazy(() =>
  import('../components/admin/AdminCatalogPanels').then((m) => ({
    default: m.AdminShowroomsPanel,
  }))
);
const AdminHomepageSectionsPanel = lazy(() =>
  import('../components/admin/AdminCmsPanels').then((m) => ({
    default: m.AdminHomepageSectionsPanel,
  }))
);
const AdminMediaLibraryPanel = lazy(() =>
  import('../components/admin/AdminCmsPanels').then((m) => ({
    default: m.AdminMediaLibraryPanel,
  }))
);
const AdminSeoPanel = lazy(() =>
  import('../components/admin/AdminCmsPanels').then((m) => ({
    default: m.AdminSeoPanel,
  }))
);
const AdminActivityLogsPanel = lazy(() =>
  import('../components/admin/AdminCmsPanels').then((m) => ({
    default: m.AdminActivityLogsPanel,
  }))
);
const AdminSystemSettingsPanel = lazy(() =>
  import('../components/admin/AdminCmsPanels').then((m) => ({
    default: m.AdminSystemSettingsPanel,
  }))
);
const AdminBannersPanel = lazy(() =>
  import('../components/admin/AdminEngagementPanels').then((m) => ({
    default: m.AdminBannersPanel,
  }))
);
const AdminGreetingPanel = lazy(() =>
  import('../components/admin/AdminEngagementPanels').then((m) => ({
    default: m.AdminGreetingPanel,
  }))
);
const AdminComplaintsPanel = lazy(() =>
  import('../components/admin/AdminEngagementPanels').then((m) => ({
    default: m.AdminComplaintsPanel,
  }))
);
const AdminLiveChatPanel = lazy(() =>
  import('../components/admin/AdminEngagementPanels').then((m) => ({
    default: m.AdminLiveChatPanel,
  }))
);
const AdminSettingsPanel = lazy(() =>
  import('../components/admin/AdminEngagementPanels').then((m) => ({
    default: m.AdminSettingsPanel,
  }))
);
const AdminAboutContactPanel = lazy(() =>
  import('../components/admin/AdminEngagementPanels').then((m) => ({
    default: m.AdminAboutContactPanel,
  }))
);
const AdminRoleManagementPanel = lazy(() =>
  import('../components/admin/AdminRoleUserPanels').then((m) => ({
    default: m.AdminRoleManagementPanel,
  }))
);
const AdminUserManagementPanel = lazy(() =>
  import('../components/admin/AdminRoleUserPanels').then((m) => ({
    default: m.AdminUserManagementPanel,
  }))
);
const AdminSecurityConfigPanel = lazy(() =>
  import('../components/admin/AdminRoleUserPanels').then((m) => ({
    default: m.AdminSecurityConfigPanel,
  }))
);
const AdminReportsPanel = lazy(() =>
  import('../components/admin/AdminReportsPanel').then((m) => ({
    default: m.AdminReportsPanel,
  }))
);
const AdminRecruitmentPanel = lazy(() =>
  import('../components/admin/AdminRecruitmentPanel').then((m) => ({
    default: m.AdminRecruitmentPanel,
  }))
);

export type AdminTab =
  | 'dashboard'
  | 'products'
  | 'categories'
  | 'occasions'
  | 'showrooms'
  | 'about-contact'
  | 'homepage'
  | 'banners'
  | 'greetings'
  | 'complaints'
  | 'chat'
  | 'recruitment'
  | 'applications'
  | 'media'
  | 'reports'
  | 'seo'
  | 'settings'
  | 'admins'
  | 'users'
  | 'logs'
  | 'system'
  | 'security';

const ROLE_DISPLAY: Record<
  StaffRole,
  { label: string; scope: string; badgeClass: string }
> = {
  primary_super_admin: {
    label: 'Primary Super Admin',
    scope: 'Full Administrative Access · All Modules, CMS, Roles & Security',
    badgeClass: 'text-[#FACC15]',
  },
  super_admin: {
    label: 'Super Admin',
    scope: 'Full Administrative Access · All Modules, CMS, Roles & Security',
    badgeClass: 'text-[#FACC15]',
  },
  admin: {
    label: 'Admin',
    scope: 'Catalog & CMS Access · Products, Categories, Occasions, Showrooms, Banners & Reports',
    badgeClass: 'text-[#FACC15]',
  },
  manager: {
    label: 'Manager',
    scope: 'Delegated Operations Access · Assigned Modules & Unique Manager ID',
    badgeClass: 'text-[#FDE047]',
  },
  editor: {
    label: 'Editor',
    scope: 'Content & Catalog Access · Products, Categories, Outlets, About & Contact, Banners & SEO',
    badgeClass: 'text-[#FDE047]',
  },
  moderator: {
    label: 'Moderator',
    scope: 'Operations Review · Customer Complaints, Live Chat, Recruitment & Reports',
    badgeClass: 'text-emerald-300',
  },
  support_agent: {
    label: 'Support Agent',
    scope: 'Support Access · Customer Live Chat & Complaints',
    badgeClass: 'text-emerald-300',
  },
};

function PanelFallback() {
  return (
    <div className="flex items-center justify-center rounded-xl border border-[#E7E5E4] bg-white py-16">
      <div className="h-7 w-7 animate-spin rounded-full border-2 border-[#E7E5E4] border-t-[#DC1F26]" />
    </div>
  );
}

class AdminPanelErrorBoundary extends React.Component<
  { children: React.ReactNode; activeTab: string },
  { hasError: boolean; errorMessage: string }
> {
  constructor(props: { children: React.ReactNode; activeTab: string }) {
    super(props);
    this.state = { hasError: false, errorMessage: '' };
  }

  static getDerivedStateFromError(error: Error) {
    return {
      hasError: true,
      errorMessage: error?.message || 'Unexpected admin panel rendering error.',
    };
  }

  componentDidUpdate(prevProps: { activeTab: string }) {
    if (prevProps.activeTab !== this.props.activeTab && this.state.hasError) {
      this.setState({ hasError: false, errorMessage: '' });
    }
  }

  componentDidCatch(error: Error) {
    console.error('Admin panel error:', error?.message || error);
  }

  render() {
    if (this.state.hasError) {
      return (
        <div className="rounded-xl border border-red-200 bg-white p-6">
          <div className="flex items-start gap-3">
            <AlertTriangle className="mt-0.5 h-5 w-5 shrink-0 text-[#DC1F26]" />
            <div>
              <h3 className="font-display text-lg font-bold text-[#1C1917]">
                Unable to load this admin panel
              </h3>
              <p className="mt-1 text-xs text-[#57534E]">
                {this.state.errorMessage || 'Please try again or reload the page.'}
              </p>
              <div className="mt-4 flex flex-wrap gap-2">
                <button
                  type="button"
                  onClick={() => this.setState({ hasError: false, errorMessage: '' })}
                  className="cursor-pointer rounded-lg bg-[#1C1917] px-4 py-2 text-xs font-semibold text-white hover:bg-[#DC1F26]"
                >
                  Retry Panel
                </button>
                <button
                  type="button"
                  onClick={() => window.location.reload()}
                  className="cursor-pointer rounded-lg border border-[#D6D3D1] px-4 py-2 text-xs font-semibold text-[#1C1917]"
                >
                  Reload Page
                </button>
              </div>
            </div>
          </div>
        </div>
      );
    }
    return this.props.children;
  }
}

export function MahmudLoginScreen() {
  const {
    signInAdminWithCredentials,
    sendAdminPasswordReset,
    loginLockoutRemainingSec,
    adminAuthError,
    clearAdminAuthError,
    adminLoginInProgress,
  } = useStore();

  const [identifier, setIdentifier] = useState('');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [rememberSession, setRememberSession] = useState(true);
  const [submitting, setSubmitting] = useState(false);
  const [authError, setAuthError] = useState<string | null>(null);

  const [forgotMode, setForgotMode] = useState(false);
  const [resetIdentifier, setResetIdentifier] = useState('');
  const [resetSending, setResetSending] = useState(false);
  const [resetMessage, setResetMessage] = useState<string | null>(null);
  const [resetError, setResetError] = useState<string | null>(null);

  const visibleAuthError = authError || adminAuthError;
  const isSubmitting = submitting || adminLoginInProgress;

  const handleLoginSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (loginLockoutRemainingSec > 0 || isSubmitting) return;

    setAuthError(null);
    clearAdminAuthError();
    setSubmitting(true);
    try {
      await signInAdminWithCredentials(identifier, password, rememberSession);
    } catch (err) {
      setAuthError(
        err instanceof Error
          ? err.message
          : 'Username/email or password is incorrect.'
      );
    } finally {
      setSubmitting(false);
    }
  };

  const handleResetSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!resetIdentifier.trim()) return;
    setResetSending(true);
    setResetMessage(null);
    setResetError(null);
    try {
      await sendAdminPasswordReset(resetIdentifier);
      setResetMessage(
        'If an active administrator account matches that username or email, a password reset link has been sent.'
      );
    } catch (err) {
      setResetError(
        err instanceof Error
          ? err.message
          : 'Unable to send reset email right now. Verify Firebase Auth settings for homerecipefoods.'
      );
    } finally {
      setResetSending(false);
    }
  };

  return (
    <div className="flex min-h-screen flex-col items-center justify-center bg-[#FAFAF8] px-4 py-12">
      <div className="w-full max-w-md overflow-hidden rounded-2xl border border-[#E7E5E4] bg-white shadow-lg">
        {/* Official Brand Header */}
        <div className="flex flex-col items-center justify-center border-b border-white/10 bg-[#1C1917] px-6 py-7 text-center">
          <BrandLogo variant="header" />
          <p className="mt-3 font-mono text-[11px] font-semibold tracking-widest text-[#FACC15] uppercase">
            Secure Management Portal
          </p>
        </div>

        <div className="p-6 sm:p-8">
          <div className="text-center">
            <div className="mx-auto flex h-11 w-11 items-center justify-center rounded-full bg-red-50 text-[#DC1F26]">
              <Lock className="h-5 w-5" />
            </div>
            <h1 className="font-display mt-3 text-2xl font-bold text-[#1C1917]">
              Home Recipe Foods
            </h1>
            <p className="mt-0.5 text-sm font-semibold text-[#57534E]">
              Admin &amp; Manager Login
            </p>
          </div>

          {!isFirebaseConfigured && (
            <div className="mt-5 rounded-xl border border-amber-300 bg-amber-50 p-3.5 text-left text-xs text-amber-950">
              <div className="flex items-start gap-2">
                <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-amber-700" />
                <div>
                  <p className="font-bold">
                    Firebase Project Not Connected ({firebaseConnectionStatus})
                  </p>
                  <p className="mt-1 leading-relaxed">
                    Configure public <code className="font-mono">VITE_FIREBASE_*</code> environment variables for existing project{' '}
                    <code className="font-mono font-bold">homerecipefoods</code> before signing in.
                  </p>
                  {firebaseMissingFields.length > 0 && (
                    <p className="mt-1 font-mono text-[10px] text-amber-900">
                      Missing: {firebaseMissingFields.join(', ')}
                    </p>
                  )}
                </div>
              </div>
            </div>
          )}

          {forgotMode ? (
            <form onSubmit={handleResetSubmit} className="mt-6 space-y-4">
              <div>
                <h2 className="text-sm font-bold text-[#1C1917]">Reset Password</h2>
                <p className="mt-1 text-xs text-[#57534E]">
                  Enter your administrator username or email address to receive a Firebase password reset email.
                </p>
              </div>

              {resetMessage && (
                <div className="rounded-lg border border-emerald-200 bg-emerald-50 px-3 py-2.5 text-xs font-medium text-emerald-900">
                  {resetMessage}
                </div>
              )}

              {resetError && (
                <div className="rounded-lg border border-red-200 bg-red-50 px-3 py-2.5 text-xs font-semibold text-[#B91C1C]">
                  {resetError}
                </div>
              )}

              <div>
                <label className="mb-1.5 block text-xs font-semibold text-[#1C1917]">
                  Username or Email
                </label>
                <input
                  type="text"
                  required
                  autoComplete="username"
                  value={resetIdentifier}
                  onChange={(e) => setResetIdentifier(e.target.value)}
                  placeholder="username or admin@email.com"
                  className="w-full rounded-lg border border-[#D6D3D1] bg-[#FAFAF8] px-3.5 py-2.5 text-sm text-[#1C1917] focus:border-[#DC1F26] focus:bg-white focus:outline-none"
                />
              </div>

              <button
                type="submit"
                disabled={resetSending || !isFirebaseConfigured}
                className="w-full cursor-pointer rounded-lg bg-[#1C1917] px-5 py-3 text-sm font-semibold text-white transition-colors hover:bg-[#DC1F26] disabled:cursor-not-allowed disabled:opacity-50"
              >
                {resetSending ? 'Sending Reset Link...' : 'Send Password Reset Email'}
              </button>

              <button
                type="button"
                onClick={() => {
                  setForgotMode(false);
                  setResetMessage(null);
                  setResetError(null);
                }}
                className="w-full cursor-pointer text-center text-xs font-semibold text-[#57534E] hover:text-[#1C1917]"
              >
                Back to Login
              </button>
            </form>
          ) : (
            <form onSubmit={handleLoginSubmit} className="mt-6 space-y-4">
              {visibleAuthError && (
                <div className="rounded-lg border border-red-200 bg-red-50 px-3.5 py-2.5 text-xs font-semibold text-[#B91C1C]">
                  {visibleAuthError}
                </div>
              )}

              {loginLockoutRemainingSec > 0 && (
                <div className="rounded-lg border border-amber-300 bg-amber-50 px-3.5 py-2.5 text-xs font-semibold text-amber-900">
                  Too many failed attempts. Please wait{' '}
                  <span className="font-mono font-bold">{loginLockoutRemainingSec}s</span> before retrying.
                </div>
              )}

              <div>
                <label
                  htmlFor="mahmud-identifier"
                  className="mb-1.5 block text-xs font-semibold text-[#1C1917]"
                >
                  Username or Email
                </label>
                <input
                  id="mahmud-identifier"
                  type="text"
                  required
                  autoComplete="username"
                  value={identifier}
                  onChange={(e) => {
                    setIdentifier(e.target.value);
                    if (authError || adminAuthError) {
                      setAuthError(null);
                      clearAdminAuthError();
                    }
                  }}
                  placeholder="Enter username or email"
                  className="w-full rounded-lg border border-[#D6D3D1] bg-[#FAFAF8] px-3.5 py-2.5 text-sm text-[#1C1917] focus:border-[#DC1F26] focus:bg-white focus:outline-none"
                />
              </div>

              <div>
                <label
                  htmlFor="mahmud-password"
                  className="mb-1.5 block text-xs font-semibold text-[#1C1917]"
                >
                  Password
                </label>
                <div className="relative">
                  <input
                    id="mahmud-password"
                    type={showPassword ? 'text' : 'password'}
                    required
                    autoComplete="current-password"
                    value={password}
                    onChange={(e) => {
                      setPassword(e.target.value);
                      if (authError || adminAuthError) {
                        setAuthError(null);
                        clearAdminAuthError();
                      }
                    }}
                    placeholder="Enter your password"
                    className="w-full rounded-lg border border-[#D6D3D1] bg-[#FAFAF8] py-2.5 pr-10 pl-3.5 text-sm text-[#1C1917] focus:border-[#DC1F26] focus:bg-white focus:outline-none"
                  />
                  <button
                    type="button"
                    aria-label={showPassword ? 'Hide password' : 'Show password'}
                    onClick={() => setShowPassword((prev) => !prev)}
                    className="absolute inset-y-0 right-0 flex cursor-pointer items-center px-3 text-[#78716C] hover:text-[#1C1917]"
                  >
                    {showPassword ? (
                      <EyeOff className="h-4 w-4" />
                    ) : (
                      <Eye className="h-4 w-4" />
                    )}
                  </button>
                </div>
              </div>

              <div className="flex items-center justify-between text-xs">
                <label className="inline-flex cursor-pointer items-center gap-2 font-medium text-[#44403C]">
                  <input
                    type="checkbox"
                    checked={rememberSession}
                    onChange={(e) => setRememberSession(e.target.checked)}
                    className="rounded border-[#D6D3D1] text-[#DC1F26] focus:ring-[#DC1F26]"
                  />
                  <span>Remember Session</span>
                </label>

                <button
                  type="button"
                  onClick={() => {
                    setResetIdentifier(identifier);
                    setForgotMode(true);
                  }}
                  className="cursor-pointer font-semibold text-[#DC1F26] hover:underline"
                >
                  Forgot Password?
                </button>
              </div>

              <button
                type="submit"
                disabled={isSubmitting || loginLockoutRemainingSec > 0}
                className="mt-2 w-full cursor-pointer rounded-lg bg-[#DC1F26] px-5 py-3 text-sm font-semibold text-white transition-colors hover:bg-[#B91C1C] disabled:cursor-not-allowed disabled:opacity-50"
              >
                {isSubmitting ? 'Authenticating...' : 'Login'}
              </button>
            </form>
          )}

          <div className="mt-6 border-t border-[#F5F4F0] pt-4 text-center">
            <Link
              to="/"
              className="text-xs font-medium text-[#78716C] transition-colors hover:text-[#1C1917]"
            >
              ← Return to Home Recipe Foods Storefront
            </Link>
          </div>
        </div>
      </div>
    </div>
  );
}

export function AdminPage() {
  const { section } = useParams<{ section?: string }>();
  const navigate = useNavigate();

  const {
    allProducts,
    allCategories,
    allShowrooms,
    user,
    d1User,
    authReady,
    staffRole,
    permissions,
    hasPermission,
    adminProfile,
    accountStatus,
    isSuperAdmin,
    adminCheckLoading,
    adminLoginInProgress,
    firestoreEmpty,
    signOutAdmin,
    seedDemoCatalog,
    productsError,
    showroomsError,
    cmsSyncError,
    refreshingStoreData,
    refreshStoreData,
  } = useStore();

  const [fsComplaints, setFsComplaints] = useState<Complaint[]>([]);
  const [d1Complaints, setD1Complaints] = useState<Complaint[]>([]);
  const [chatSessions, setChatSessions] = useState<ChatSession[]>([]);
  const [fsStaffRoles, setFsStaffRoles] = useState<RbacRoleEntry[]>([]);
  const [d1StaffRoles, setD1StaffRoles] = useState<RbacRoleEntry[]>([]);
  const [registeredUsers, setRegisteredUsers] = useState<UserAccount[]>([]);
  const [recentActivities, setRecentActivities] = useState<ActivityLog[]>([]);
  const [adminDataError, setAdminDataError] = useState<string | null>(null);
  const [refreshingAdminData, setRefreshingAdminData] = useState(false);
  const [seeding, setSeeding] = useState(false);
  const [seedDone, setSeedDone] = useState(false);

  const complaints = useMemo(() => {
    const merged = new Map<string, Complaint>();
    for (const c of fsComplaints) {
      if (c?.id) merged.set(c.id, c);
    }
    for (const c of d1Complaints) {
      if (!c?.id) continue;
      const existing = merged.get(c.id);
      if (!existing) {
        merged.set(c.id, c);
        continue;
      }
      const d1Ms = timestampToMillis(c.updatedAt || c.createdAt);
      const fsMs = timestampToMillis(existing.updatedAt || existing.createdAt);
      if (d1Ms >= fsMs) {
        merged.set(c.id, c);
      }
    }
    return Array.from(merged.values()).sort(
      (a, b) => timestampToMillis(b.createdAt) - timestampToMillis(a.createdAt)
    );
  }, [fsComplaints, d1Complaints]);

  const staffRoles = useMemo(() => {
    const merged = new Map<string, RbacRoleEntry>();
    for (const r of fsStaffRoles) {
      const key = (r?.email || '').trim().toLowerCase();
      if (key) merged.set(key, { ...r, email: key });
    }
    for (const r of d1StaffRoles) {
      const key = (r?.email || '').trim().toLowerCase();
      if (!key) continue;
      const existing = merged.get(key);
      if (!existing) {
        merged.set(key, { ...r, email: key });
        continue;
      }
      const d1Ms = timestampToMillis(r.updatedAt || r.createdAt);
      const fsMs = timestampToMillis(existing.updatedAt || existing.createdAt);
      merged.set(key, d1Ms >= fsMs ? { ...existing, ...r, email: key } : { ...r, ...existing, email: key });
    }
    return Array.from(merged.values());
  }, [fsStaffRoles, d1StaffRoles]);

  useEffect(() => {
    document.title = 'Admin Console – Home Recipe Foods';
  }, []);

  const canComplaints = hasPermission('complaints_manage');
  const canChat = hasPermission('chat_manage');
  const canRecruitment =
    isSuperAdmin || hasPermission('recruitment_manage') || staffRole === 'admin';
  const canStaffDirectory = isSuperAdmin || hasPermission('manager_manage');
  const canLogs = isSuperAdmin || hasPermission('dashboard_view') || hasPermission('reports_view');

  const loadD1AdminCollections = useCallback(async () => {
    const token = await auth?.currentUser?.getIdToken().catch(() => undefined);
    const results = await Promise.allSettled([
      canComplaints ? fetchComplaintsFromWorker(token) : Promise.resolve(null),
      canStaffDirectory ? fetchAdminsFromWorker(token) : Promise.resolve(null),
    ]);
    let complaintsLoaded = false;
    let adminsLoaded = false;

    const cmpRes = results[0];
    if (canComplaints && cmpRes.status === 'fulfilled' && cmpRes.value) {
      complaintsLoaded = true;
      setD1Complaints(cmpRes.value.items as unknown as Complaint[]);
    }

    const admRes = results[1];
    if (canStaffDirectory && admRes.status === 'fulfilled' && admRes.value) {
      adminsLoaded = true;
      setD1StaffRoles(
        admRes.value.items.map((a) => ({
          email: a.email.toLowerCase(),
          uid: a.uid || '',
          username: a.username || '',
          name: a.name || a.displayName || a.email,
          displayName: a.displayName || a.display_name || a.name || a.email,
          phone: a.phone || '',
          managerId: a.managerId || a.manager_id || '',
          managerTitle: a.managerTitle || a.manager_title || '',
          role: (a.role || 'staff') as StaffRole,
          permissions: (a.permissions || []) as RbacRoleEntry['permissions'],
          status: (a.status || 'active') as RbacRoleEntry['status'],
          addedByEmail: a.addedByEmail || '',
          createdBy: a.createdBy || '',
          createdAt: a.createdAt || '',
          updatedAt: a.updatedAt || '',
        }))
      );
    }

    return { complaintsLoaded, adminsLoaded };
  }, [canComplaints, canStaffDirectory]);

  // Cloudflare D1 + Firestore subscriptions strictly aligned with user permissions
  useEffect(() => {
    if (!authReady || !staffRole || accountStatus !== 'active') {
      setFsComplaints([]);
      setD1Complaints([]);
      setChatSessions([]);
      setFsStaffRoles([]);
      setD1StaffRoles([]);
      setRegisteredUsers([]);
      setRecentActivities([]);
      return;
    }

    void loadD1AdminCollections();

    if (!db) {
      setFsComplaints([]);
      setChatSessions([]);
      setFsStaffRoles([]);
      setRegisteredUsers([]);
      setRecentActivities([]);
      return;
    }

    const activeDb = db;
    const unsubs: Array<() => void> = [];

    if (canComplaints) {
      unsubs.push(
        onSnapshot(
          query(collection(activeDb, 'complaints'), orderBy('createdAt', 'desc')),
          (snap) => {
            setFsComplaints(snap.docs.map((d) => ({ ...(d.data() as Complaint), id: d.id })));
          },
          (err) => {
            console.warn('Firestore complaints listener warning (D1 primary active):', err);
          }
        )
      );
    }

    if (canChat) {
      unsubs.push(
        onSnapshot(
          query(collection(activeDb, 'chat_sessions'), orderBy('updatedAt', 'desc')),
          (snap) => {
            setChatSessions(
              snap.docs.map((d) => ({ ...(d.data() as ChatSession), id: d.id }))
            );
          },
          (err) => {
            setAdminDataError(
              formatAdminFirestoreError(err, 'chat_sessions_listen', {
                collection: 'chat_sessions',
                operation: 'READ',
                staffRole,
              })
            );
            try {
              handleFirestoreError(err, OperationType.LIST, 'chat_sessions');
            } catch {
              // Handled cleanly
            }
          }
        )
      );
    }

    if (canStaffDirectory) {
      unsubs.push(
        onSnapshot(
          collection(activeDb, 'rbac_roles'),
          (snap) => {
            setFsStaffRoles(
              snap.docs.map((d) => ({ ...(d.data() as RbacRoleEntry), email: d.id }))
            );
          },
          (err) => {
            console.warn('Firestore rbac_roles listener warning (D1 primary active):', err);
          }
        )
      );
    }

    if (isSuperAdmin) {
      unsubs.push(
        onSnapshot(
          collection(activeDb, 'users'),
          (snap) => {
            setRegisteredUsers(
              snap.docs.map((d) => ({ ...(d.data() as UserAccount), uid: d.id }))
            );
          },
          (err) => {
            console.warn('Firestore users listener warning:', err);
          }
        )
      );
    }

    if (canLogs) {
      unsubs.push(
        onSnapshot(
          query(collection(activeDb, 'activity_logs'), orderBy('timestamp', 'desc'), limit(8)),
          (snap) => {
            setRecentActivities(
              snap.docs.map((d) => ({ ...(d.data() as ActivityLog), id: d.id }))
            );
          },
          (err) => {
            console.warn('Firestore activity_logs listener warning:', err);
          }
        )
      );
    }

    return () => {
      unsubs.forEach((u) => u());
    };
  }, [
    authReady,
    staffRole,
    accountStatus,
    canComplaints,
    canChat,
    canStaffDirectory,
    isSuperAdmin,
    canLogs,
    loadD1AdminCollections,
  ]);

  const refreshAdminData = useCallback(async () => {
    setRefreshingAdminData(true);
    setAdminDataError(null);
    const activeDb = db;
    const failedParts: string[] = [];

    try {
      const [, d1Status] = await Promise.all([
        refreshStoreData(),
        authReady && staffRole && accountStatus === 'active'
          ? loadD1AdminCollections()
          : Promise.resolve({ complaintsLoaded: false, adminsLoaded: false }),
      ]);

      if (activeDb && authReady && staffRole && accountStatus === 'active') {
        const jobs: Array<{ key: string; optionalIfD1?: boolean; promise: Promise<void> }> = [];

        if (canComplaints) {
          jobs.push({
            key: 'complaints',
            optionalIfD1: d1Status.complaintsLoaded,
            promise: fetchCollectionFromServer(
              query(collection(activeDb, 'complaints'), orderBy('createdAt', 'desc'))
            ).then((snap) => {
              setFsComplaints(snap.docs.map((d) => ({ ...(d.data() as Complaint), id: d.id })));
            }),
          });
        }
        if (canChat) {
          jobs.push({
            key: 'chat_sessions',
            promise: fetchCollectionFromServer(
              query(collection(activeDb, 'chat_sessions'), orderBy('updatedAt', 'desc'))
            ).then((snap) => {
              setChatSessions(
                snap.docs.map((d) => ({ ...(d.data() as ChatSession), id: d.id }))
              );
            }),
          });
        }
        if (canStaffDirectory) {
          jobs.push({
            key: 'rbac_roles',
            optionalIfD1: d1Status.adminsLoaded,
            promise: fetchCollectionFromServer(collection(activeDb, 'rbac_roles')).then(
              (snap) => {
                setFsStaffRoles(
                  snap.docs.map((d) => ({ ...(d.data() as RbacRoleEntry), email: d.id }))
                );
              }
            ),
          });
        }
        if (isSuperAdmin) {
          jobs.push({
            key: 'users',
            optionalIfD1: d1Status.adminsLoaded,
            promise: fetchCollectionFromServer(collection(activeDb, 'users')).then((snap) => {
              setRegisteredUsers(
                snap.docs.map((d) => ({ ...(d.data() as UserAccount), uid: d.id }))
              );
            }),
          });
        }
        if (canLogs) {
          jobs.push({
            key: 'activity_logs',
            optionalIfD1: true,
            promise: fetchCollectionFromServer(
              query(collection(activeDb, 'activity_logs'), orderBy('timestamp', 'desc'), limit(8))
            ).then((snap) => {
              setRecentActivities(
                snap.docs.map((d) => ({ ...(d.data() as ActivityLog), id: d.id }))
              );
            }),
          });
        }

        const results = await Promise.allSettled(jobs.map((j) => j.promise));
        results.forEach((res, idx) => {
          if (res.status === 'rejected' && !jobs[idx].optionalIfD1) {
            failedParts.push(jobs[idx].key);
          }
        });
      }

      if (failedParts.length > 0) {
        setAdminDataError(
          `অ্যাডমিন ডাটা রিফ্রেশ আংশিক ব্যর্থ হয়েছে (${failedParts.join(', ')})।`
        );
      }
    } finally {
      setRefreshingAdminData(false);
    }
  }, [
    refreshStoreData,
    loadD1AdminCollections,
    authReady,
    staffRole,
    accountStatus,
    canComplaints,
    canChat,
    canStaffDirectory,
    isSuperAdmin,
    canLogs,
  ]);

  const openComplaints = complaints.filter(
    (c) => c.status === 'New' || c.status === 'Reviewing' || c.status === 'In Progress'
  ).length;
  const resolvedComplaints = complaints.filter(
    (c) => c.status === 'Resolved' || c.status === 'Closed'
  ).length;
  const activeChats = chatSessions.filter((s) => s.status !== 'closed').length;

  const totalAdminsCount = staffRoles.filter(
    (r) => r.role === 'admin' && r.status === 'active'
  ).length;
  const totalManagersCount = staffRoles.filter(
    (r) => r.role === 'manager' && r.status === 'active'
  ).length;

  const allowedNavItems = useMemo(() => {
    if (!staffRole || accountStatus !== 'active') return [];

    const items: { id: AdminTab; label: string; icon: React.ReactNode }[] = [];

    if (hasPermission('dashboard_view')) {
      items.push({
        id: 'dashboard',
        label: 'Dashboard',
        icon: <LayoutDashboard className="h-4 w-4" />,
      });
    }

    if (hasPermission('products_view')) {
      items.push({
        id: 'products',
        label: 'Products',
        icon: <Package className="h-4 w-4" />,
      });
    }

    if (hasPermission('categories_manage')) {
      items.push(
        { id: 'categories', label: 'Categories', icon: <Grid className="h-4 w-4" /> },
        { id: 'occasions', label: 'Occasions', icon: <Calendar className="h-4 w-4" /> }
      );
    }

    if (hasPermission('showrooms_manage')) {
      items.push({
        id: 'showrooms',
        label: 'Outlets & Showrooms',
        icon: <MapPin className="h-4 w-4" />,
      });
    }

    if (isSuperAdmin || hasPermission('settings_view') || hasPermission('showrooms_manage')) {
      items.push({
        id: 'about-contact',
        label: 'About & Contact CMS',
        icon: <Building2 className="h-4 w-4" />,
      });
    }

    if (hasPermission('banners_manage')) {
      items.push(
        {
          id: 'homepage',
          label: 'Homepage Sections',
          icon: <LayoutTemplate className="h-4 w-4" />,
        },
        { id: 'banners', label: 'Hero Banners', icon: <Image className="h-4 w-4" /> },
        {
          id: 'greetings',
          label: 'Greetings',
          icon: <MessageSquareText className="h-4 w-4" />,
        },
        { id: 'media', label: 'Media Library', icon: <FileImage className="h-4 w-4" /> }
      );
    }

    if (hasPermission('complaints_manage')) {
      items.push({
        id: 'complaints',
        label: `Complaints (${openComplaints})`,
        icon: <ShieldAlert className="h-4 w-4" />,
      });
    }

    if (hasPermission('chat_manage')) {
      items.push({
        id: 'chat',
        label: `Live Chat & AI (${activeChats})`,
        icon: <MessageCircle className="h-4 w-4" />,
      });
    }

    if (canRecruitment) {
      items.push(
        {
          id: 'recruitment',
          label: 'Recruitment',
          icon: <Briefcase className="h-4 w-4" />,
        },
        {
          id: 'applications',
          label: 'Applications',
          icon: <ClipboardList className="h-4 w-4" />,
        }
      );
    }

    if (hasPermission('reports_view')) {
      items.push({
        id: 'reports',
        label: 'Reports & Analytics',
        icon: <BarChart3 className="h-4 w-4" />,
      });
    }

    if (hasPermission('seo_manage')) {
      items.push({
        id: 'seo',
        label: 'SEO & OpenGraph',
        icon: <Search className="h-4 w-4" />,
      });
    }

    if (hasPermission('settings_view')) {
      items.push({
        id: 'settings',
        label: 'Website & AI Settings',
        icon: <Settings className="h-4 w-4" />,
      });
    }

    if (isSuperAdmin || hasPermission('manager_manage') || hasPermission('admin_manage')) {
      items.push({
        id: 'admins',
        label: 'Admin Management',
        icon: <UserCog className="h-4 w-4" />,
      });
    }

    if (isSuperAdmin) {
      items.push({
        id: 'users',
        label: 'User Management',
        icon: <Users className="h-4 w-4" />,
      });
    }

    if (isSuperAdmin || hasPermission('reports_view')) {
      items.push({
        id: 'logs',
        label: 'Activity Logs',
        icon: <Activity className="h-4 w-4" />,
      });
    }

    if (isSuperAdmin || hasPermission('settings_view')) {
      items.push({
        id: 'system',
        label: 'System & Cloudflare',
        icon: <Server className="h-4 w-4" />,
      });
    }

    if (isSuperAdmin) {
      items.push({
        id: 'security',
        label: 'Security & Firebase',
        icon: <KeyRound className="h-4 w-4" />,
      });
    }

    return items;
  }, [
    staffRole,
    accountStatus,
    hasPermission,
    isSuperAdmin,
    canRecruitment,
    openComplaints,
    activeChats,
  ]);

  const activeTab: AdminTab = useMemo(() => {
    const requested = section as AdminTab | undefined;
    if (requested && allowedNavItems.some((item) => item.id === requested)) {
      return requested;
    }
    return allowedNavItems[0]?.id ?? 'dashboard';
  }, [section, allowedNavItems]);

  const selectTab = (nextTab: AdminTab) => {
    navigate(`/mahmud/${nextTab}`);
  };

  const handleSeed = async () => {
    setSeeding(true);
    try {
      await seedDemoCatalog();
      setSeedDone(true);
    } finally {
      setSeeding(false);
    }
  };

  if ((!authReady || adminCheckLoading) && !adminLoginInProgress) {
    return (
      <div className="flex min-h-screen flex-col items-center justify-center bg-[#FAFAF8] px-4 py-24 text-center">
        <div className="mx-auto h-10 w-10 animate-spin rounded-full border-2 border-[#E7E5E4] border-t-[#DC1F26]" />
        <p className="mt-4 text-sm text-[#57534E]">Verifying administrator session...</p>
      </div>
    );
  }

  const activeUser = user || d1User;

  if (!activeUser || adminLoginInProgress) {
    return <MahmudLoginScreen />;
  }

  if (!staffRole || accountStatus !== 'active') {
    return (
      <div className="flex min-h-screen items-center justify-center bg-[#FAFAF8] px-4 py-20">
        <div className="w-full max-w-md overflow-hidden rounded-2xl border border-red-200 bg-white text-center shadow-sm">
          <div className="flex justify-center bg-[#1C1917] px-6 py-5">
            <BrandLogo variant="compact" />
          </div>
          <div className="p-8">
            <ShieldAlert className="mx-auto h-10 w-10 text-[#DC1F26]" />
            <h1 className="font-display mt-3 text-2xl font-bold text-[#1C1917]">
              {accountStatus === 'suspended'
                ? 'Account Suspended'
                : accountStatus === 'disabled'
                ? 'Account Disabled'
                : 'Access Restricted (403)'}
            </h1>
            <p className="mt-2 text-xs leading-relaxed text-[#57534E]">
              Your account ({activeUser.email}) is not active in the authorized admin, manager, or support directory, or requires a password-based administrator sign-in.
            </p>
            <p className="font-bn mt-1.5 text-[11px] text-[#78716C]">
              আপনার অ্যাকাউন্টটি অনুমোদিত অ্যাডমিন বা ম্যানেজার তালিকায় সক্রিয় নয়।
            </p>
            <div className="mt-6 flex flex-wrap items-center justify-center gap-3">
              <Link
                to="/"
                className="inline-flex items-center rounded-lg border border-[#D6D3D1] px-4 py-2.5 text-xs font-semibold text-[#1C1917] hover:border-[#1C1917]"
              >
                Back to Home
              </Link>
              <button
                type="button"
                onClick={signOutAdmin}
                className="inline-flex cursor-pointer items-center gap-2 rounded-lg bg-[#1C1917] px-5 py-2.5 text-xs font-semibold text-white hover:bg-[#DC1F26]"
              >
                <LogOut className="h-4 w-4" />
                <span>Sign Out</span>
              </button>
            </div>
          </div>
        </div>
      </div>
    );
  }

  const roleMeta = ROLE_DISPLAY[staffRole];

  return (
    <div className="min-h-screen bg-[#FAFAF8]">
      <div className="mx-auto max-w-7xl px-4 py-8 sm:px-6 lg:px-8">
        {/* Top Admin Header */}
        <div className="flex flex-col justify-between gap-4 rounded-2xl bg-[#1C1917] px-6 py-5 text-white sm:flex-row sm:items-center">
          <div className="flex flex-wrap items-center gap-4">
            <BrandLogo variant="header" />
            <div className="border-l border-white/15 pl-4">
              <div className="flex flex-wrap items-center gap-2 text-xs font-semibold">
                <span className={`inline-flex items-center gap-1 ${roleMeta.badgeClass}`}>
                  <Shield className="h-3.5 w-3.5" />
                  <span>{roleMeta.label}</span>
                </span>
                {adminProfile?.manager_id && (
                  <span className="inline-flex items-center gap-1 font-mono text-[11px] text-[#FACC15]">
                    · <BadgeCheck className="h-3 w-3" />
                    <span>{adminProfile.manager_id}</span>
                  </span>
                )}
                <span className="text-[#D6D3D1]">·</span>
                <span className="text-[#FACC15]">
                  Home Recipe Foods · /mahmud Console
                </span>
              </div>
              <h1 className="font-display mt-1 text-2xl font-bold text-white sm:text-3xl">
                Management Dashboard
              </h1>
              <p className="mt-0.5 text-[11px] text-[#D6D3D1]">{roleMeta.scope}</p>
            </div>
          </div>
          <div className="flex flex-wrap items-center gap-3">
            <button
              type="button"
              onClick={refreshAdminData}
              disabled={refreshingAdminData || refreshingStoreData}
              className="inline-flex cursor-pointer items-center gap-1.5 rounded-lg border border-white/20 px-3 py-2 text-xs font-semibold text-[#E7E5E4] transition-colors hover:bg-white/10 disabled:opacity-50"
            >
              <RefreshCw
                className={`h-3.5 w-3.5 ${
                  refreshingAdminData || refreshingStoreData ? 'animate-spin' : ''
                }`}
              />
              <span>
                {refreshingAdminData || refreshingStoreData ? 'Syncing...' : 'Refresh Data'}
              </span>
            </button>
            <Link
              to="/"
              className="rounded-lg border border-white/20 px-3 py-2 text-xs font-semibold text-[#E7E5E4] transition-colors hover:bg-white/10"
            >
              View Live Site
            </Link>
            {isSuperAdmin && firestoreEmpty && !seedDone && (
              <button
                type="button"
                onClick={handleSeed}
                disabled={seeding}
                className="inline-flex cursor-pointer items-center gap-2 rounded-lg bg-[#DC1F26] px-4 py-2 text-xs font-semibold text-white hover:bg-[#B91C1C]"
              >
                <Database className="h-4 w-4" />
                <span>{seeding ? 'Saving...' : 'Seed Missing Catalog Items'}</span>
              </button>
            )}
            <span className="font-mono text-xs text-[#D6D3D1]">{activeUser.email}</span>
            <button
              type="button"
              onClick={signOutAdmin}
              className="inline-flex cursor-pointer items-center gap-1.5 rounded-lg border border-white/20 bg-white/10 px-3 py-2 text-xs font-semibold text-white transition-colors hover:bg-white/20"
            >
              <LogOut className="h-3.5 w-3.5" />
              <span>Sign Out</span>
            </button>
          </div>
        </div>

        {(adminDataError || cmsSyncError || productsError || showroomsError) && (
          <div className="mt-4 flex flex-wrap items-center justify-between gap-3 rounded-xl border border-amber-300 bg-amber-50 px-4 py-3 text-xs text-amber-900">
            <div className="flex items-center gap-2 font-semibold">
              <AlertTriangle className="h-4 w-4 shrink-0 text-amber-700" />
              <span>{adminDataError || cmsSyncError || productsError || showroomsError}</span>
            </div>
            <button
              type="button"
              onClick={refreshAdminData}
              disabled={refreshingAdminData || refreshingStoreData}
              className="inline-flex cursor-pointer items-center gap-1 rounded-lg border border-amber-400 bg-white px-3 py-1.5 font-semibold text-amber-900 hover:bg-amber-100 disabled:opacity-50"
            >
              <RefreshCw
                className={`h-3.5 w-3.5 ${
                  refreshingAdminData || refreshingStoreData ? 'animate-spin' : ''
                }`}
              />
              <span>Retry Sync</span>
            </button>
          </div>
        )}

        {/* Mobile Tab Selector */}
        <div className="mt-4 flex gap-2 overflow-x-auto pb-2 lg:hidden">
          {allowedNavItems.map((item) => (
            <button
              key={item.id}
              type="button"
              onClick={() => selectTab(item.id)}
              className={`inline-flex shrink-0 cursor-pointer items-center gap-1.5 whitespace-nowrap rounded-lg border px-3 py-2 text-xs font-semibold ${
                activeTab === item.id
                  ? 'border-[#1C1917] bg-[#1C1917] text-white'
                  : 'border-[#E7E5E4] bg-white text-[#44403C]'
              }`}
            >
              {item.icon}
              <span>{item.label}</span>
            </button>
          ))}
        </div>

        <div className="mt-6 grid grid-cols-1 gap-6 lg:grid-cols-12">
          {/* Desktop Sidebar */}
          <aside className="hidden lg:col-span-3 lg:block">
            <nav className="space-y-1 rounded-xl border border-[#E7E5E4] bg-white p-2.5">
              {allowedNavItems.map((item) => (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => selectTab(item.id)}
                  className={`flex w-full cursor-pointer items-center gap-2.5 rounded-lg px-3 py-2.5 text-left text-xs font-semibold transition-colors ${
                    activeTab === item.id
                      ? 'bg-[#1C1917] text-white'
                      : 'text-[#44403C] hover:bg-[#F5F4F0] hover:text-[#1C1917]'
                  }`}
                >
                  {item.icon}
                  <span>{item.label}</span>
                </button>
              ))}
            </nav>
          </aside>

          {/* Main Workspace */}
          <div className="lg:col-span-9">
            <AdminPanelErrorBoundary activeTab={activeTab}>
              <Suspense fallback={<PanelFallback />}>
              {activeTab === 'dashboard' && hasPermission('dashboard_view') && (
                <div className="space-y-6">
                  {isSuperAdmin && (
                    <div className="rounded-xl border border-[#1C1917] bg-[#1C1917] p-5 text-white">
                      <div className="flex flex-wrap items-center justify-between gap-3">
                        <div>
                          <p className="inline-flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-wider text-[#FACC15]">
                            <Shield className="h-3.5 w-3.5" />
                            <span>Super Admin · Full Governance</span>
                          </p>
                          <h2 className="font-display mt-2 text-xl font-bold text-white">
                            Full Storefront, Catalog, Operations &amp; Access Control Active
                          </h2>
                          <p className="mt-1 text-xs text-[#D6D3D1]">
                            Manage products, categories, showrooms, homepage sections, banners, greetings, media, SEO, complaints, live chat, recruitment, and staff permissions from this workspace.
                          </p>
                        </div>
                      </div>
                    </div>
                  )}

                  {hasPermission('products_add') && firestoreEmpty && !seedDone && (
                    <div className="flex flex-col justify-between gap-3 rounded-xl border border-[#FDE047] bg-[#FEFCE8] p-5 sm:flex-row sm:items-center">
                      <div>
                        <h3 className="text-sm font-bold text-[#1C1917]">
                          Add Missing Default Catalog Records to Firestore
                        </h3>
                        <p className="mt-0.5 text-xs text-[#57534E]">
                          Non-destructive import: adds only missing catalog documents without altering existing records.
                        </p>
                      </div>
                      <button
                        type="button"
                        onClick={handleSeed}
                        disabled={seeding}
                        className="shrink-0 cursor-pointer rounded-lg bg-[#DC1F26] px-4 py-2.5 text-xs font-semibold text-white hover:bg-[#B91C1C]"
                      >
                        {seeding ? 'Saving...' : 'Seed Missing Records'}
                      </button>
                    </div>
                  )}

                  {/* Enterprise KPI Cards */}
                  <div className="grid grid-cols-2 gap-4 sm:grid-cols-3 lg:grid-cols-4">
                    <div className="rounded-xl border border-[#E7E5E4] bg-white p-4">
                      <p className="text-xs text-[#78716C]">Total Products</p>
                      <p className="font-mono mt-1 text-2xl font-bold tabular-nums text-[#1C1917]">
                        {allProducts.filter((p) => !p.deleted).length}
                      </p>
                    </div>
                    <div className="rounded-xl border border-[#E7E5E4] bg-white p-4">
                      <p className="text-xs text-[#78716C]">Total Categories</p>
                      <p className="font-mono mt-1 text-2xl font-bold tabular-nums text-[#1C1917]">
                        {allCategories.filter((c) => !c.deleted).length}
                      </p>
                    </div>
                    <div className="rounded-xl border border-[#E7E5E4] bg-white p-4">
                      <p className="text-xs text-[#78716C]">Total Showrooms</p>
                      <p className="font-mono mt-1 text-2xl font-bold tabular-nums text-[#1C1917]">
                        {allShowrooms.filter((s) => !s.deleted).length}
                      </p>
                    </div>

                    {canComplaints && (
                      <>
                        <div className="rounded-xl border border-[#E7E5E4] bg-white p-4">
                          <p className="text-xs text-[#78716C]">Open Complaints</p>
                          <p className="font-mono mt-1 text-2xl font-bold tabular-nums text-[#DC1F26]">
                            {openComplaints}
                          </p>
                        </div>
                        <div className="rounded-xl border border-[#E7E5E4] bg-white p-4">
                          <p className="text-xs text-[#78716C]">Resolved Complaints</p>
                          <p className="font-mono mt-1 text-2xl font-bold tabular-nums text-emerald-700">
                            {resolvedComplaints}
                          </p>
                        </div>
                      </>
                    )}

                    {canChat && (
                      <div className="rounded-xl border border-[#E7E5E4] bg-white p-4">
                        <p className="text-xs text-[#78716C]">Active Live Chats</p>
                        <p className="font-mono mt-1 text-2xl font-bold tabular-nums text-[#DC1F26]">
                          {activeChats}
                        </p>
                      </div>
                    )}

                    {canStaffDirectory && (
                      <>
                        <div className="rounded-xl border border-[#E7E5E4] bg-white p-4">
                          <p className="text-xs text-[#78716C]">Total Admins</p>
                          <p className="font-mono mt-1 text-2xl font-bold tabular-nums text-[#1C1917]">
                            {totalAdminsCount}
                          </p>
                        </div>
                        <div className="rounded-xl border border-[#E7E5E4] bg-white p-4">
                          <p className="text-xs text-[#78716C]">Total Managers</p>
                          <p className="font-mono mt-1 text-2xl font-bold tabular-nums text-[#9A3412]">
                            {totalManagersCount}
                          </p>
                        </div>
                      </>
                    )}

                    {isSuperAdmin && (
                      <div className="rounded-xl border border-[#E7E5E4] bg-white p-4">
                        <p className="text-xs text-[#78716C]">Registered Users</p>
                        <p className="font-mono mt-1 text-2xl font-bold tabular-nums text-[#1C1917]">
                          {registeredUsers.length}
                        </p>
                      </div>
                    )}
                  </div>

                  {/* Quick Actions */}
                  <div className="rounded-xl border border-[#E7E5E4] bg-white p-6">
                    <h3 className="font-display text-xl font-bold text-[#1C1917]">
                      Quick Actions
                    </h3>
                    <div className="mt-4 flex flex-wrap gap-3">
                      {hasPermission('products_view') && (
                        <button
                          type="button"
                          onClick={() => selectTab('products')}
                          className="cursor-pointer rounded-lg border border-[#D6D3D1] px-4 py-2 text-xs font-semibold hover:border-[#DC1F26]"
                        >
                          + Add / Edit Products
                        </button>
                      )}
                      {hasPermission('categories_manage') && (
                        <button
                          type="button"
                          onClick={() => selectTab('categories')}
                          className="cursor-pointer rounded-lg border border-[#D6D3D1] px-4 py-2 text-xs font-semibold hover:border-[#DC1F26]"
                        >
                          Categories &amp; Occasions
                        </button>
                      )}
                      {hasPermission('showrooms_manage') && (
                        <button
                          type="button"
                          onClick={() => selectTab('showrooms')}
                          className="cursor-pointer rounded-lg border border-[#D6D3D1] px-4 py-2 text-xs font-semibold hover:border-[#DC1F26]"
                        >
                          Showroom Directory
                        </button>
                      )}
                      {hasPermission('banners_manage') && (
                        <>
                          <button
                            type="button"
                            onClick={() => selectTab('homepage')}
                            className="cursor-pointer rounded-lg border border-[#D6D3D1] px-4 py-2 text-xs font-semibold hover:border-[#DC1F26]"
                          >
                            Homepage Sections
                          </button>
                          <button
                            type="button"
                            onClick={() => selectTab('banners')}
                            className="cursor-pointer rounded-lg border border-[#D6D3D1] px-4 py-2 text-xs font-semibold hover:border-[#DC1F26]"
                          >
                            Hero Banners
                          </button>
                        </>
                      )}
                      {canComplaints && (
                        <button
                          type="button"
                          onClick={() => selectTab('complaints')}
                          className="cursor-pointer rounded-lg border border-[#D6D3D1] px-4 py-2 text-xs font-semibold hover:border-[#DC1F26]"
                        >
                          Complaints ({openComplaints})
                        </button>
                      )}
                      {canChat && (
                        <button
                          type="button"
                          onClick={() => selectTab('chat')}
                          className="cursor-pointer rounded-lg border border-[#D6D3D1] px-4 py-2 text-xs font-semibold hover:border-[#DC1F26]"
                        >
                          Live Chat &amp; AI ({activeChats})
                        </button>
                      )}
                      {canRecruitment && (
                        <button
                          type="button"
                          onClick={() => selectTab('recruitment')}
                          className="cursor-pointer rounded-lg border border-[#D6D3D1] px-4 py-2 text-xs font-semibold hover:border-[#DC1F26]"
                        >
                          Recruitment &amp; Applications
                        </button>
                      )}
                      {hasPermission('reports_view') && (
                        <button
                          type="button"
                          onClick={() => selectTab('reports')}
                          className="cursor-pointer rounded-lg border border-[#D6D3D1] px-4 py-2 text-xs font-semibold hover:border-[#DC1F26]"
                        >
                          Reports &amp; CSV Export
                        </button>
                      )}
                      {(isSuperAdmin || hasPermission('manager_manage')) && (
                        <button
                          type="button"
                          onClick={() => selectTab('admins')}
                          className="cursor-pointer rounded-lg border border-[#1C1917] bg-[#1C1917] px-4 py-2 text-xs font-semibold text-white hover:bg-[#DC1F26]"
                        >
                          + Add New User
                        </button>
                      )}
                    </div>
                  </div>

                  {/* Live Activity & Complaints + System Status */}
                  <div className="grid grid-cols-1 gap-6 lg:grid-cols-12">
                    <div className="rounded-xl border border-[#E7E5E4] bg-white p-5 lg:col-span-7">
                      <div className="flex items-center justify-between border-b border-[#F5F4F0] pb-3">
                        <h3 className="text-sm font-bold text-[#1C1917]">
                          Recent Activities
                        </h3>
                        {(isSuperAdmin || hasPermission('reports_view')) && (
                          <button
                            type="button"
                            onClick={() => selectTab('logs')}
                            className="cursor-pointer text-[11px] font-semibold text-[#DC1F26] hover:underline"
                          >
                            View All →
                          </button>
                        )}
                      </div>
                      {recentActivities.length === 0 ? (
                        <p className="py-6 text-center text-xs text-[#78716C]">
                          No recent activity logs found yet.
                        </p>
                      ) : (
                        <div className="divide-y divide-[#F5F4F0] text-xs">
                          {recentActivities.slice(0, 6).map((act) => (
                            <div
                              key={act.id}
                              className="flex items-start justify-between gap-3 py-2.5"
                            >
                              <div>
                                  <p className="font-semibold text-[#1C1917]">
                                    <span className="font-mono text-[10px] uppercase tracking-wide text-[#B91C1C]">
                                      {act.action}
                                    </span>{' '}
                                    <span className="ml-1">{act.record_label || act.module}</span>
                                  </p>
                                <p className="mt-0.5 text-[11px] text-[#57534E]">
                                  {act.summary || act.module} ·{' '}
                                  <span className="font-mono">{act.admin_email}</span>
                                </p>
                              </div>
                            </div>
                          ))}
                        </div>
                      )}
                    </div>

                    <div className="space-y-6 lg:col-span-5">
                      <div className="rounded-xl border border-[#E7E5E4] bg-white p-5">
                        <h3 className="border-b border-[#F5F4F0] pb-3 text-sm font-bold text-[#1C1917]">
                          System &amp; Session Status
                        </h3>
                        <ul className="mt-3 space-y-2.5 text-xs">
                          <li className="flex items-center justify-between">
                            <span className="text-[#57534E]">Firebase Project</span>
                            <span className="font-mono font-semibold text-[#1C1917]">
                              {firebasePublicInfo.projectId}
                            </span>
                          </li>
                          <li className="flex items-center justify-between">
                            <span className="text-[#57534E]">Database Connection</span>
                            <span className="inline-flex items-center gap-1 font-semibold text-emerald-700">
                              <CheckCircle2 className="h-3.5 w-3.5" />
                              {firebaseConnectionStatus}
                            </span>
                          </li>
                          <li className="flex items-center justify-between">
                            <span className="text-[#57534E]">Active Permissions</span>
                            <span className="font-mono font-bold tabular-nums text-[#1C1917]">
                              {permissions.length} modules
                            </span>
                          </li>
                          <li className="flex items-center justify-between">
                            <span className="text-[#57534E]">Storefront Mode</span>
                            <span className="font-semibold text-[#9A3412]">
                              Showcase Only
                            </span>
                          </li>
                        </ul>
                      </div>

                      {canComplaints && (
                        <div className="rounded-xl border border-[#E7E5E4] bg-white p-5">
                          <div className="flex items-center justify-between border-b border-[#F5F4F0] pb-3">
                            <h3 className="text-sm font-bold text-[#1C1917]">
                              Recent Complaints
                            </h3>
                            <button
                              type="button"
                              onClick={() => selectTab('complaints')}
                              className="cursor-pointer text-[11px] font-semibold text-[#DC1F26] hover:underline"
                            >
                              Manage →
                            </button>
                          </div>
                          {complaints.length === 0 ? (
                            <p className="py-5 text-center text-xs text-[#78716C]">
                              No complaints submitted yet.
                            </p>
                          ) : (
                            <div className="divide-y divide-[#F5F4F0] text-xs">
                              {complaints.slice(0, 4).map((c) => (
                                <div key={c.id} className="flex items-center justify-between py-2.5">
                                  <div>
                                    <p className="font-semibold text-[#1C1917]">
                                      {c.customerName}
                                    </p>
                                    <p className="font-mono text-[10px] text-[#78716C]">
                                      {c.referenceCode} · {c.showroomName}
                                    </p>
                                  </div>
                                  <span className="text-[11px] font-bold text-[#DC1F26]">
                                    {c.status}
                                  </span>
                                </div>
                              ))}
                            </div>
                          )}
                        </div>
                      )}
                    </div>
                  </div>
                </div>
              )}

              {activeTab === 'products' && hasPermission('products_view') && (
                <AdminProductsPanel />
              )}
              {activeTab === 'categories' && hasPermission('categories_manage') && (
                <AdminCategoriesPanel />
              )}
              {activeTab === 'occasions' && hasPermission('categories_manage') && (
                <AdminOccasionsPanel />
              )}
              {activeTab === 'showrooms' && hasPermission('showrooms_manage') && (
                <AdminShowroomsPanel />
              )}
              {activeTab === 'about-contact' &&
                (isSuperAdmin || hasPermission('settings_view') || hasPermission('showrooms_manage')) && (
                  <AdminAboutContactPanel />
                )}
              {activeTab === 'homepage' && hasPermission('banners_manage') && (
                <AdminHomepageSectionsPanel />
              )}
              {activeTab === 'banners' && hasPermission('banners_manage') && (
                <AdminBannersPanel />
              )}
              {activeTab === 'greetings' && hasPermission('banners_manage') && (
                <AdminGreetingPanel />
              )}
              {activeTab === 'media' && hasPermission('banners_manage') && (
                <AdminMediaLibraryPanel />
              )}

              {activeTab === 'complaints' && hasPermission('complaints_manage') && (
                <AdminComplaintsPanel complaints={complaints} onRefresh={refreshAdminData} />
              )}
              {activeTab === 'chat' && hasPermission('chat_manage') && (
                <AdminLiveChatPanel sessions={chatSessions} onRefresh={refreshAdminData} />
              )}
              {(activeTab === 'recruitment' || activeTab === 'applications') && canRecruitment && (
                <AdminRecruitmentPanel
                  initialSubTab={activeTab === 'applications' ? 'applications' : 'overview'}
                />
              )}
              {activeTab === 'reports' && hasPermission('reports_view') && (
                <AdminReportsPanel
                  complaints={complaints}
                  chatSessions={chatSessions}
                  staffRoles={staffRoles}
                  recentActivities={recentActivities}
                />
              )}

              {activeTab === 'seo' && hasPermission('seo_manage') && <AdminSeoPanel />}
              {activeTab === 'settings' && hasPermission('settings_view') && (
                <AdminSettingsPanel />
              )}
              {activeTab === 'admins' &&
                (isSuperAdmin || hasPermission('manager_manage') || hasPermission('admin_manage')) && (
                  <AdminRoleManagementPanel />
                )}
              {activeTab === 'users' && isSuperAdmin && <AdminUserManagementPanel />}
              {activeTab === 'logs' &&
                (isSuperAdmin || hasPermission('reports_view')) && (
                  <AdminActivityLogsPanel />
                )}
              {activeTab === 'system' &&
                (isSuperAdmin || hasPermission('settings_view')) && (
                  <AdminSystemSettingsPanel />
                )}
              {activeTab === 'security' && isSuperAdmin && (
                <AdminSecurityConfigPanel />
              )}
            </Suspense>
            </AdminPanelErrorBoundary>
          </div>
        </div>
      </div>
    </div>
  );
}
