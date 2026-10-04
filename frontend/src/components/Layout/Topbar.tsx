import { useEffect, useState } from 'react';
import { useSelector, useDispatch } from 'react-redux';
import { useNavigate } from 'react-router-dom';
import type { RootState } from '../../store';
import { logout } from '../../store/slices/authSlice';
import { inventoryAPI } from '../../services/api';
import { useLiveVersion } from '../../hooks/useLive';
import { Bell, LogOut, Menu, Settings } from 'lucide-react';

interface TopbarProps {
  title: string;
}

export default function Topbar({ title }: TopbarProps) {
  const user = useSelector((state: RootState) => state.auth.user);
  const dispatch = useDispatch();
  const navigate = useNavigate();
  const [alerts, setAlerts] = useState(0);
  const online = useSelector((state: RootState) => state.live.online);
  const connected = useSelector((state: RootState) => state.live.connected);
  const inventoryVersion = useLiveVersion('inventory');
  const others = online.filter(u => u.id !== user?.id);

  useEffect(() => {
    inventoryAPI.alerts().then(res => setAlerts(res.data.alerts.length)).catch(() => setAlerts(0));
  }, [inventoryVersion]);

  const handleLogout = () => {
    dispatch(logout());
    navigate('/login');
  };

  const initials = user?.full_name?.split(' ').map(n => n[0]).join('').slice(0, 2).toUpperCase() || 'U';

  return (
    <header className="topbar">
      <div className="topbar-left">
        {/* Phones and small tablets: the menu slides in from the left */}
        <button className="topbar-icon-btn menu-toggle" aria-label="Open menu" onClick={() => document.body.toggleAttribute('data-nav-open')}>
          <Menu size={18} />
        </button>
        <h1>{title}</h1>
      </div>
      <div className="topbar-right">
        <div className="presence" title={connected ? `Live · ${online.map(u => `${u.name} (${u.role})`).join(', ')}` : 'Offline — reconnecting…'}>
          <span className={`live-dot ${connected ? 'on' : ''}`} />
          {others.slice(0, 4).map(u => (
            <span key={u.id} className={`presence-avatar ${u.role}`}>{u.name.split(' ').map(n => n[0]).join('').slice(0, 2).toUpperCase()}</span>
          ))}
          {others.length > 0 && <span className="presence-label">{others.length} other{others.length === 1 ? '' : 's'} online</span>}
        </div>

        <button className="topbar-icon-btn" title={alerts ? `${alerts} item(s) below minimum stock` : 'No stock alerts'} onClick={() => navigate('/inventory?alerts=1')}>
          <Bell size={18} />
          {alerts > 0 && <span className="notification-dot"></span>}
        </button>

        <button className="topbar-icon-btn" title="Settings" onClick={() => navigate('/settings')}>
          <Settings size={18} />
        </button>

        <div className="topbar-user" onClick={() => navigate('/settings')} title="My account">
          <div className="avatar">{initials}</div>
          <div className="user-info">
            <div className="name">{user?.full_name}</div>
            <div className="role">{user?.role}</div>
          </div>
        </div>

        <button className="topbar-icon-btn" onClick={handleLogout} title="Sign out">
          <LogOut size={18} />
        </button>
      </div>
    </header>
  );
}
