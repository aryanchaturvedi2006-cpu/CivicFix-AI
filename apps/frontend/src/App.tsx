import { Navigate, Route, Routes } from 'react-router-dom';
import Layout from './components/Layout';
import ProtectedRoute from './components/ProtectedRoute';
import AuthPage from './pages/Auth';
import { HomePage, SubmitPage, ComplaintsPage, PublicMapPage } from './pages/Citizen';
import ComplaintDetail from './pages/ComplaintDetail';
import { AuthorityDashboard, AuthorityMap, AuthorityAnalytics } from './pages/Authority';
import { WorkerTasks, WorkerTaskDetail } from './pages/Worker';

export default function App() {
  return <Routes>
    <Route element={<Layout />}>
      <Route path="/login" element={<AuthPage />} />
      <Route path="/register" element={<AuthPage registerMode />} />
      <Route element={<ProtectedRoute />}>
        <Route index element={<HomePage />} />
        <Route element={<ProtectedRoute roles={['CITIZEN']} />}>
          <Route path="submit" element={<SubmitPage />} />
          <Route path="complaints" element={<ComplaintsPage />} />
          <Route path="map" element={<PublicMapPage />} />
        </Route>
        <Route element={<ProtectedRoute roles={['CITIZEN','AUTHORITY','ADMIN','WORKER']} />}>
          <Route path="complaints/:id" element={<ComplaintDetail />} />
        </Route>
        <Route element={<ProtectedRoute roles={['AUTHORITY','ADMIN']} />}>
          <Route path="authority" element={<AuthorityDashboard />} />
          <Route path="authority/map" element={<AuthorityMap />} />
          <Route path="authority/analytics" element={<AuthorityAnalytics />} />
        </Route>
        <Route element={<ProtectedRoute roles={['WORKER']} />}>
          <Route path="worker/tasks" element={<WorkerTasks />} />
          <Route path="worker/tasks/:id" element={<WorkerTaskDetail />} />
        </Route>
      </Route>
      <Route path="*" element={<Navigate to="/" replace />} />
    </Route>
  </Routes>;
}
