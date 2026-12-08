import { createContext, useContext, useState, useEffect, useCallback } from 'react';
import { apiFetch, getStoredToken, setStoredToken } from '../api/client.js';

const AuthContext = createContext(null);

export function AuthProvider({ children }) {
    const [user, setUser] = useState(null);
    const [token, setToken] = useState(() => getStoredToken());
    const [loading, setLoading] = useState(() => Boolean(getStoredToken()));

    const refreshUser = useCallback(async (overrideToken) => {
        const activeToken = overrideToken ?? getStoredToken();
        if (!activeToken) {
            setUser(null);
            setLoading(false);
            return null;
        }

        try {
            const res = await apiFetch('/auth/me', { token: activeToken });
            setUser(res.data.user);
            setToken(activeToken);
            return res.data.user;
        } catch {
            setStoredToken(null);
            setToken(null);
            setUser(null);
            return null;
        } finally {
            setLoading(false);
        }
    }, []);

    useEffect(() => {
        refreshUser();
    }, [refreshUser]);

    const setSession = useCallback((newToken, newUser) => {
        setStoredToken(newToken);
        setToken(newToken);
        setUser(newUser);
    }, []);

    const logout = useCallback(() => {
        setStoredToken(null);
        setToken(null);
        setUser(null);
    }, []);

    return (
        <AuthContext.Provider
            value={{
                user,
                token,
                loading,
                isAuthenticated: Boolean(user && token),
                setSession,
                refreshUser,
                logout,
            }}
        >
            {children}
        </AuthContext.Provider>
    );
}

export function useAuth() {
    const ctx = useContext(AuthContext);
    if (!ctx) {
        throw new Error('useAuth must be used inside AuthProvider');
    }
    return ctx;
}
