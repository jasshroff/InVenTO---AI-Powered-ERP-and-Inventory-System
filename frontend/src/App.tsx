import { BrowserRouter, Routes, Route, Navigate, Outlet, useLocation, useNavigate } from 'react-router-dom';
import { useSelector } from 'react-redux';
import { Toaster } from 'react-hot-toast';
import { lazy, Suspense, useEffect, useState } from 'react';
import { installErrorCapture, reportDevice } from './utils/deviceReport';
import type { ReactNode } from 'react';
import { Hourglass, LogOut, ServerCrash, RefreshCw, ShieldOff, LifeBuoy } from 'lucide-react';
import type { RootState } from './store';
import { useAppDispatch } from './store';
import { logout, updateUser } from './store/slices/authSlice';
import { useCan, useModules, useSettingsLoader } from './hooks/useSettings';
import { authAPI, settingsAPI } from './services/api';
import { useLiveConnection } from './hooks/useLive';
import { applyTheme } from './utils/theme';

const Sidebar = lazy(() => import('./components/Layout/Sidebar'));

const Login = lazy(() => import('./pages/Login'));
const SetupWizard = lazy(() => import('./pages/SetupWizard'));
const Dashboard = lazy(() => import('./pages/Dashboard'));
const Inventory = lazy(() => import('./pages/Inventory'));
const Customers = lazy(() => import('./pages/Customers'));
const Billing = lazy(() => import('./pages/Billing'));
const Staff = lazy(() => import('./pages/Staff'));
const Analytics = lazy(() => import('./pages/Analytics'));
const Tags = lazy(() => import('./pages/Tags'));
const InvoicePrint = lazy(() => import('./pages/InvoicePrint'));
const Accounting = lazy(() => import('./pages/Accounting'));
const Messaging = lazy(() => import('./pages/Messaging'));
const Settings = lazy(() => import('./pages/Settings'));
const Purchases = lazy(() => import('./pages/Purchases'));
const Reports = lazy(() => import('./pages/Reports'));
const Schemes = lazy(() => import('./pages/Schemes'));
const Orders = lazy(() => import('./pages/Orders'));
const OrderPrint = lazy(() => import('./pages/OrderPrint'));
const StockAudit = lazy(() => import('./pages/StockAudit'));
const Support = lazy(() => import('./pages/Support'));
const AddOns = lazy(() => import('./pages/AddOns'));
const VoiceAssistant = lazy(() => import('./components/VoiceAssistant'));

const PageLoader = () => (
  <div style={{ display: 'flex', height: '80vh', width: '100%', alignItems: 'center', justifyContent: 'center' }}>
    <div className="suspense-spinner" />
  </div>
);

const FullScreen = ({ children }: { children: ReactNode }) => (
  <div style={{ display: 'flex', minHeight: '100vh', alignItems: 'center', justifyContent: 'center', background: 'var(--bg-main)', padding: 24 }}>
    {children}
  </div>
);

/** Loads branding + setup state before anything else renders. */
const BootGate = ({ children }: { children: ReactNode }) => {
  const { status, public: pub } = useSelector((s: RootState) => s.settings);
  const token = useSelector((s: RootState) => s.auth.token);
  const dispatch = useAppDispatch();
  const { loadPublic } = useSettingsLoader();
  // A stored session is re-validated once per page load (expired token, deactivated user, changed role)
  const [sessionChecked, setSessionChecked] = useState(!token);

  useEffect(() => { loadPublic(); }, [loadPublic]);
  // Any API call refused because the store is suspended → reload the suspension state
  useEffect(() => {
    const onSuspended = () => { loadPublic(); };
    window.addEventListener('invento:suspended', onSuspended);
    return () => window.removeEventListener('invento:suspended', onSuspended);
  }, [loadPublic]);

  // Counter/phone/tablet device facts and uncaught browser errors → this store's diagnostics (signed in only)
  useEffect(() => {
    if (!sessionChecked || !token) return;
    installErrorCapture();
    reportDevice();
  }, [sessionChecked, token]);

  useEffect(() => {
    if (sessionChecked || !token) return;
    authAPI.getMe()
      .then(res => dispatch(updateUser(res.data.user)))
      .catch(err => { if (err.response?.status === 401) dispatch(logout()); })
      .finally(() => setSessionChecked(true));
  }, [token, sessionChecked, dispatch]);

  useEffect(() => {
    document.title = pub?.business_name ? `${pub.business_name} · InVenTO` : 'InVenTO';
  }, [pub?.business_name]);

  // Owner's colour theme and density (Settings → Appearance)
  useEffect(() => {
    applyTheme({ palette: pub?.appearance?.palette, compact: pub?.appearance?.compact });
  }, [pub?.appearance?.palette, pub?.appearance?.compact]);

  if (status === 'error') {
    return (
      <FullScreen>
        <div className="empty-state">
          <ServerCrash className="empty-icon" />
          <h3>Can't reach the InVenTO server</h3>
          <p style={{ marginBottom: 16 }}>Make sure the backend is running, then try again.</p>
          <button className="btn btn-primary" onClick={loadPublic}><RefreshCw size={16} /> Retry</button>
        </div>
      </FullScreen>
    );
  }
  if (status !== 'ready' || !sessionChecked) return <FullScreen><div className="suspense-spinner" /></FullScreen>;
  return <>{children}</>;
};

/**
 * InvyoX suspended this store (or its licence lease ran out): every screen explains why, except
 * sign-in and Support, so the owner can still reach InvyoX to restore access.
 */
const SuspensionGate = ({ children }: { children: ReactNode }) => {
  const suspension = useSelector((s: RootState) => s.settings.suspension);
  const softwareId = useSelector((s: RootState) => s.settings.softwareId);
  const setupDone = useSelector((s: RootState) => s.settings.public?.setup_completed);
  const { isAuthenticated, user } = useSelector((s: RootState) => s.auth);
  const location = useLocation();
  const navigate = useNavigate();
  const dispatch = useAppDispatch();
  const { loadPublic } = useSettingsLoader();
  // Before setup, the wizard itself activates the store (Software ID is its first step)
  if (!suspension || !setupDone || ['/login', '/support', '/setup'].includes(location.pathname)) return <>{children}</>;
  const canContact = isAuthenticated && (user?.role === 'admin' || user?.role === 'manager');
  return (
    <FullScreen>
      <div className="empty-state" style={{ maxWidth: 520 }}>
        <ShieldOff className="empty-icon" />
        <h3>InVenTO is locked for this store</h3>
        <p style={{ marginBottom: softwareId ? 8 : 16 }}>{suspension.message}</p>
        {softwareId && <p style={{ marginBottom: 16 }}>Software ID <strong className="software-id">{softwareId}</strong> — quote it when you contact InvyoX.</p>}
        <div style={{ display: 'flex', gap: 8, justifyContent: 'center', flexWrap: 'wrap' }}>
          {canContact
            ? <button className="btn btn-primary" onClick={() => navigate(suspension.reason === 'not_activated' ? '/support?tab=licence' : '/support')}><LifeBuoy size={16} /> {suspension.reason === 'not_activated' ? 'Enter Software ID' : 'Contact InvyoX support'}</button>
            : !isAuthenticated && <button className="btn btn-primary" onClick={() => navigate('/login')}>Owner sign-in</button>}
          <button className="btn btn-secondary" onClick={() => { settingsAPI.recheck().catch(() => undefined).finally(loadPublic); }}><RefreshCw size={16} /> Check again</button>
          {isAuthenticated && <button className="btn btn-ghost" onClick={() => dispatch(logout())}><LogOut size={16} /> Sign out</button>}
        </div>
      </div>
    </FullScreen>
  );
};

const SetupPending = () => {
  const dispatch = useAppDispatch();
  return (
    <FullScreen>
      <div className="empty-state" style={{ maxWidth: 420 }}>
        <Hourglass className="empty-icon" />
        <h3>Store setup isn't finished yet</h3>
        <p style={{ marginBottom: 16 }}>An admin needs to complete the store setup before InVenTO can be used. Please ask your store owner to sign in.</p>
        <button className="btn btn-secondary" onClick={() => dispatch(logout())}><LogOut size={16} /> Sign out</button>
      </div>
    </FullScreen>
  );
};

const SetupRoute = () => {
  const { public: pub, hasUsers } = useSelector((s: RootState) => s.settings);
  const { isAuthenticated, user } = useSelector((s: RootState) => s.auth);
  if (pub?.setup_completed) return <Navigate to="/" replace />;
  if (hasUsers && !isAuthenticated) return <Navigate to="/login" replace />;
  if (isAuthenticated && user?.role !== 'admin') return <SetupPending />;
  return <SetupWizard />;
};

const LoginRoute = () => {
  const { public: pub, hasUsers } = useSelector((s: RootState) => s.settings);
  const { isAuthenticated } = useSelector((s: RootState) => s.auth);
  if (!pub?.setup_completed && !hasUsers) return <Navigate to="/setup" replace />;
  if (isAuthenticated) return <Navigate to={pub?.setup_completed ? '/' : '/setup'} replace />;
  return <Login />;
};

/** Signed in + store set up + full settings loaded. */
const AuthRoute = () => {
  const { isAuthenticated } = useSelector((s: RootState) => s.auth);
  const { public: pub, full } = useSelector((s: RootState) => s.settings);
  const { loadFull } = useSettingsLoader();
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    if (isAuthenticated && pub?.setup_completed && !full) {
      loadFull().catch(() => setFailed(true));
    }
  }, [isAuthenticated, pub?.setup_completed, full, loadFull]);

  if (!isAuthenticated) return <Navigate to="/login" replace />;
  if (!pub?.setup_completed) return <Navigate to="/setup" replace />;
  if (failed) {
    return (
      <FullScreen>
        <div className="empty-state">
          <ServerCrash className="empty-icon" />
          <h3>Could not load your store settings</h3>
          <button className="btn btn-primary" onClick={() => { setFailed(false); loadFull().catch(() => setFailed(true)); }}><RefreshCw size={16} /> Retry</button>
        </div>
      </FullScreen>
    );
  }
  if (!full) return <FullScreen><div className="suspense-spinner" /></FullScreen>;
  return <Outlet />;
};

/** A page the owner can restrict (Settings → Roles) or switch off (Settings → Features). */
const Guard = ({ perm, module, roles, children }: { perm?: string; module?: string; roles?: string[]; children: ReactNode }) => {
  const can = useCan();
  const moduleOn = useModules();
  const role = useSelector((s: RootState) => s.auth.user?.role);
  if ((perm && !can(perm)) || (module && !moduleOn(module)) || (roles && !roles.includes(role || ''))) return <Navigate to="/" replace />;
  return <>{children}</>;
};

const AppLayoutWrapper = () => {
  useLiveConnection();
  const moduleOn = useModules();
  return (
  <div className="app-layout">
    <Suspense fallback={<div className="sidebar-skeleton" />}>
      <Sidebar />
    </Suspense>
    <div className="main-content">
      <Suspense fallback={<PageLoader />}>
        <Outlet />
      </Suspense>
    </div>
    {moduleOn('assistant') && (
      <Suspense fallback={null}>
        <VoiceAssistant />
      </Suspense>
    )}
  </div>
  );
};

export default function App() {
  return (
    <>
      <Toaster position="top-right" toastOptions={{
        style: { background: 'var(--bg-secondary)', color: 'var(--text-primary)', border: '1px solid var(--border-default)' },
        success: { iconTheme: { primary: 'var(--success)', secondary: '#fff' } },
        error: { iconTheme: { primary: 'var(--error)', secondary: '#fff' } },
      }} />
      <BrowserRouter>
        <BootGate>
          <Suspense fallback={<FullScreen><div className="suspense-spinner" /></FullScreen>}>
            <SuspensionGate>
            <Routes>
              <Route path="/login" element={<LoginRoute />} />
              <Route path="/setup" element={<SetupRoute />} />

              <Route element={<AuthRoute />}>
                <Route element={<AppLayoutWrapper />}>
                  <Route path="/" element={<Dashboard />} />
                  <Route path="/inventory" element={<Inventory />} />
                  <Route path="/customers" element={<Customers />} />
                  <Route path="/billing" element={<Billing />} />
                  <Route path="/tags" element={<Guard module="tags"><Tags /></Guard>} />
                  <Route path="/analytics" element={<Guard perm="reports" module="analytics"><Analytics /></Guard>} />
                  <Route path="/settings" element={<Settings />} />
                  <Route path="/schemes" element={<Guard module="schemes"><Schemes /></Guard>} />
                  <Route path="/orders" element={<Guard module="orders"><Orders /></Guard>} />
                  <Route path="/audit" element={<Guard module="audit"><StockAudit /></Guard>} />
                  <Route path="/staff" element={<Guard perm="staff_view"><Staff /></Guard>} />
                  <Route path="/accounting" element={<Guard perm="accounts"><Accounting /></Guard>} />
                  <Route path="/messaging" element={<Guard perm="messaging" module="messaging"><Messaging /></Guard>} />
                  <Route path="/purchases" element={<Guard perm="purchases" module="purchases"><Purchases /></Guard>} />
                  <Route path="/reports" element={<Guard perm="reports" module="reports"><Reports /></Guard>} />
                  <Route path="/support" element={<Guard roles={['admin', 'manager']}><Support /></Guard>} />
                  <Route path="/addons" element={<AddOns />} />
                </Route>

                <Route path="/invoice/:id" element={<InvoicePrint />} />
                <Route path="/order/:id" element={<OrderPrint />} />
              </Route>

              <Route path="*" element={<Navigate to="/" replace />} />
            </Routes>
            </SuspensionGate>
          </Suspense>
        </BootGate>
      </BrowserRouter>
    </>
  );
}
