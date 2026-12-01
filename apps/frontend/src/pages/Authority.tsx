import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import toast from 'react-hot-toast';
import { ExternalLink, Search, SlidersHorizontal, MapPin, Clock } from 'lucide-react';
import { api } from '../lib/api';
import { Card, EmptyState, Loader, PriorityBadge, StatusBadge, HAWA_MAHAL_HERO_URL, useIndiaTimeGreeting } from '../components/UI';
import { useAuth } from '../context/AuthContext';
import { ResponsiveContainer, PieChart, Pie, Cell, BarChart, Bar, XAxis, YAxis, Tooltip, LineChart, Line } from 'recharts';
import { CivicMap, JAIPUR_COORDINATES } from '../components/CivicMap';
import { useLanguage } from '../context/LanguageContext';

const colors = ['#0f766e', '#14b8a6', '#0ea5e9', '#f59e0b', '#ef4444', '#8b5cf6'];

export function AuthorityDashboard() {
  const { user } = useAuth();
  const { t } = useLanguage();
  const { greeting, time } = useIndiaTimeGreeting();
  const [items, setItems] = useState<any[]>([]);
  const [loading, setLoading] = useState(true);
  const [search, setSearch] = useState('');
  const [status, setStatus] = useState('');
  const [category, setCategory] = useState('');
  const [priority, setPriority] = useState('');
  const [sort, setSort] = useState('newest');
  const [overview, setOverview] = useState<any>(null);

  // Protected: Only Authority and Admin reach this component via ProtectedRoute
  useEffect(() => {
    setLoading(true);
    Promise.all([
      api.get('/complaints', {
        params: {
          search,
          status: status || undefined,
          category: category || undefined,
          priority: priority || undefined,
          sort,
          limit: 50,
        },
      }),
      api.get('/analytics/overview'),
    ])
      .then(([c, o]) => {
        setItems(c.data.data || []);
        setOverview(o.data.data || null);
      })
      .catch((err) => {
        if (err.response?.status === 403) {
          toast.error('Authority analytics access restricted.');
        } else {
          toast.error('Could not load authority data');
        }
      })
      .finally(() => setLoading(false));
  }, [search, status, category, priority, sort]);

  return (
    <div className="container">
      <div className="page-heading" style={{ marginBottom: '16px', flexWrap: 'wrap' }}>
        <div>
          <span className="eyebrow">CIVICFIX AI · ADMINISTRATION</span>
          <h1 style={{ margin: '4px 0 0' }}>{greeting}, {user?.fullName || 'Administrator'}</h1>
        </div>
        <div
          aria-label="Current Indian Time"
          style={{
            display: 'inline-flex',
            alignItems: 'center',
            gap: '8px',
            background: '#0f2942',
            color: '#f8fafc',
            padding: '8px 14px',
            borderRadius: '20px',
            fontSize: '13px',
            fontWeight: 700,
            fontVariantNumeric: 'tabular-nums',
          }}
        >
          <Clock size={14} color="#5eead4" />
          <span>{time} IST</span>
        </div>
      </div>

      <section
        className="hero"
        style={{
          backgroundImage: `url("${HAWA_MAHAL_HERO_URL}")`,
          marginBottom: '24px',
        }}
      >
        <div className="hero-overlay" />
        <div className="hero-content">
          <p style={{ fontSize: '18px', fontWeight: 600, margin: 0 }}>
            Manage civic complaints, monitor progress, and help make Jaipur cleaner and better.
          </p>
          <div className="auth-location-badge" style={{ marginTop: '14px' }}>
            <MapPin size={13} />
            <span>Jaipur, Rajasthan</span>
          </div>
        </div>
      </section>

      <div className="page-heading">
        <div>
          <span className="eyebrow">Authority Operations</span>
          <h1>Complaint control center</h1>
        </div>
        <Link to="/authority/analytics" className="btn btn-outline">
          Open analytics
        </Link>
      </div>

      <div className="metric-grid authority-metrics">
        <Card>
          <span>Total complaints</span>
          <strong>{overview?.totalComplaints ?? '—'}</strong>
        </Card>
        <Card>
          <span>In progress</span>
          <strong>{overview?.inProgressComplaints ?? '—'}</strong>
        </Card>
        <Card>
          <span>Resolved</span>
          <strong>{overview?.resolvedComplaints ?? '—'}</strong>
        </Card>
        <Card className="alert-card">
          <span>Overdue / escalated</span>
          <strong>{overview?.overdueComplaints ?? '—'}</strong>
        </Card>
      </div>

      <Card className="toolbar authority-toolbar">
        <Search size={18} />
        <input
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          placeholder="Search complaints"
        />
        <SlidersHorizontal size={18} />
        <select value={status} onChange={(e) => setStatus(e.target.value)}>
          <option value="">{t.allStatuses}</option>
          {['SUBMITTED', 'AI_PROCESSED', 'PENDING_REVIEW', 'ASSIGNED', 'IN_PROGRESS', 'RESOLVED', 'VERIFIED', 'REJECTED'].map((v) => (
            <option key={v} value={v}>{v.replaceAll('_', ' ')}</option>
          ))}
        </select>
        <select value={category} onChange={(e) => setCategory(e.target.value)}>
          <option value="">{t.allCategories}</option>
          {['GARBAGE', 'ROAD_DAMAGE', 'STREETLIGHT', 'WATER_LEAKAGE', 'DRAINAGE', 'OTHER'].map((v) => (
            <option key={v} value={v}>{v.replaceAll('_', ' ')}</option>
          ))}
        </select>
        <select value={priority} onChange={(e) => setPriority(e.target.value)} aria-label="Filter by priority">
          <option value="">All priorities</option>
          {['CRITICAL', 'HIGH', 'MEDIUM', 'LOW'].map((v) => (
            <option key={v} value={v}>{v}</option>
          ))}
        </select>
        <select value={sort} onChange={(e) => setSort(e.target.value)} aria-label="Sort complaints">
          <option value="newest">Newest first</option>
          <option value="priority">Highest priority first</option>
        </select>
      </Card>

      {loading ? (
        <Loader />
      ) : !items.length ? (
        <EmptyState title="No complaints found" text="Try changing your search or filter options." />
      ) : (
        <div className="table-card">
          <table>
            <thead>
              <tr>
                <th>{t.tracking}</th>
                <th>{t.issue}</th>
                <th>{t.ward}</th>
                <th>{t.priority}</th>
                <th>{t.status}</th>
                <th></th>
              </tr>
            </thead>
            <tbody>
              {items.map((item) => (
                <tr key={item.id} className={item.isEscalated ? 'escalated-row' : ''}>
                  <td><b>{item.trackingNumber}</b></td>
                  <td>{item.title}</td>
                  <td>{item.wardNumber || 'Not assigned'}</td>
                  <td>
                    <PriorityBadge priority={item.priority} />
                    {item.priority?.reasons?.[0] && <small className="priority-summary">{item.priority.reasons[0]}</small>}
                  </td>
                  <td><StatusBadge status={item.status} /></td>
                  <td>
                    <Link className="row-link" to={`/complaints/${item.id}`} aria-label="View complaint details">
                      <ExternalLink size={16} />
                    </Link>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}

export function AuthorityMap() {
  const [items, setItems] = useState<any[]>([]);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    setLoading(true);
    api.get('/complaints', { params: { limit: 200 } })
      .then(({ data }) => setItems(data.data || []))
      .catch(() => setItems([]))
      .finally(() => setLoading(false));
  }, []);

  const complaintsWithCoords = items.filter(
    (item) => typeof item.latitude === 'number' && typeof item.longitude === 'number'
  );

  return (
    <div className="container">
      <div className="page-heading">
        <div>
          <span className="eyebrow">Spatial intelligence</span>
          <h1>Complaint map</h1>
        </div>
      </div>
      <Card className="map-card" style={{ padding: '12px' }}>
        {loading ? (
          <Loader />
        ) : complaintsWithCoords.length === 0 ? (
          <EmptyState
            title="No complaint locations found"
            text="Complaints with valid saved coordinates will appear on the Admin map."
          />
        ) : (
          <CivicMap
            center={JAIPUR_COORDINATES}
            zoom={12}
            height="72vh"
            markers={complaintsWithCoords}
            showLocateMe={true}
          />
        )}
      </Card>
    </div>
  );
}

export function AuthorityAnalytics() {
  const [categories, setCategories] = useState<any[]>([]);
  const [sla, setSla] = useState<any>(null);
  const [trends, setTrends] = useState<any>(null);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    setLoading(true);
    Promise.all([
      api.get('/analytics/categories'),
      api.get('/analytics/sla'),
      api.get('/analytics/resolution-trends'),
    ])
      .then(([c, s, t]) => {
        setCategories(c.data.data || []);
        setSla(s.data.data);
        setTrends(t.data.data);
      })
      .catch((err) => {
        if (err.response?.status === 403) {
          toast.error('Analytics access forbidden for current account role.');
        } else {
          toast.error('Analytics unavailable');
        }
      })
      .finally(() => setLoading(false));
  }, []);

  const categoryData = categories.map((x) => ({
    name: x.category.replaceAll('_', ' '),
    value: x.total,
  }));
  const statusData = categories.map((x) => ({
    name: x.category.replaceAll('_', ' '),
    pending: x.pending,
    resolved: x.resolved,
  }));
  const trendData = trends?.trends || [];

  return (
    <div className="container">
      <div className="page-heading">
        <div>
          <span className="eyebrow">Management insight</span>
          <h1>Analytics</h1>
        </div>
      </div>
      {loading ? (
        <Loader />
      ) : (
        <>
          <div className="metric-grid">
            <Card>
              <span>SLA compliance</span>
              <strong>{sla?.complianceRate ?? '—'}%</strong>
            </Card>
            <Card>
              <span>Breached</span>
              <strong>{sla?.breached ?? '—'}</strong>
            </Card>
            <Card>
              <span>Avg resolution</span>
              <strong>{trends?.avgResolutionTimeHours ?? '—'}h</strong>
            </Card>
          </div>
          <div className="chart-grid">
            <Card>
              <h2>Category mix</h2>
              <ResponsiveContainer width="100%" height={280}>
                <PieChart>
                  <Pie data={categoryData} dataKey="value" nameKey="name" outerRadius={90}>
                    {categoryData.map((_, i) => (
                      <Cell key={i} fill={colors[i % colors.length]} />
                    ))}
                  </Pie>
                  <Tooltip />
                </PieChart>
              </ResponsiveContainer>
            </Card>
            <Card>
              <h2>Status by category</h2>
              <ResponsiveContainer width="100%" height={280}>
                <BarChart data={statusData}>
                  <XAxis dataKey="name" hide />
                  <YAxis />
                  <Tooltip />
                  <Bar dataKey="pending" fill="#f59e0b" name="Pending" />
                  <Bar dataKey="resolved" fill="#0f766e" name="Resolved" />
                </BarChart>
              </ResponsiveContainer>
            </Card>
            <Card className="wide-chart">
              <h2>Monthly resolution trend</h2>
              <ResponsiveContainer width="100%" height={280}>
                <LineChart data={trendData}>
                  <XAxis dataKey="date" />
                  <YAxis />
                  <Tooltip />
                  <Line type="monotone" dataKey="resolvedCount" stroke="#0f766e" strokeWidth={3} name="Resolved" />
                </LineChart>
              </ResponsiveContainer>
            </Card>
          </div>
        </>
      )}
    </div>
  );
}
