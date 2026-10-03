import { useNavigate, useLocation } from 'react-router-dom';
import { useSelector } from 'react-redux';
import type { RootState } from '../../store';
import {
  LayoutDashboard, Package, Users, Receipt, UserCog, Brain, Tag,
  ChevronLeft, ChevronRight, BookOpen, MessageSquare, Settings, ShoppingBag, BarChart3, Coins, Wrench, ClipboardCheck, LifeBuoy, Puzzle
} from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { useCan, useModules } from '../../hooks/useSettings';
import { initialsOf } from '../../utils/business';

/** `perm` / `module` hide an item the owner hasn't allowed or has switched off (Settings → Roles / Features). */
export const navItems: { path: string; label: string; icon: any; section: string; perm?: string; module?: string; roles?: string[] }[] = [
  { path: '/', label: 'Dashboard', icon: LayoutDashboard, section: 'main' },
  { path: '/inventory', label: 'Inventory', icon: Package, section: 'operations' },
  { path: '/customers', label: 'Customers', icon: Users, section: 'operations' },
  { path: '/billing', label: 'Billing', icon: Receipt, section: 'operations' },
  { path: '/orders', label: 'Orders & Repairs', icon: Wrench, section: 'operations', module: 'orders' },
  { path: '/schemes', label: 'Gold Schemes', icon: Coins, section: 'operations', module: 'schemes' },
  { path: '/tags', label: 'Tag Generation', icon: Tag, section: 'operations', module: 'tags' },
  { path: '/audit', label: 'Stock Count', icon: ClipboardCheck, section: 'operations', module: 'audit' },
  { path: '/purchases', label: 'Purchases & Old Gold', icon: ShoppingBag, section: 'operations', perm: 'purchases', module: 'purchases' },
  { path: '/accounting', label: 'Accounts & GST', icon: BookOpen, section: 'finance', perm: 'accounts' },
  { path: '/reports', label: 'Reports', icon: BarChart3, section: 'finance', perm: 'reports', module: 'reports' },
  { path: '/messaging', label: 'Messaging', icon: MessageSquare, section: 'marketing', perm: 'messaging', module: 'messaging' },
  { path: '/staff', label: 'Staff', icon: UserCog, section: 'management', perm: 'staff_view' },
  { path: '/settings', label: 'Settings', icon: Settings, section: 'management' },
  { path: '/support', label: 'Support', icon: LifeBuoy, section: 'management', roles: ['admin', 'manager'] },
  { path: '/analytics', label: 'AI Analytics', icon: Brain, section: 'intelligence', perm: 'reports', module: 'analytics' },
  { path: '/addons', label: 'Add-ons', icon: Puzzle, section: 'intelligence' },
];

export default function Sidebar() {
  const [collapsed, setCollapsed] = useState(false);
  const navigate = useNavigate();
  const location = useLocation();
  const store = useSelector((state: RootState) => state.settings.full);
  const can = useCan();
  const moduleOn = useModules();
  const role = useSelector((state: RootState) => state.auth.user?.role);
  const navRef = useRef<HTMLElement>(null);

  // Keep the current page visible in a long menu; on phones, close the menu after choosing a page
  useEffect(() => {
    navRef.current?.querySelector('.nav-item.active')?.scrollIntoView({ block: 'nearest' });
    document.body.removeAttribute('data-nav-open');
  }, [location.pathname]);

  const sections = [
    { key: 'main', title: 'Main' },
    { key: 'operations', title: 'Operations' },
    { key: 'finance', title: 'Finance' },
    { key: 'marketing', title: 'Marketing' },
    { key: 'management', title: 'Management' },
    { key: 'intelligence', title: 'Intelligence' },
  ];

  return (
    <>
    <div className="nav-backdrop" onClick={() => document.body.removeAttribute('data-nav-open')} aria-hidden />
    <aside className={`sidebar ${collapsed ? 'collapsed' : ''}`}>
      <div className="sidebar-logo">
        <div className="logo-icon" style={store?.logo ? { padding: 0, overflow: 'hidden', background: '#fff' } : undefined}>
          {store?.logo ? <img src={store.logo} alt="" style={{ width: '100%', height: '100%', objectFit: 'contain' }} /> : initialsOf(store?.business_name || 'InVenTO', 2)}
        </div>
        <div className="logo-text" title={store?.business_name}>
          <h2>{store?.business_name || 'InVenTO'}</h2>
          <p>{store?.business_name ? `InVenTO · ${store.city || 'Jewellery'}` : 'Jewellery Store'}</p>
        </div>
      </div>

      <nav className="sidebar-nav" ref={navRef}>
        {sections.map(section => {
          const sectionItems = navItems.filter(item => {
            if (item.section !== section.key) return false;
            if (item.perm && !can(item.perm)) return false;
            if (item.module && !moduleOn(item.module)) return false;
            if (item.roles && !item.roles.includes(role || '')) return false;
            return true;
          });
          if (sectionItems.length === 0) return null;
          return (
            <div key={section.key}>
              <div className="nav-section-title">{section.title}</div>
              {sectionItems.map(item => (
                <div
                  key={item.path}
                  className={`nav-item ${location.pathname === item.path ? 'active' : ''}`}
                  onClick={() => navigate(item.path)}
                  title={collapsed ? item.label : undefined}
                >
                  <item.icon className="nav-icon" />
                  <span className="nav-label">{item.label}</span>
                </div>
              ))}
            </div>
          );
        })}
      </nav>

      <div className="sidebar-footer">
        <button className="sidebar-toggle" title={collapsed ? "Expand sidebar" : "Collapse sidebar"} onClick={() => {
          const newCollapsed = !collapsed;
          setCollapsed(newCollapsed);
          if (newCollapsed) {
            document.body.setAttribute('data-sidebar-collapsed', 'true');
          } else {
            document.body.removeAttribute('data-sidebar-collapsed');
          }
        }}>
          {collapsed ? <ChevronRight size={16} /> : <ChevronLeft size={16} />}
        </button>
      </div>
    </aside>
    </>
  );
}
