import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import toast from 'react-hot-toast';
import { ExternalLink, Search, SlidersHorizontal, MapPin, Clock, AlertTriangle, CheckCircle2, ListChecks } from 'lucide-react';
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
  const [pendingDuplicates, setPendingDuplicates] = useState<any[]>([]);
  const [duplicatesLoading, setDuplicatesLoading] = useState(false);
  const [duplicateActionId, setDuplicateActionId] = useState<string | null>(null);
  const [feedbackData, setFeedbackData] = useState<{
    items: any[];
    totalCount: number;
    averageRating: number;
    ratingDistribution: Record<number, number>;
  } | null>(null);
  const [feedbackLoading, setFeedbackLoading] = useState(false);
  const [feedbackRatingFilter, setFeedbackRatingFilter] = useState('');

  const isAuthorizedAdmin = user?.role === 'ADMIN' || user?.role === 'AUTHORITY';

  const fetchPendingDuplicates = async () => {
    if (!isAuthorizedAdmin) return;
    setDuplicatesLoading(true);
    try {
      const { data } = await api.get('/complaints/duplicates/pending', { params: { limit: 20 } });
      setPendingDuplicates(data.data?.items || data.data || []);
    } catch {
      // Non-blocking fallback
    } finally {
      setDuplicatesLoading(false);
    }
  };

  useEffect(() => {
    fetchPendingDuplicates();
  }, [user?.role]);

  useEffect(() => {
    if (!isAuthorizedAdmin) return;
    setFeedbackLoading(true);
    api
      .get('/feedback/admin', {
        params: { rating: feedbackRatingFilter || undefined },
      })
      .then(({ data }) => setFeedbackData(data.data || null))
      .catch(() => {})
      .finally(() => setFeedbackLoading(false));
  }, [user?.role, feedbackRatingFilter]);

  const handleConfirmDuplicate = async (complaintId: string, primaryComplaintId: string) => {
    if (!isAuthorizedAdmin) return;
    setDuplicateActionId(`${complaintId}:${primaryComplaintId}`);
    try {
      await api.post(`/complaints/${complaintId}/duplicate`, { primaryComplaintId });
      toast.success('Complaint confirmed as duplicate');
      await fetchPendingDuplicates();
    } catch (err: any) {
      toast.error(err.response?.data?.error?.message || 'Failed to confirm duplicate');
    } finally {
      setDuplicateActionId(null);
    }
  };

  const handleDismissDuplicate = async (complaintId: string, candidateId: string) => {
    if (!isAuthorizedAdmin) return;
    setDuplicateActionId(`${complaintId}:${candidateId}`);
    try {
      await api.post(`/complaints/${complaintId}/duplicate/dismiss`, { candidateId });
      toast.success('Duplicate suggestion dismissed');
      await fetchPendingDuplicates();
    } catch (err: any) {
      toast.error(err.response?.data?.error?.message || 'Failed to dismiss duplicate');
    } finally {
      setDuplicateActionId(null);
    }
  };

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
    <div className="container authority-dashboard">
      <section className="dashboard-hero authority-hero" style={{ backgroundImage: `url("${HAWA_MAHAL_HERO_URL}")` }}>
        <div className="dashboard-hero-copy">
          <span className="eyebrow">CIVICFIX AI · JAIPUR ADMINISTRATION</span>
          <h1>Make Jaipur better,<br />one report at a time.</h1>
          <p>Good {greeting.toLowerCase().replace('good ', '')}, {user?.fullName || 'Administrator'}. Review reports, coordinate action, and keep the city moving.</p>
          <div className="dashboard-hero-actions">
            <Link to="/authority/analytics" className="btn btn-primary"><ListChecks size={17} /> View Insights <ExternalLink size={15} /></Link>
            <Link to="/authority/map" className="btn btn-outline"><MapPin size={17} /> Complaint Map</Link>
          </div>
          <div className="dashboard-highlights">
            <span><Clock size={15} /> Live operations</span>
            <span><CheckCircle2 size={15} /> Track resolutions</span>
            <span><MapPin size={15} /> Jaipur, Rajasthan</span>
          </div>
        </div>
        <div className="dashboard-hero-location"><Clock size={14} /> {time} IST</div>
      </section>

      <div className="page-heading authority-section-heading">
        <div>
          <span className="eyebrow">AUTHORITY OPERATIONS</span>
          <h1>Complaint control center</h1>
        </div>
        <Link to="/authority/analytics" className="text-link">View analytics <ExternalLink size={15} /></Link>
      </div>

      <div className="dashboard-stats-4 civic-stat-cards authority-metrics">
        <Card className="civic-stat-card stat-total">
          <span className="stat-icon"><ListChecks size={21} /></span>
          <div><span>Total Reports</span><strong>{overview?.totalComplaints ?? '—'}</strong><small>Across Jaipur</small></div>
        </Card>
        <Card className="civic-stat-card stat-active">
          <span className="stat-icon"><Clock size={21} /></span>
          <div><span>In Progress</span><strong>{overview?.inProgressComplaints ?? '—'}</strong><small>Being addressed</small></div>
        </Card>
        <Card className="civic-stat-card stat-resolved">
          <span className="stat-icon"><CheckCircle2 size={21} /></span>
          <div><span>Resolved</span><strong>{overview?.resolvedComplaints ?? '—'}</strong><small>Successfully resolved</small></div>
        </Card>
        <Card className="civic-stat-card stat-overdue">
          <span className="stat-icon"><AlertTriangle size={21} /></span>
          <div><span>Overdue / Escalated</span><strong>{overview?.overdueComplaints ?? '—'}</strong><small>Needs attention</small></div>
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
        <div className="authority-dashboard-grid">
          <div className="table-card authority-complaints-table">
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
          <Card className="authority-map-preview">
            <div className="section-title-row">
              <div><h2><MapPin size={20} /> Jaipur Complaint Map</h2><p>Reported issues across the city</p></div>
              <Link to="/authority/map" className="btn btn-outline btn-small">Full map <ExternalLink size={14} /></Link>
            </div>
            <CivicMap
              center={JAIPUR_COORDINATES}
              zoom={12}
              height="340px"
              markers={items.filter((item) => typeof item.latitude === 'number' && typeof item.longitude === 'number')}
              showLocateMe={false}
              showTileNotice={false}
            />
          </Card>
        </div>
      )}

      {isAuthorizedAdmin && (
        <section style={{ marginTop: '28px' }}>
          <div className="page-heading" style={{ marginBottom: '12px' }}>
            <div>
              <span className="eyebrow">DUPLICATE REVIEW</span>
              <h2 style={{ margin: '4px 0 0' }}>Pending Duplicate Suggestions</h2>
            </div>
          </div>
          {duplicatesLoading ? (
            <Loader />
          ) : !pendingDuplicates.length ? (
            <EmptyState
              title="No pending duplicate reviews"
              text="All suspected duplicate complaints have been reviewed."
            />
          ) : (
            <div style={{ display: 'grid', gap: '14px' }}>
              {pendingDuplicates.map((entry) => {
                const suspectedId = entry.complaintId || entry.id || entry._id;
                const suggestions = entry.suggestions || entry.relatedComplaints || [];
                return (
                  <Card key={suspectedId}>
                    <div style={{ marginBottom: '12px' }}>
                      <div style={{ display: 'flex', justifyContent: 'space-between', gap: '8px', flexWrap: 'wrap' }}>
                        <strong>
                          Suspected Duplicate: #{entry.trackingNumber} — {entry.title}
                        </strong>
                        <StatusBadge status={entry.status} />
                      </div>
                      <div className="muted" style={{ fontSize: '13px', marginTop: '4px' }}>
                        {entry.category}
                        {entry.location?.address ? ` · ${entry.location.address}` : ''}
                      </div>
                    </div>
                    <div style={{ display: 'grid', gap: '10px' }}>
                      {suggestions.map((cand: any) => {
                        const actionKey = `${suspectedId}:${cand.candidateId}`;
                        const busyAction = duplicateActionId === actionKey;
                        return (
                          <div
                            key={cand.candidateId}
                            style={{
                              padding: '12px',
                              borderRadius: '10px',
                              border: '1px solid var(--border)',
                              background: '#f8fafc',
                              display: 'flex',
                              justifyContent: 'space-between',
                              alignItems: 'center',
                              gap: '12px',
                              flexWrap: 'wrap',
                            }}
                          >
                            <div>
                              <div style={{ fontWeight: 600, fontSize: '14px' }}>
                                Original: #{cand.trackingNumber} — {cand.title}
                              </div>
                              <div className="muted" style={{ fontSize: '12px', marginTop: '4px' }}>
                                {cand.category}
                                {cand.location?.address ? ` · ${cand.location.address}` : ''}
                                {` · ${Math.round((cand.similarityScore || 0) * 100)}% similarity`}
                                {typeof cand.distanceMeters === 'number'
                                  ? ` · ${Math.round(cand.distanceMeters)}m away`
                                  : ''}
                              </div>
                            </div>
                            <div style={{ display: 'flex', gap: '8px' }}>
                              <button
                                type="button"
                                className="btn btn-primary"
                                disabled={busyAction}
                                onClick={() => handleConfirmDuplicate(suspectedId, cand.candidateId)}
                              >
                                Confirm Duplicate
                              </button>
                              <button
                                type="button"
                                className="btn"
                                disabled={busyAction}
                                onClick={() => handleDismissDuplicate(suspectedId, cand.candidateId)}
                              >
                                Dismiss
                              </button>
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  </Card>
                );
              })}
            </div>
          )}
        </section>
      )}

      {isAuthorizedAdmin && (
        <section style={{ marginTop: '28px' }}>
          <div className="page-heading" style={{ marginBottom: '12px', flexWrap: 'wrap' }}>
            <div>
              <span className="eyebrow">CITIZEN FEEDBACK</span>
              <h2 style={{ margin: '4px 0 0' }}>Resolution Ratings &amp; Feedback</h2>
            </div>
            <select
              value={feedbackRatingFilter}
              onChange={(e) => setFeedbackRatingFilter(e.target.value)}
            >
              <option value="">All Ratings</option>
              {[5, 4, 3, 2, 1].map((r) => (
                <option key={r} value={String(r)}>
                  {r} {r === 1 ? 'Star' : 'Stars'}
                </option>
              ))}
            </select>
          </div>

          {feedbackLoading ? (
            <Loader />
          ) : !feedbackData || feedbackData.totalCount === 0 ? (
            <EmptyState
              title="No citizen feedback yet"
              text="Feedback submitted by citizens on resolved complaints will appear here."
            />
          ) : (
            <div style={{ display: 'grid', gap: '14px' }}>
              <Card>
                <div style={{ display: 'flex', gap: '24px', flexWrap: 'wrap', alignItems: 'center' }}>
                  <div>
                    <div className="muted" style={{ fontSize: '12px' }}>Average Rating</div>
                    <div style={{ fontSize: '24px', fontWeight: 700 }}>
                      {feedbackData.averageRating} / 5
                    </div>
                  </div>
                  <div>
                    <div className="muted" style={{ fontSize: '12px' }}>Total Reviews</div>
                    <div style={{ fontSize: '24px', fontWeight: 700 }}>{feedbackData.totalCount}</div>
                  </div>
                  <div style={{ display: 'flex', gap: '10px', flexWrap: 'wrap' }}>
                    {[5, 4, 3, 2, 1].map((r) => (
                      <span key={r} className="muted" style={{ fontSize: '13px' }}>
                        {r}★: <strong>{feedbackData.ratingDistribution?.[r] ?? 0}</strong>
                      </span>
                    ))}
                  </div>
                </div>
              </Card>
              {feedbackData.items.map((fb: any) => (
                <Card key={fb._id}>
                  <div style={{ display: 'flex', justifyContent: 'space-between', gap: '8px', flexWrap: 'wrap' }}>
                    <strong>
                      #{fb.complaintId?.trackingNumber || 'N/A'} — {fb.complaintId?.title || 'Complaint'}
                    </strong>
                    <span>
                      <strong>{fb.rating} / 5</strong> · {String(fb.satisfaction).replaceAll('_', ' ')}
                    </span>
                  </div>
                  {fb.comment && <p style={{ margin: '8px 0 4px' }}>{fb.comment}</p>}
                  <div className="muted" style={{ fontSize: '12px' }}>
                    {fb.departmentId?.name ? `${fb.departmentId.name} · ` : ''}
                    Submitted {new Date(fb.createdAt).toLocaleString()}
                  </div>
                </Card>
              ))}
            </div>
          )}
        </section>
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
