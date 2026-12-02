import { FormEvent, useEffect, useState } from 'react';
import toast from 'react-hot-toast';
import { Camera, Send, Search, PlusCircle, CheckCircle2, Clock, AlertTriangle, ArrowRight, MapPin, CloudSun, FileText, Map, Zap, Award, ListChecks } from 'lucide-react';
import { api } from '../lib/api';
import { Card, EmptyState, Loader, StatusBadge, formatComplaintDateTime, HAWA_MAHAL_HERO_URL } from '../components/UI';
import { Link, useNavigate } from 'react-router-dom';
import { CivicMap, JAIPUR_COORDINATES } from '../components/CivicMap';
import { useAuth } from '../context/AuthContext';
import { useLanguage } from '../context/LanguageContext';

export function HomePage() {
  const { user } = useAuth();
  const { t } = useLanguage();
  const [complaints, setComplaints] = useState<any[]>([]);
  const [totalCount, setTotalCount] = useState(0);
  const [loading, setLoading] = useState(true);
  const [weather, setWeather] = useState<{ temp: number; condition: string } | null>(null);

  // CITIZEN DASHBOARD: Strictly fetch only citizen-authorized complaints via /complaints/citizen/me
  useEffect(() => {
    if (!user) {
      setLoading(false);
      return;
    }
    api.get('/complaints/citizen/me', { params: { limit: 50 } })
      .then(({ data }) => {
        setComplaints(data.data || []);
        setTotalCount(data.meta?.total ?? (data.data || []).length);
      })
      .catch((err) => {
        if (err.response?.status === 403) {
          console.warn('Citizen complaint endpoint returned 403.');
        }
        setComplaints([]);
      })
      .finally(() => setLoading(false));
  }, [user]);

  // Fetch real live Jaipur weather via Open-Meteo (no API key required)
  useEffect(() => {
    fetch('https://api.open-meteo.com/v1/forecast?latitude=26.9124&longitude=75.7873&current_weather=true')
      .then((res) => (res.ok ? res.json() : null))
      .then((data) => {
        if (data?.current_weather) {
          const code = data.current_weather.weathercode;
          const condition =
            code === 0 ? 'Clear sky' : code <= 3 ? 'Partly cloudy' : code <= 48 ? 'Foggy' : code <= 67 ? 'Rainy' : 'Thunderstorm';
          setWeather({ temp: Math.round(data.current_weather.temperature), condition });
        }
      })
      .catch(() => setWeather(null));
  }, []);

  const activeReports = complaints.filter((c) =>
    ['SUBMITTED', 'AI_PROCESSED', 'PENDING_REVIEW', 'ASSIGNED', 'IN_PROGRESS'].includes(c.status)
  ).length;

  const resolvedReports = complaints.filter((c) =>
    ['RESOLVED', 'VERIFIED'].includes(c.status)
  ).length;

  const mappedComplaints = complaints
    .filter((item) => typeof item.latitude === 'number' && typeof item.longitude === 'number')
    .slice(0, 100);

  return (
    <div className="container citizen-dashboard">
      <section className="dashboard-hero citizen-hero" style={{ backgroundImage: `url("${HAWA_MAHAL_HERO_URL}")` }}>
        <div className="dashboard-hero-copy">
          <span className="eyebrow">CIVICFIX AI · JAIPUR</span>
          <h1>Make Jaipur better,<br />one report at a time.</h1>
          <p>Your city. Your voice. Help identify and resolve local civic issues.</p>
          <div className="dashboard-hero-actions">
            <Link to="/submit" className="btn btn-primary"><PlusCircle size={17} /> Report an Issue <ArrowRight size={16} /></Link>
            <Link to="/map" className="btn btn-outline"><Map size={17} /> Explore Public Map</Link>
          </div>
          <div className="dashboard-highlights">
            <span><Zap size={15} /> Quick &amp; Easy</span>
            <span><CheckCircle2 size={15} /> Track Progress</span>
            <span><MapPin size={15} /> Near You</span>
            <span><Award size={15} /> Cleaner Jaipur</span>
          </div>
        </div>
        <div className="dashboard-hero-location"><MapPin size={14} /> Hawa Mahal, Jaipur</div>
      </section>

      <div className="dashboard-stats-4 civic-stat-cards">
        <Card className="civic-stat-card stat-active">
          <span className="stat-icon"><Clock size={21} /></span>
          <div><span>Active Reports</span><strong>{loading ? '—' : activeReports}</strong><small>Awaiting resolution</small></div>
        </Card>
        <Card className="civic-stat-card stat-resolved">
          <span className="stat-icon"><CheckCircle2 size={21} /></span>
          <div><span>Resolved Reports</span><strong>{loading ? '—' : resolvedReports}</strong><small>Successfully resolved</small></div>
        </Card>
        <Card className="civic-stat-card stat-total">
          <span className="stat-icon"><ListChecks size={21} /></span>
          <div><span>Total Reports</span><strong>{loading ? '—' : totalCount}</strong><small>Your submissions</small></div>
        </Card>
        <Card className="civic-stat-card stat-weather">
          <span className="stat-icon"><CloudSun size={21} /></span>
          <div><span>Jaipur Weather</span><strong>{weather ? `${weather.temp}°C` : '—'}</strong><small>{weather ? weather.condition : 'Live weather unavailable'}</small></div>
        </Card>
      </div>

      <div className="citizen-dashboard-content">
        <Card className="recent-reports-card">
          <div className="section-title-row">
            <div>
              <h2><ListChecks size={21} /> Recent Civic Reports</h2>
              <p>Latest issues you reported across Jaipur</p>
            </div>
            <Link to="/complaints" className="text-link">View all reports <ArrowRight size={15} /></Link>
          </div>
          {loading ? <Loader /> : complaints.length === 0 ? (
            <EmptyState title={t.noReportsYet} text={t.noReportsYetDesc} />
          ) : (
            <div className="recent-report-list">
              {complaints.slice(0, 4).map((item) => (
                <Link to={`/complaints/${item.id}`} className="recent-report-row" key={item.id}>
                  <span className="report-category-icon"><MapPin size={18} /></span>
                  <span className="report-row-title">
                    <b>{item.title}</b>
                    <small>{item.category?.replaceAll('_', ' ')} · {item.address || 'Jaipur'}</small>
                  </span>
                  <span className="report-row-date"><Clock size={14} /> {formatComplaintDateTime(item.createdAt)}</span>
                  <StatusBadge status={item.status} />
                </Link>
              ))}
            </div>
          )}
        </Card>

        <Card className="dashboard-map-card">
          <div className="section-title-row">
            <div>
              <h2><Map size={21} /> Your Report Map</h2>
              <p>Locations of your reported civic issues</p>
            </div>
            <Link to="/map" className="btn btn-outline btn-small">Open Map <ArrowRight size={14} /></Link>
          </div>
          <CivicMap center={JAIPUR_COORDINATES} zoom={12} height="270px" markers={mappedComplaints} showLocateMe={false} showTileNotice={false} />
        </Card>
      </div>
    </div>
  );
}

function MapPinIcon() {
  return (
    <svg width="64" height="64" viewBox="0 0 24 24" fill="none">
      <path d="M12 22s7-6.1 7-13A7 7 0 1 0 5 9c0 6.9 7 13 7 13Z" stroke="currentColor" strokeWidth="1.5"/>
      <circle cx="12" cy="9" r="2.5" stroke="currentColor" strokeWidth="1.5"/>
    </svg>
  );
}

export function SubmitPage() {
  const { t } = useLanguage();
  const navigate = useNavigate();
  const [title, setTitle] = useState('');
  const [description, setDescription] = useState('');
  const [category, setCategory] = useState('OTHER');
  const [severity, setSeverity] = useState('MEDIUM');
  const [address, setAddress] = useState('');
  const [position, setPosition] = useState<[number, number]>(JAIPUR_COORDINATES);
  const [files, setFiles] = useState<File[]>([]);
  const [prediction, setPrediction] = useState<any>(null);
  const [duplicateCheck, setDuplicateCheck] = useState<{
    hasPotentialDuplicates: boolean;
    warningMessage: string | null;
    suggestions: Array<{
      trackingNumber?: string;
      title: string;
      category: string;
      status: string;
      similarityScore: number;
      distanceMeters?: number | null;
      address?: string;
    }>;
  } | null>(null);
  const [checkingDuplicates, setCheckingDuplicates] = useState(false);
  const [busy, setBusy] = useState(false);
  const [locationNotice, setLocationNotice] = useState<string | null>(null);

  const predict = async () => {
    if (title.trim().length < 5 || description.trim().length < 15) return;
    try {
      const { data } = await api.post('/ai/predict', {
        title,
        description,
        latitude: position[0],
        longitude: position[1],
      });
      setPrediction(data.data);
      if (data.data?.confidence >= 0.65) {
        if (data.data.category) setCategory(data.data.category);
        if (data.data.severity) setSeverity(data.data.severity);
      }
    } catch {
      // Non-blocking AI fallback
    }
  };

  useEffect(() => {
    const timer = setTimeout(predict, 600);
    return () => clearTimeout(timer);
  }, [title, description]);

  useEffect(() => {
    if (title.trim().length < 5 || description.trim().length < 15) {
      setDuplicateCheck(null);
      return;
    }
    const timer = setTimeout(async () => {
      setCheckingDuplicates(true);
      try {
        const { data } = await api.post('/complaints/check-duplicates', {
          title: title.trim(),
          description: description.trim(),
          category,
          latitude: position[0],
          longitude: position[1],
        });
        setDuplicateCheck(data.data || null);
      } catch {
        // Non-blocking advisory check
      } finally {
        setCheckingDuplicates(false);
      }
    }, 700);
    return () => clearTimeout(timer);
  }, [title, description, category, position]);

  const handleLocationSelect = (coords: [number, number]) => {
    setPosition(coords);
    setLocationNotice(`${t.selectedCoords}: ${coords[0].toFixed(5)}, ${coords[1].toFixed(5)}`);
  };

  const handleLocateSuccess = (coords: [number, number], resolvedAddress?: string) => {
    setPosition(coords);
    setLocationNotice(`${t.gpsSuccess}: ${coords[0].toFixed(5)}, ${coords[1].toFixed(5)}`);
    // Only set address if user hasn't typed a custom one
    if (resolvedAddress && !address.trim()) {
      setAddress(resolvedAddress);
    }
  };

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (!title.trim() || description.trim().length < 15) {
      return toast.error('Please provide a descriptive title and at least 15 characters description');
    }
    setBusy(true);
    try {
      const form = new FormData();
      form.append('title', title.trim());
      form.append('description', description.trim());
      form.append('category', category);
      form.append('severity', severity);
      form.append('latitude', String(position[0]));
      form.append('longitude', String(position[1]));
      form.append('address', address.trim());
      files.forEach((file) => form.append('images', file));

      const { data } = await api.post('/complaints', form);
      const trackingNumber = data.data?.trackingNumber;
      const priority = data.data?.priority;
      toast.success(
        `Complaint #${trackingNumber} created successfully${priority?.level ? ` · ${priority.level} priority (${priority.score}/100)` : ''}`
      );
      if (data.data?.duplicateWarning?.hasPotentialDuplicates) {
        toast(
          data.data.duplicateWarning.warningMessage ||
            'Similar complaint(s) were detected nearby and flagged for admin review.',
          { duration: 5000 }
        );
      }
      navigate(`/complaints/${data.data.id || data.data._id}`);
    } catch (error: any) {
      toast.error(error.response?.data?.error?.message || 'Could not submit complaint');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="container report-page">
      <div className="report-heading">
        <div className="report-heading-icon"><Send size={24} /></div>
        <div>
          <span className="eyebrow">CITIZEN REPORTING · JAIPUR</span>
          <h1>{t.reportHeading}</h1>
          <p>Help us understand what’s happening in your neighbourhood.</p>
        </div>
      </div>
      <div className="report-stepper" aria-label="Report steps">
        <span className="step-active"><b>01</b> Describe issue</span>
        <i />
        <span><b>02</b> Location</span>
        <i />
        <span><b>03</b> Evidence</span>
      </div>
      <form className="complaint-form report-form-grid" onSubmit={submit}>
        <div className="report-form-main">
        <Card>
          <h2><FileText size={20} /> {t.issueDetails}</h2>
          <label>
            {t.titleLabel}
            <input
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              placeholder={t.titlePlaceholder}
              required
            />
          </label>
          <label>
            {t.descLabel}
            <textarea
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              placeholder={t.descPlaceholder}
              required
              minLength={15}
            />
          </label>
          {prediction && (
            <div className="ai-suggestion">
              <b>{t.aiSuggestion}</b>
              <span>{prediction.category?.replaceAll('_', ' ')}</span>
              <span>Severity: {prediction.severity}</span>
              <small>{Math.round((prediction.confidence || 0) * 100)}% {t.confidence}</small>
            </div>
          )}
          <div className="form-grid">
            <label>
              {t.categoryLabel}
              <select value={category} onChange={(e) => setCategory(e.target.value)}>
                {['GARBAGE', 'ROAD_DAMAGE', 'STREETLIGHT', 'WATER_LEAKAGE', 'DRAINAGE', 'OTHER'].map((v) => (
                  <option key={v} value={v}>{v.replaceAll('_', ' ')}</option>
                ))}
              </select>
            </label>
            <label>
              {t.severityLabel}
              <select value={severity} onChange={(e) => setSeverity(e.target.value)}>
                {['LOW', 'MEDIUM', 'HIGH', 'CRITICAL'].map((v) => (
                  <option key={v} value={v}>{v}</option>
                ))}
              </select>
            </label>
          </div>
        </Card>

        <Card>
          <h2><MapPin size={20} /> {t.locationSection}</h2>
          <label>
            {t.addressLabel}
            <input
              value={address}
              onChange={(e) => setAddress(e.target.value)}
              placeholder={t.addressPlaceholder}
            />
          </label>

          {locationNotice && (
            <div style={{ fontSize: '12px', color: '#0f766e', background: '#edf8f6', padding: '8px 12px', borderRadius: '6px', marginBottom: '10px' }}>
              {locationNotice}
            </div>
          )}

          <CivicMap
            selectable={true}
            selectedPosition={position}
            onLocationSelect={handleLocationSelect}
            onLocateSuccess={handleLocateSuccess}
            height="400px"
            zoom={13}
            showTileNotice={false}
          />
          <small style={{ color: '#64748b', display: 'block', marginTop: '6px', fontSize: '12px' }}>
            {t.mapTip}
          </small>
        </Card>

        <Card>
          <h2><Camera size={20} /> {t.photosSection}</h2>
          <label className="upload-box">
            <Camera size={28} />
            <b>{t.choosePhotos}</b>
            <span>{t.photoFormats}</span>
            <input
              type="file"
              accept="image/jpeg,image/png,image/webp"
              multiple
              onChange={(e) => setFiles(Array.from(e.target.files || []).slice(0, 3))}
            />
          </label>
          <div className="photo-preview">
            {files.map((file) => (
              <img key={file.name} src={URL.createObjectURL(file)} alt="Preview" />
            ))}
          </div>
        </Card>

        {checkingDuplicates && (
          <div className="muted" style={{ fontSize: '13px', marginBottom: '12px' }}>
            Checking for similar nearby complaints...
          </div>
        )}

        {duplicateCheck?.hasPotentialDuplicates && duplicateCheck.suggestions.length > 0 && (
          <Card>
            <div style={{ display: 'flex', alignItems: 'flex-start', gap: '10px', marginBottom: '10px' }}>
              <AlertTriangle size={20} style={{ color: '#d97706', flexShrink: 0, marginTop: '2px' }} />
              <div>
                <h3 style={{ margin: 0, fontSize: '15px', color: '#92400e' }}>
                  Potential Duplicate Complaints Detected
                </h3>
                <p className="muted" style={{ margin: '4px 0 0', fontSize: '13px' }}>
                  {duplicateCheck.warningMessage ||
                    'Similar complaints already exist nearby. You may still submit if this is a separate or ongoing issue.'}
                </p>
              </div>
            </div>
            <div style={{ display: 'grid', gap: '8px' }}>
              {duplicateCheck.suggestions.map((s, idx) => (
                <div
                  key={`${s.trackingNumber || idx}`}
                  style={{
                    padding: '10px 12px',
                    borderRadius: '8px',
                    border: '1px solid #fde68a',
                    background: '#fffbeb',
                    fontSize: '13px',
                  }}
                >
                  <div style={{ display: 'flex', justifyContent: 'space-between', gap: '8px', flexWrap: 'wrap' }}>
                    <strong>{s.title}</strong>
                    <span className="muted">
                      {Math.round((s.similarityScore || 0) * 100)}% match
                      {typeof s.distanceMeters === 'number' ? ` · ${Math.round(s.distanceMeters)}m away` : ''}
                    </span>
                  </div>
                  <div className="muted" style={{ marginTop: '4px', fontSize: '12px' }}>
                    {s.trackingNumber ? `#${s.trackingNumber} · ` : ''}
                    {s.category} · {s.status}
                    {s.address ? ` · ${s.address}` : ''}
                  </div>
                </div>
              ))}
            </div>
          </Card>
        )}
        </div>

        <aside className="report-guidance">
          <Card className="report-matters">
            <h2>Your report matters</h2>
            <p>A clear report helps the concerned department understand and investigate the problem.</p>
            <ListChecks size={64} />
          </Card>
          <Card className="report-howto">
            <h2><ListChecks size={20} /> How it works</h2>
            <ol>
              <li><b>Submit your report</b><span>Describe the issue and its location.</span></li>
              <li><b>Report gets reviewed</b><span>Your report is assigned to the relevant department for action.</span></li>
              <li><b>Track progress</b><span>Follow status and updates in My Complaints.</span></li>
            </ol>
          </Card>
          <Card className="report-tip">
            <h2><Zap size={20} /> Reporting tip</h2>
            <p>Include a nearby landmark and a clear description. Add a photo for faster resolution.</p>
          </Card>
        </aside>

        <button className="btn btn-primary submit-button report-submit" disabled={busy}>
          <Send size={17} /> {busy ? t.submitting : t.submitComplaint}
        </button>
      </form>
    </div>
  );
}

export function ComplaintsPage() {
  const { t } = useLanguage();
  const [items, setItems] = useState<any[]>([]);
  const [loading, setLoading] = useState(true);
  const [search, setSearch] = useState('');

  useEffect(() => {
    setLoading(true);
    api.get('/complaints/citizen/me', { params: { search, limit: 50 } })
      .then(({ data }) => setItems(data.data || []))
      .catch(() => setItems([]))
      .finally(() => setLoading(false));
  }, [search]);

  return (
    <div className="container">
      <div className="page-heading">
        <div>
          <span className="eyebrow">{t.myComplaintsTitle}</span>
          <h1>{t.myComplaintsHeading}</h1>
        </div>
        <Link to="/submit" className="btn btn-primary">
          <PlusCircle size={16} /> {t.newComplaintBtn}
        </Link>
      </div>
      <Card className="toolbar">
        <Search size={18} />
        <input
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          placeholder={t.searchComplaints}
        />
      </Card>
      {loading ? (
        <Loader />
      ) : items.length === 0 ? (
        <EmptyState title={t.noComplaintsFound} text={t.noComplaintsFoundDesc} />
      ) : (
        <div className="table-card">
          <table>
            <thead>
              <tr>
                <th>{t.tracking}</th>
                <th>{t.issue}</th>
                <th>{t.category}</th>
                <th>{t.status}</th>
                <th>{t.updated}</th>
              </tr>
            </thead>
            <tbody>
              {items.map((item) => (
                <tr key={item.id}>
                  <td>
                    <Link to={`/complaints/${item.id}`} style={{ fontWeight: 800 }}>
                      {item.trackingNumber}
                    </Link>
                  </td>
                  <td>{item.title}</td>
                  <td>{item.category?.replaceAll('_', ' ')}</td>
                  <td><StatusBadge status={item.status} /></td>
                  <td>{formatComplaintDateTime(item.updatedAt || item.createdAt)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}

export function PublicMapPage() {
  const { t } = useLanguage();
  const [items, setItems] = useState<any[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [search, setSearch] = useState('');
  const [statusFilter, setStatusFilter] = useState('');
  const [categoryFilter, setCategoryFilter] = useState('');

  useEffect(() => {
    setLoading(true);
    setLoadError(null);
    api.get('/complaints/citizen/me', { params: { limit: 100 } })
      .then(({ data }) => setItems(data.data || []))
      .catch((err) => {
        setLoadError(err.response?.data?.error?.message || 'Failed to load complaints');
        setItems([]);
      })
      .finally(() => setLoading(false));
  }, []);

  const filteredItems = items.filter((item) => {
    const hasCoords = typeof item.latitude === 'number' && typeof item.longitude === 'number';
    if (!hasCoords) return false;

    if (categoryFilter && item.category !== categoryFilter) return false;

    if (statusFilter === 'SUBMITTED' && !['SUBMITTED', 'AI_PROCESSED', 'PENDING_REVIEW'].includes(item.status)) {
      return false;
    }
    if (statusFilter === 'IN_PROGRESS' && !['ASSIGNED', 'IN_PROGRESS'].includes(item.status)) {
      return false;
    }
    if (statusFilter === 'RESOLVED' && !['RESOLVED', 'VERIFIED'].includes(item.status)) {
      return false;
    }

    if (search.trim()) {
      const q = search.trim().toLowerCase();
      const matchTitle = item.title?.toLowerCase().includes(q);
      const matchAddress = item.address?.toLowerCase().includes(q);
      const matchTracking = item.trackingNumber?.toLowerCase().includes(q);
      if (!matchTitle && !matchAddress && !matchTracking) return false;
    }

    return true;
  });

  return (
    <div className="container">
      <div className="page-heading">
        <div>
          <span className="eyebrow">{t.publicMapEyebrow}</span>
          <h1>Public Civic Map</h1>
          <p style={{ margin: '4px 0 0', fontSize: '14px', color: '#64748b' }}>
            Explore reported civic issues across Jaipur
          </p>
        </div>
        <div
          style={{
            display: 'inline-flex',
            alignItems: 'center',
            gap: '6px',
            background: '#edf8f6',
            color: '#0f766e',
            border: '1px solid #99f6e4',
            padding: '7px 14px',
            borderRadius: '20px',
            fontSize: '13px',
            fontWeight: 700,
          }}
        >
          <MapPin size={14} />
          <span>Jaipur, Rajasthan</span>
        </div>
      </div>

      <Card className="toolbar authority-toolbar" style={{ marginBottom: '16px' }}>
        <Search size={18} />
        <input
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          placeholder="Search by area, landmark, or issue title"
        />
        <select value={statusFilter} onChange={(e) => setStatusFilter(e.target.value)}>
          <option value="">All statuses</option>
          <option value="SUBMITTED">Submitted</option>
          <option value="IN_PROGRESS">In Progress</option>
          <option value="RESOLVED">Resolved</option>
        </select>
        <select value={categoryFilter} onChange={(e) => setCategoryFilter(e.target.value)}>
          <option value="">{t.allCategories}</option>
          {['GARBAGE', 'ROAD_DAMAGE', 'STREETLIGHT', 'WATER_LEAKAGE', 'DRAINAGE', 'OTHER'].map((v) => (
            <option key={v} value={v}>{v.replaceAll('_', ' ')}</option>
          ))}
        </select>
      </Card>

      {loadError && (
        <div style={{ color: '#991b1b', background: '#fee2e2', padding: '12px 16px', borderRadius: '8px', marginBottom: '16px' }}>
          {loadError}
        </div>
      )}

      {loading ? (
        <Loader />
      ) : (
        <Card className="map-card">
          <CivicMap
            center={JAIPUR_COORDINATES}
            zoom={12}
            height="560px"
            markers={filteredItems}
            showLocateMe={true}
          />
        </Card>
      )}

      {!loading && filteredItems.length === 0 && !loadError && (
        <div style={{ marginTop: '16px' }}>
          <EmptyState
            title={t.noComplaintsFound}
            text={t.noComplaintsFoundDesc}
          />
        </div>
      )}
    </div>
  );
}
