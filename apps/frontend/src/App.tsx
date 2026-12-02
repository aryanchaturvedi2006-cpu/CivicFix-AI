import { Navigate, Route, Routes } from 'react-router-dom';
import Layout from './components/Layout';
import ProtectedRoute from './components/ProtectedRoute';
import AuthPage from './pages/Auth';
import { PrivacyPolicyPage, TermsPage } from './pages/Legal';
import { HomePage, SubmitPage, ComplaintsPage, PublicMapPage } from './pages/Citizen';
import ComplaintDetail from './pages/ComplaintDetail';
import { AuthorityDashboard, AuthorityMap, AuthorityAnalytics } from './pages/Authority';

export default function App() {
  return <Routes>
    <Route path="/login" element={<AuthPage />} />
    <Route path="/register" element={<AuthPage registerMode />} />
    <Route path="/privacy-policy" element={<PrivacyPolicyPage />} />
    <Route path="/terms" element={<TermsPage />} />
    <Route element={<Layout />}>
      <Route element={<ProtectedRoute />}>
        <Route index element={<HomePage />} />
        <Route element={<ProtectedRoute roles={['CITIZEN']} />}>
          <Route path="submit" element={<SubmitPage />} />
          <Route path="complaints" element={<ComplaintsPage />} />
          <Route path="map" element={<PublicMapPage />} />
        </Route>
        <Route element={<ProtectedRoute roles={['CITIZEN','AUTHORITY','ADMIN']} />}>
          <Route path="complaints/:id" element={<ComplaintDetail />} />
        </Route>
        <Route element={<ProtectedRoute roles={['AUTHORITY','ADMIN']} />}>
          <Route path="authority" element={<AuthorityDashboard />} />
          <Route path="authority/map" element={<AuthorityMap />} />
          <Route path="authority/analytics" element={<AuthorityAnalytics />} />
        </Route>
      </Route>
      <Route path="*" element={<Navigate to="/" replace />} />
    </Route>
  </Routes>;
}
