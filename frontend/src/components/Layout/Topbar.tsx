import { useSelector, useDispatch } from 'react-redux';
import { useNavigate } from 'react-router-dom';
import type { RootState } from '../../store';
import { logout } from '../../store/slices/authSlice';
import { Bell, Search, LogOut, Settings } from 'lucide-react';

interface TopbarProps {
  title: string;
}

export default function Topbar({ title }: TopbarProps) {
  const user = useSelector((state: RootState) => state.auth.user);
  const dispatch = useDispatch();
  const navigate = useNavigate();

  const handleLogout = () => {
    dispatch(logout());
    navigate('/login');
  };

  const initials = user?.full_name?.split(' ').map(n => n[0]).join('').slice(0, 2).toUpperCase() || 'U';

  return (
    <header className="topbar">
      <div className="topbar-left">
        <h1>{title}</h1>
      </div>
      <div className="topbar-right">
        <div className="topbar-search">
          <Search className="search-icon" />
          <input type="text" placeholder="Search anything..." />
        </div>

        <button className="topbar-icon-btn" title="Notifications">
          <Bell size={18} />
          <span className="notification-dot"></span>
        </button>

        <button className="topbar-icon-btn" title="Settings">
          <Settings size={18} />
        </button>

        <div className="topbar-user">
          <div className="avatar">{initials}</div>
          <div className="user-info">
            <div className="name">{user?.full_name}</div>
            <div className="role">{user?.role}</div>
          </div>
        </div>

        <button className="topbar-icon-btn" onClick={handleLogout} title="Logout">
          <LogOut size={18} />
        </button>
      </div>
    </header>
  );
}
