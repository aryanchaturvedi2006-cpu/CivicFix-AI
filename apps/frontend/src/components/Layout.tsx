import { NavLink, Outlet, useNavigate } from 'react-router-dom';
import { useAuth } from '../context/AuthContext';
import { useLanguage } from '../context/LanguageContext';
import { Bell, CheckCheck, Languages, LogOut, Menu, X } from 'lucide-react';
import { CivicFixLogo } from './UI';
import { useEffect, useState, useRef } from 'react';
import { api } from '../lib/api';
import toast from 'react-hot-toast';

interface NotificationItem {
  id: string;
  title: string;
  message: string;
  type: string;
  read: boolean;
  createdAt: string;
  complaintId?: string;
}

export default function Layout() {
  const { user, logout } = useAuth();
  const { language, toggle, t } = useLanguage();
  const navigate = useNavigate();
  const [open, setOpen] = useState(false);
  const [unread, setUnread] = useState(0);
  const [noticeOpen, setNoticeOpen] = useState(false);
  const [notifications, setNotifications] = useState<NotificationItem[]>([]);
  const [loadingNotices, setLoadingNotices] = useState(false);
  const noticeMenuRef = useRef<HTMLDivElement | null>(null);

  const fetchUnread = () => {
    if (!user) return;
    api.get('/notifications/unread-count')
      .then(({ data }) => setUnread(data.data?.unreadCount ?? data.data?.count ?? 0))
      .catch(() => setUnread(0));
  };

  const fetchNotifications = () => {
    if (!user) return;
    setLoadingNotices(true);
    api.get('/notifications', { params: { limit: 10 } })
      .then(({ data }) => setNotifications(data.data || []))
      .catch(() => setNotifications([]))
      .finally(() => setLoadingNotices(false));
  };

  useEffect(() => {
    fetchUnread();
  }, [user]);

  useEffect(() => {
    if (noticeOpen) {
      fetchNotifications();
    }
  }, [noticeOpen]);

  // Click outside to close notification menu
  useEffect(() => {
    function handleClickOutside(event: MouseEvent) {
      if (noticeMenuRef.current && !noticeMenuRef.current.contains(event.target as Node)) {
        setNoticeOpen(false);
      }
    }
    if (noticeOpen) {
      document.addEventListener('mousedown', handleClickOutside);
    }
    return () => {
      document.removeEventListener('mousedown', handleClickOutside);
    };
  }, [noticeOpen]);

  const markAllAsRead = async () => {
    try {
      await api.patch('/notifications/read-all');
      setUnread(0);
      setNotifications((prev) => prev.map((n) => ({ ...n, read: true })));
      toast.success(t.markAllRead);
    } catch {
      toast.error('Could not update notifications');
    }
  };

  const markSingleAsRead = async (id: string, e: React.MouseEvent) => {
    e.stopPropagation();
    try {
      await api.patch(`/notifications/${id}/read`);
      setNotifications((prev) =>
        prev.map((n) => (n.id === id ? { ...n, read: true } : n))
      );
      setUnread((count) => Math.max(0, count - 1));
    } catch {
      // silently fail
    }
  };

  const links = user?.role === 'CITIZEN'
    ? [['/', t.home], ['/submit', t.submit], ['/complaints', t.myComplaints], ['/map', t.map]]
    : [['/authority', t.dashboard], ['/authority/map', t.map], ['/authority/analytics', t.analytics]];

  const signOut = async () => {
    await logout();
    navigate('/login');
  };

  return (
    <div className="app-shell">
      <header className="topbar">
        <button
          className="icon-button menu-button"
          onClick={() => setOpen(!open)}
          aria-label="Menu"
        >
          {open ? <X /> : <Menu />}
        </button>
        <button className="brand" onClick={() => navigate('/')}>
          <CivicFixLogo size={32} />
        </button>

        <nav className={open ? 'nav open' : 'nav'}>
          {links.map(([to, label]) => (
            <NavLink key={to} to={to} onClick={() => setOpen(false)}>
              {label}
            </NavLink>
          ))}
        </nav>

        <div className="top-actions">
          <button
            type="button"
            className="icon-button"
            onClick={toggle}
            title={language === 'en' ? 'Switch to Hindi (हिन्दी)' : 'Switch to English'}
            aria-label="Language switch"
          >
            <Languages size={19} />
            <small style={{ fontWeight: 800 }}>{language.toUpperCase()}</small>
          </button>

          {user && (
            <div className="notification-wrap" ref={noticeMenuRef}>
              <button
                type="button"
                className="icon-button"
                onClick={() => setNoticeOpen(!noticeOpen)}
                aria-label="Notifications"
              >
                <Bell size={19} />
                {unread > 0 && <span className="count">{unread}</span>}
              </button>

              {noticeOpen && (
                <div className="notification-menu">
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '10px' }}>
                    <b style={{ fontSize: '14px' }}>{t.notifications}</b>
                    {unread > 0 && (
                      <button
                        type="button"
                        onClick={markAllAsRead}
                        style={{ background: 'none', border: 'none', color: '#0f766e', fontSize: '11px', fontWeight: 700, padding: 0 }}
                      >
                        {t.markAllRead}
                      </button>
                    )}
                  </div>

                  {loadingNotices ? (
                    <p style={{ fontSize: '12px', color: '#64748b', textAlign: 'center', margin: '14px 0' }}>
                      {t.loading}
                    </p>
                  ) : notifications.length === 0 ? (
                    <p style={{ fontSize: '13px', color: '#64748b', margin: '8px 0' }}>
                      {t.allCaughtUp}
                    </p>
                  ) : (
                    <div className="notification-list" style={{ maxHeight: '280px', overflowY: 'auto' }}>
                      {notifications.map((n) => (
                        <div
                          key={n.id}
                          onClick={() => {
                            if (n.complaintId) {
                              navigate(`/complaints/${n.complaintId}`);
                              setNoticeOpen(false);
                            }
                          }}
                          style={{
                            padding: '8px 6px',
                            borderBottom: '1px solid #f1f5f9',
                            cursor: n.complaintId ? 'pointer' : 'default',
                            background: n.read ? 'transparent' : '#f8fafc',
                            borderRadius: '4px',
                            marginBottom: '4px',
                          }}
                        >
                          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start' }}>
                            <strong style={{ fontSize: '12px', color: '#1e293b' }}>{n.title}</strong>
                            {!n.read && (
                              <button
                                type="button"
                                onClick={(e) => markSingleAsRead(n.id, e)}
                                title="Mark read"
                                style={{ background: 'none', border: 'none', color: '#0f766e', padding: '2px', cursor: 'pointer' }}
                              >
                                <CheckCheck size={14} />
                              </button>
                            )}
                          </div>
                          <p style={{ margin: '3px 0 0', fontSize: '11px', color: '#475569', lineHeight: '1.4' }}>
                            {n.message}
                          </p>
                          <small style={{ fontSize: '9px', color: '#94a3b8' }}>
                            {new Date(n.createdAt).toLocaleDateString()}
                          </small>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              )}
            </div>
          )}

          {user ? (
            <button
              type="button"
              className="profile-button"
              onClick={signOut}
              title={`${user.fullName} (${user.role}) - ${t.signOut}`}
            >
              <span>{user.fullName?.[0] || 'U'}</span>
              <LogOut size={16} />
            </button>
          ) : (
            <button type="button" className="btn btn-small" onClick={() => navigate('/login')}>
              {t.signIn}
            </button>
          )}
        </div>
      </header>
      <main><Outlet /></main>
      <footer
        style={{
          borderTop: '1px solid rgba(148, 163, 184, 0.25)',
          padding: '1rem 1.5rem',
          marginTop: '2rem',
          display: 'flex',
          justifyContent: 'center',
          gap: '1.25rem',
          fontSize: '0.85rem',
        }}
      >
        <NavLink to="/privacy-policy">Privacy Policy</NavLink>
        <NavLink to="/terms">Terms &amp; Conditions</NavLink>
      </footer>
    </div>
  );
}
