import { BrowserRouter, Routes, Route, Navigate, Outlet } from 'react-router-dom';
import { useSelector } from 'react-redux';
import { Toaster } from 'react-hot-toast';
import { Settings } from 'lucide-react';
import { lazy, Suspense } from 'react';
import type { RootState } from './store';

// Layout & Components
const Sidebar = lazy(() => import('./components/Layout/Sidebar'));

// Pages
const Login = lazy(() => import('./pages/Login'));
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



// Auth Check Wrapper
const AuthRoute = () => {
  const { isAuthenticated, loading } = useSelector((state: RootState) => state.auth);

  if (loading) {
    return (
      <div style={{ display: 'flex', height: '100vh', width: '100vw', alignItems: 'center', justifyContent: 'center', background: 'var(--bg-main)' }}>
        <div className="skeleton" style={{ width: 100, height: 100, borderRadius: '50%' }} />
      </div>
    );
  }

  return isAuthenticated ? <Outlet /> : <Navigate to="/login" replace />;
};

// Role Check Wrapper
const RoleRoute = ({ allowedRoles }: { allowedRoles: string[] }) => {
  const { user } = useSelector((state: RootState) => state.auth);
  if (user && !allowedRoles.includes(user.role)) return <Navigate to="/" replace />;
  return <Outlet />;
};

// Suspense Loading Fallback
const LoadingFallback = () => (
  <div className="suspense-loader">
    <div className="suspense-spinner" />
    <span>Loading...</span>
  </div>
);

// Layout Wrapper
const AppLayoutWrapper = () => (
  <div className="app-layout">
    <Suspense fallback={<LoadingFallback />}>
      <Sidebar />
    </Suspense>
    <div className="main-content">
      <Suspense fallback={<LoadingFallback />}>
        <Outlet />
      </Suspense>
    </div>
  </div>
);

export default function App() {
  return (
    <>
      <Toaster position="top-right" toastOptions={{ 
        style: { background: 'var(--bg-secondary)', color: 'var(--text-primary)', border: '1px solid var(--border-default)' },
        success: { iconTheme: { primary: 'var(--success)', secondary: '#fff' } },
        error: { iconTheme: { primary: 'var(--error)', secondary: '#fff' } },
      }} />
      <BrowserRouter>
        <Routes>
          <Route path="/login" element={<Suspense fallback={<LoadingFallback />}><Login /></Suspense>} />
          
          {/* Protected Routes that need Auth */}
          <Route element={<AuthRoute />}>
            
            {/* Standard App Pages with Sidebar Layout */}
            <Route element={<AppLayoutWrapper />}>
              <Route path="/" element={<Dashboard />} />
              <Route path="/inventory" element={<Inventory />} />
              <Route path="/customers" element={<Customers />} />
              <Route path="/billing" element={<Billing />} />
              <Route path="/tags" element={<Tags />} />
              
              {/* Admin / Manager Only with Sidebar Layout */}
              <Route element={<RoleRoute allowedRoles={['admin', 'manager']} />}>
                <Route path="/staff" element={<Staff />} />
                <Route path="/analytics" element={<Analytics />} />
                <Route path="/accounting" element={<Accounting />} />
                <Route path="/messaging" element={<Messaging />} />
                <Route path="/settings" element={<div className="page-container" style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', height: '100%', flexDirection: 'column', gap: 20, color: 'var(--text-muted)' }}><Settings size={64} style={{ opacity: 0.2 }}/><h2>Settings Configuration</h2><p>System settings panel under development.</p></div>} />
              </Route>
            </Route>

            {/* Special Print Routes (NO Sidebar Layout) */}
            <Route path="/invoice/:id" element={<Suspense fallback={<LoadingFallback />}><InvoicePrint /></Suspense>} />
          </Route>
          
          <Route path="*" element={<Navigate to="/" replace />} />
        </Routes>
      </BrowserRouter>
    </>
  );
}
