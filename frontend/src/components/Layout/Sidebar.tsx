import { useNavigate, useLocation } from 'react-router-dom';
import { useSelector } from 'react-redux';
import type { RootState } from '../../store';
import {
  LayoutDashboard, Package, Users, Receipt, UserCog, Brain, Tag,
  ChevronLeft, ChevronRight, AlertTriangle, BookOpen, MessageSquare
} from 'lucide-react';
import { useState } from 'react';

const navItems = [
  { path: '/', label: 'Dashboard', icon: LayoutDashboard, section: 'main' },
  { path: '/inventory', label: 'Inventory', icon: Package, section: 'operations' },
  { path: '/customers', label: 'Customers', icon: Users, section: 'operations' },
  { path: '/billing', label: 'Billing', icon: Receipt, section: 'operations' },
  { path: '/tags', label: 'Tag Generation', icon: Tag, section: 'operations' },
  { path: '/accounting', label: 'Accounting', icon: BookOpen, section: 'finance', roles: ['admin', 'manager'] },
  { path: '/messaging', label: 'Messaging', icon: MessageSquare, section: 'marketing', roles: ['admin', 'manager'] },
  { path: '/staff', label: 'Staff', icon: UserCog, section: 'management', roles: ['admin', 'manager'] },
  { path: '/analytics', label: 'AI Analytics', icon: Brain, section: 'intelligence' },
];

export default function Sidebar() {
  const [collapsed, setCollapsed] = useState(false);
  const navigate = useNavigate();
  const location = useLocation();
  const user = useSelector((state: RootState) => state.auth.user);

  const sections = [
    { key: 'main', title: 'Main' },
    { key: 'operations', title: 'Operations' },
    { key: 'finance', title: 'Finance' },
    { key: 'marketing', title: 'Marketing' },
    { key: 'management', title: 'Management' },
    { key: 'intelligence', title: 'Intelligence' },
  ];

  return (
    <aside className={`sidebar ${collapsed ? 'collapsed' : ''}`}>
      <div className="sidebar-logo">
        <div className="logo-icon">IV</div>
        <div className="logo-text">
          <h2>InVenTO</h2>
          <p>Shree Gopaldas Vallabhdas</p>
        </div>
      </div>

      <nav className="sidebar-nav">
        {sections.map(section => {
          const sectionItems = navItems.filter(item => {
            if (item.section !== section.key) return false;
            if (item.roles && user && !item.roles.includes(user.role)) return false;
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
                  {item.path === '/inventory' && (
                    <span className="nav-badge" style={{ display: 'none' }}>
                      <AlertTriangle size={10} />
                    </span>
                  )}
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
  );
}
