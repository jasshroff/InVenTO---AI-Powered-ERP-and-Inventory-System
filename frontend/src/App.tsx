import { BrowserRouter, Routes, Route, Navigate, Outlet } from 'react-router-dom';
import { useSelector } from 'react-redux';
import { Toaster } from 'react-hot-toast';
import { Settings } from 'lucide-react';
import { lazy } from 'react';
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



// Protected Route Wrapper
const ProtectedRoute = ({ allowedRoles }: { allowedRoles?: string[] }) => {
  const { isAuthenticated, user, loading } = useSelector((state: RootState) => state.auth);

  if (loading) {
    return (
      <div style={{ display: 'flex', height: '100vh', width: '100vw', alignItems: 'center', justifyContent: 'center', background: 'var(--bg-main)' }}>
        <div className="skeleton" style={{ width: 100, height: 100, borderRadius: '50%' }} />
      </div>
    );
  }

  if (!isAuthenticated) return <Navigate to="/login" replace />;

  if (allowedRoles && user && !allowedRoles.includes(user.role)) {
    return <Navigate to="/" replace />;
  }

  return (
    <div className="app-layout">
      <Sidebar />
      <div className="main-content">
        <Outlet />
      </div>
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
        <Routes>
          <Route path="/login" element={<Login />} />
          
          {/* Main App Routes */}
          <Route element={<ProtectedRoute />}>
            <Route path="/" element={<Dashboard />} />
            <Route path="/inventory" element={<Inventory />} />
            <Route path="/customers" element={<Customers />} />
            <Route path="/billing" element={<Billing />} />
            <Route path="/tags" element={<Tags />} />
            
            {/* Admin / Manager Only */}
            <Route element={<ProtectedRoute allowedRoles={['admin', 'manager']} />}>
              <Route path="/staff" element={<Staff />} />
              <Route path="/analytics" element={<Analytics />} />
              <Route path="/accounting" element={<Accounting />} />
              <Route path="/messaging" element={<Messaging />} />
              <Route path="/settings" element={<div className="page-container" style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', height: '100%', flexDirection: 'column', gap: 20, color: 'var(--text-muted)' }}><Settings size={64} style={{ opacity: 0.2 }}/><h2>Settings Configuration</h2><p>System settings panel under development.</p></div>} />
            </Route>
          </Route>

          {/* Special Print Routes (No Sidebar) */}
          <Route element={<ProtectedRoute />}>
            <Route path="/invoice/:id" element={<InvoicePrint />} />
          </Route>
          
          <Route path="*" element={<Navigate to="/" replace />} />
        </Routes>
      </BrowserRouter>
    </>
  );
}
