import { BrowserRouter, Routes, Route, Navigate } from 'react-router-dom';
import { AuthProvider, useAuth } from './context/AuthContext.jsx';
import { LoadingState } from './components/UI.jsx';
import { CustomerLayout } from './components/CustomerLayout.jsx';
import { LandingPage } from './pages/LandingPage.jsx';
import { LoginPage } from './pages/auth/LoginPage.jsx';
import { RegisterPage } from './pages/auth/RegisterPage.jsx';
import { VerifyEmailPage } from './pages/auth/VerifyEmailPage.jsx';
import { ForgotPasswordPage } from './pages/auth/ForgotPasswordPage.jsx';
import { DashboardPage } from './pages/customer/DashboardPage.jsx';
import { KycPage } from './pages/customer/KycPage.jsx';
import { WalletsPage } from './pages/customer/WalletsPage.jsx';
import { BeneficiariesPage } from './pages/customer/BeneficiariesPage.jsx';
import { SplitsPage } from './pages/customer/SplitsPage.jsx';
import { TransactionsPage } from './pages/customer/TransactionsPage.jsx';
import { SettingsPage } from './pages/customer/SettingsPage.jsx';
import { AdminConsolePage } from './pages/admin/AdminConsolePage.jsx';

function ProtectedRoute({ children }) {
    const { isAuthenticated, loading } = useAuth();
    if (loading) {
        return <LoadingState label="Restoring your PaySplit session..." />;
    }
    if (!isAuthenticated) {
        return <Navigate to="/login" replace />;
    }
    return children;
}

function AdminRoute({ children }) {
    const { isAuthenticated, user, loading } = useAuth();
    if (loading) {
        return <LoadingState label="Verifying administrator session..." />;
    }
    if (!isAuthenticated) {
        return <Navigate to="/login" replace />;
    }
    if (user?.role !== 'admin') {
        return <Navigate to="/dashboard" replace />;
    }
    return children;
}

function PublicOnlyRoute({ children }) {
    const { isAuthenticated, user, loading } = useAuth();
    if (loading) {
        return <LoadingState label="Loading PaySplit..." />;
    }
    if (isAuthenticated) {
        return <Navigate to={user?.role === 'admin' ? '/admin' : '/dashboard'} replace />;
    }
    return children;
}

export default function App() {
    return (
        <AuthProvider>
            <BrowserRouter>
                <Routes>
                    <Route path="/" element={<LandingPage />} />
                    <Route
                        path="/login"
                        element={
                            <PublicOnlyRoute>
                                <LoginPage />
                            </PublicOnlyRoute>
                        }
                    />
                    <Route
                        path="/register"
                        element={
                            <PublicOnlyRoute>
                                <RegisterPage />
                            </PublicOnlyRoute>
                        }
                    />
                    <Route path="/verify-email" element={<VerifyEmailPage />} />
                    <Route path="/forgot-password" element={<ForgotPasswordPage />} />

                    <Route
                        element={
                            <ProtectedRoute>
                                <CustomerLayout />
                            </ProtectedRoute>
                        }
                    >
                        <Route path="/dashboard" element={<DashboardPage />} />
                        <Route path="/wallets" element={<WalletsPage />} />
                        <Route path="/beneficiaries" element={<BeneficiariesPage />} />
                        <Route path="/splits" element={<SplitsPage />} />
                        <Route path="/transactions" element={<TransactionsPage />} />
                        <Route path="/kyc" element={<KycPage />} />
                        <Route path="/settings" element={<SettingsPage />} />
                    </Route>

                    <Route
                        path="/admin"
                        element={
                            <AdminRoute>
                                <AdminConsolePage />
                            </AdminRoute>
                        }
                    />

                    <Route path="*" element={<Navigate to="/" replace />} />
                </Routes>
            </BrowserRouter>
        </AuthProvider>
    );
}
