import { NavLink, Outlet, useNavigate } from 'react-router-dom';
import { useAuth } from '../context/AuthContext';
import { useLanguage } from '../context/LanguageContext';
import { Bell, Languages, LogOut, MapPin, Menu, X } from 'lucide-react';
import { useEffect, useState } from 'react';
import { api } from '../lib/api';

export default function Layout() {
  const { user, logout } = useAuth();
  const { language, toggle, t } = useLanguage();
  const navigate = useNavigate();
  const [open, setOpen] = useState(false);
  const [unread, setUnread] = useState(0);
  const [noticeOpen, setNoticeOpen] = useState(false);

  useEffect(() => {
    if (!user) return;
    api.get('/notifications/unread-count').then(({ data }) => setUnread(data.data?.count ?? 0)).catch(() => setUnread(0));
  }, [user]);

  const links = user?.role === 'CITIZEN'
    ? [['/', t.home], ['/submit', t.submit], ['/complaints', t.myComplaints], ['/map', t.map]]
    : user?.role === 'WORKER'
      ? [['/worker/tasks', t.tasks]]
      : [['/authority', t.dashboard], ['/authority/map', t.map], ['/authority/analytics', 'Analytics']];

  const signOut = async () => { await logout(); navigate('/login'); };

  return <div className="app-shell">
    <header className="topbar">
      <button className="icon-button menu-button" onClick={() => setOpen(!open)} aria-label="Menu">{open ? <X /> : <Menu />}</button>
      <button className="brand" onClick={() => navigate('/')}>
        <span className="brand-mark"><MapPin size={20} /></span>
        <span>CivicFix <b>AI</b></span>
      </button>
      <nav className={open ? 'nav open' : 'nav'}>
        {links.map(([to, label]) => <NavLink key={to} to={to} onClick={() => setOpen(false)}>{label}</NavLink>)}
      </nav>
      <div className="top-actions">
        <button className="icon-button" onClick={toggle} title="Language"><Languages size={19} /><small>{language.toUpperCase()}</small></button>
        {user && <div className="notification-wrap">
          <button className="icon-button" onClick={() => setNoticeOpen(!noticeOpen)} aria-label="Notifications"><Bell size={19} />{unread > 0 && <span className="count">{unread}</span>}</button>
          {noticeOpen && <div className="notification-menu"><b>Notifications</b><p>{unread ? `${unread} unread update${unread > 1 ? 's' : ''}` : 'You are all caught up'}</p></div>}
        </div>}
        {user ? <button className="profile-button" onClick={signOut}><span>{user.fullName?.[0] || 'U'}</span><LogOut size={16} /></button>
          : <button className="btn btn-small" onClick={() => navigate('/login')}>Sign in</button>}
      </div>
    </header>
    <main><Outlet /></main>
  </div>;
}
