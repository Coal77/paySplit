import { useState, useEffect, useCallback, useRef } from 'react';
import { NavLink, Outlet, useNavigate } from 'react-router-dom';
import {
    LayoutDashboard,
    Wallet,
    Users,
    Split,
    ReceiptText,
    ShieldCheck,
    Settings,
    Bell,
    LogOut,
    Menu,
    Shield,
    CheckCheck,
} from 'lucide-react';
import { useAuth } from '../context/AuthContext.jsx';
import { apiFetch } from '../api/client.js';
import { formatDateTime } from '../utils/format.js';
import { StatusBadge } from './UI.jsx';

const NAV_ITEMS = [
    { to: '/dashboard', label: 'Dashboard', icon: LayoutDashboard },
    { to: '/wallets', label: 'Wallets', icon: Wallet },
    { to: '/beneficiaries', label: 'Beneficiaries', icon: Users },
    { to: '/splits', label: 'Splits & Rules', icon: Split },
    { to: '/transactions', label: 'Transactions', icon: ReceiptText },
    { to: '/kyc', label: 'Verification (KYC)', icon: ShieldCheck },
    { to: '/settings', label: 'Settings', icon: Settings },
];

export function CustomerLayout() {
    const { user, logout } = useAuth();
    const navigate = useNavigate();
    const [drawerOpen, setDrawerOpen] = useState(false);
    const [notifOpen, setNotifOpen] = useState(false);
    const notifRef = useRef(null);
    const [notifications, setNotifications] = useState([]);
    const [unreadCount, setUnreadCount] = useState(0);

    const loadNotifications = useCallback(async () => {
        try {
            const res = await apiFetch('/notifications?limit=15');
            setNotifications(res.data.notifications || []);
            setUnreadCount(res.data.unreadCount || 0);
        } catch {
            // non-blocking
        }
    }, []);

    useEffect(() => {
        loadNotifications();
    }, [loadNotifications]);

    useEffect(() => {
        if (!notifOpen) return undefined;

        function handlePointerDown(event) {
            if (notifRef.current && !notifRef.current.contains(event.target)) {
                setNotifOpen(false);
            }
        }

        function handleKeyDown(event) {
            if (event.key === 'Escape') {
                setNotifOpen(false);
            }
        }

        document.addEventListener('mousedown', handlePointerDown);
        document.addEventListener('touchstart', handlePointerDown);
        document.addEventListener('keydown', handleKeyDown);
        return () => {
            document.removeEventListener('mousedown', handlePointerDown);
            document.removeEventListener('touchstart', handlePointerDown);
            document.removeEventListener('keydown', handleKeyDown);
        };
    }, [notifOpen]);

    async function handleMarkRead(id) {
        try {
            await apiFetch(`/notifications/${id}/read`, { method: 'PATCH' });
            loadNotifications();
        } catch {
            // ignore
        }
    }

    async function handleMarkAllRead() {
        try {
            await apiFetch('/notifications/read-all', { method: 'PATCH' });
            loadNotifications();
        } catch {
            // ignore
        }
    }

    function handleLogout() {
        logout();
        navigate('/login', { replace: true });
    }

    return (
        <div className="app-shell">
            <div
                className={`sidebar-overlay ${drawerOpen ? 'open' : ''}`}
                onClick={() => setDrawerOpen(false)}
            />

            <aside className={`sidebar ${drawerOpen ? 'open' : ''}`}>
                <div className="sidebar-brand">
                    <span className="brand-mark">PS</span>
                    <div>
                        <div className="brand-name">PaySplit</div>
                        <span className="brand-pill">Sandbox</span>
                    </div>
                </div>

                <nav className="sidebar-nav" aria-label="Main navigation">
                    {NAV_ITEMS.map(({ to, label, icon: Icon }) => (
                        <NavLink
                            key={to}
                            to={to}
                            className={({ isActive }) => `nav-link ${isActive ? 'active' : ''}`}
                            onClick={() => setDrawerOpen(false)}
                        >
                            <Icon size={18} />
                            <span>{label}</span>
                        </NavLink>
                    ))}
                </nav>

                <div className="sidebar-footer">
                    {user?.role === 'admin' && (
                        <button
                            type="button"
                            className="nav-link"
                            onClick={() => {
                                setDrawerOpen(false);
                                navigate('/admin');
                            }}
                        >
                            <Shield size={18} color="#33a7f5" />
                            <span>Admin Console</span>
                        </button>
                    )}
                    <button type="button" className="nav-link" onClick={handleLogout}>
                        <LogOut size={18} />
                        <span>Sign out</span>
                    </button>
                </div>
            </aside>

            <div className="app-main">
                <header className="topbar">
                    <div className="row topbar-user">
                        <button
                            type="button"
                            className="btn btn-secondary btn-sm mobile-menu-btn"
                            onClick={() => setDrawerOpen(true)}
                            aria-label="Open menu"
                            style={{ flexShrink: 0 }}
                        >
                            <Menu size={18} />
                        </button>
                        <div className="topbar-user">
                            <strong className="topbar-user-name" style={{ fontSize: 15 }}>
                                {user?.firstName} {user?.lastName}
                            </strong>
                            <span
                                className="muted topbar-user-email"
                                style={{ fontSize: 12.5, lineHeight: 1.2 }}
                            >
                                {user?.email}
                            </span>
                        </div>
                    </div>

                    <div className="topbar-actions">
                        <span className="topbar-kyc-badge">
                            <StatusBadge
                                status={user?.kycStatus}
                                label={`KYC: ${String(user?.kycStatus || 'not_started').replace(/_/g, ' ')}`}
                            />
                        </span>

                        <div className="notif-wrapper" ref={notifRef}>
                            <button
                                type="button"
                                className="btn btn-secondary btn-sm"
                                onClick={() => {
                                    setNotifOpen((prev) => !prev);
                                    if (!notifOpen) loadNotifications();
                                }}
                                aria-label="Notifications"
                                style={{ position: 'relative' }}
                            >
                                <Bell size={16} />
                                {unreadCount > 0 && (
                                    <span
                                        style={{
                                            background: '#ef4444',
                                            color: '#fff',
                                            borderRadius: 999,
                                            fontSize: 10.5,
                                            fontWeight: 700,
                                            padding: '1px 6px',
                                        }}
                                    >
                                        {unreadCount}
                                    </span>
                                )}
                            </button>

                            {notifOpen && (
                                <div className="notif-dropdown">
                                    <div
                                        className="row-between"
                                        style={{
                                            padding: '12px 16px',
                                            borderBottom: '1px solid var(--border-default)',
                                        }}
                                    >
                                        <strong style={{ fontSize: 14 }}>Notifications</strong>
                                        {unreadCount > 0 && (
                                            <button
                                                type="button"
                                                className="btn btn-ghost btn-sm"
                                                onClick={handleMarkAllRead}
                                            >
                                                <CheckCheck size={14} /> Mark all read
                                            </button>
                                        )}
                                    </div>
                                    {notifications.length === 0 ? (
                                        <div
                                            style={{
                                                padding: 24,
                                                textAlign: 'center',
                                                fontSize: 13,
                                                color: 'var(--ink-muted)',
                                            }}
                                        >
                                            No notifications yet.
                                        </div>
                                    ) : (
                                        notifications.map((n) => (
                                            <div
                                                key={n.id}
                                                className={`notif-item ${n.isRead ? '' : 'unread'}`}
                                                onClick={() => !n.isRead && handleMarkRead(n.id)}
                                            >
                                                <div className="row-between" style={{ marginBottom: 3 }}>
                                                    <strong style={{ fontSize: 13 }}>{n.title}</strong>
                                                    {!n.isRead && (
                                                        <span
                                                            style={{
                                                                width: 7,
                                                                height: 7,
                                                                borderRadius: '50%',
                                                                background: 'var(--brand-primary)',
                                                            }}
                                                        />
                                                    )}
                                                </div>
                                                <p style={{ fontSize: 12.5, color: 'var(--ink-secondary)' }}>
                                                    {n.message}
                                                </p>
                                                <span
                                                    style={{
                                                        fontSize: 11,
                                                        color: 'var(--ink-subtle)',
                                                        display: 'block',
                                                        marginTop: 4,
                                                    }}
                                                >
                                                    {formatDateTime(n.createdAt)}
                                                </span>
                                            </div>
                                        ))
                                    )}
                                </div>
                            )}
                        </div>
                    </div>
                </header>

                <main className="page-content">
                    <Outlet />
                </main>
            </div>
        </div>
    );
}
