import { Navigate, Outlet } from 'react-router-dom';
import { Role, useAuth } from '../context/AuthContext';
import { Loader } from './UI';

export default function ProtectedRoute({ roles }: { roles?: Role[] }) {
  const { user, loading } = useAuth();
  if (loading) return <Loader label="Restoring session..." />;
  if (!user) return <Navigate to="/login" replace />;
  if (roles && !roles.includes(user.role)) return <Navigate to="/" replace />;
  return <Outlet />;
}
