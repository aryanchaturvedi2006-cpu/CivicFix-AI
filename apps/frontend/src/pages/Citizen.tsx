import { FormEvent, useEffect, useState } from 'react';
import { MapContainer, TileLayer, Marker, useMapEvents } from 'react-leaflet';
import L from 'leaflet';
import toast from 'react-hot-toast';
import { Camera, Crosshair, Send, Search } from 'lucide-react';
import { api } from '../lib/api';
import { Card, EmptyState, Loader, StatusBadge } from '../components/UI';
import { Link } from 'react-router-dom';

const defaultIcon = L.icon({
  iconUrl: 'https://unpkg.com/leaflet@1.9.4/dist/images/marker-icon.png',
  iconRetinaUrl: 'https://unpkg.com/leaflet@1.9.4/dist/images/marker-icon-2x.png',
  shadowUrl: 'https://unpkg.com/leaflet@1.9.4/dist/images/marker-shadow.png',
  iconSize: [25, 41], iconAnchor: [12, 41],
});

function LocationPicker({ position, setPosition }: { position: [number, number]; setPosition: (p: [number, number]) => void }) {
  useMapEvents({ click(event) { setPosition([event.latlng.lat, event.latlng.lng]); } });
  return <Marker position={position} icon={defaultIcon} />;
}

export function HomePage() {
  const [stats, setStats] = useState<any>(null);
  useEffect(() => { api.get('/analytics/overview').catch(() => undefined).then((r) => r && setStats(r.data.data)); }, []);
  return <div className="container">
    <section className="hero">
      <div><span className="eyebrow">CivicFix AI</span><h1>Report local issues.<br /><em>Build better cities.</em></h1><p>Pin a location, add a photo, and let AI route your complaint to the right municipal team.</p>
      <Link to="/submit" className="btn btn-primary">Report an issue</Link></div>
      <div className="hero-visual"><div className="pulse-ring"><MapPinIcon /></div><div className="city-card"><b>{stats?.totalComplaints ?? 0}</b><span>complaints tracked</span></div></div>
    </section>
    <div className="metric-grid">
      <Card><span>Resolved</span><strong>{stats?.resolvedComplaints ?? '—'}</strong><small>Across all wards</small></Card>
      <Card><span>Resolution rate</span><strong>{stats?.resolutionRate ? `${stats.resolutionRate}%` : '—'}</strong><small>Current reporting period</small></Card>
      <Card><span>Overdue</span><strong>{stats?.overdueComplaints ?? '—'}</strong><small>Needs attention</small></Card>
    </div>
  </div>;
}

function MapPinIcon() {
  return <svg width="64" height="64" viewBox="0 0 24 24" fill="none"><path d="M12 22s7-6.1 7-13A7 7 0 1 0 5 9c0 6.9 7 13 7 13Z" stroke="currentColor" strokeWidth="1.5"/><circle cx="12" cy="9" r="2.5" stroke="currentColor" strokeWidth="1.5"/></svg>;
}

export function SubmitPage() {
  const [title, setTitle] = useState('');
  const [description, setDescription] = useState('');
  const [category, setCategory] = useState('OTHER');
  const [severity, setSeverity] = useState('MEDIUM');
  const [address, setAddress] = useState('');
  const [position, setPosition] = useState<[number, number]>([28.6139, 77.209]);
  const [files, setFiles] = useState<File[]>([]);
  const [prediction, setPrediction] = useState<any>(null);
  const [busy, setBusy] = useState(false);

  const predict = async () => {
    if (title.length < 5 || description.length < 15) return;
    try {
      const { data } = await api.post('/ai/predict', { title, description, latitude: position[0], longitude: position[1] });
      setPrediction(data.data);
      if (data.data.confidence >= 0.65) {
        setCategory(data.data.category); setSeverity(data.data.severity);
      }
    } catch { /* Submission remains available if AI is unavailable. */ }
  };

  useEffect(() => {
    const timer = setTimeout(predict, 600);
    return () => clearTimeout(timer);
  }, [title, description]);

  const locate = () => navigator.geolocation?.getCurrentPosition(
    (result) => setPosition([result.coords.latitude, result.coords.longitude]),
    () => toast.error('Location permission denied')
  );

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (!title.trim() || description.trim().length < 15) return toast.error('Add a clear title and detailed description');
    setBusy(true);
    try {
      const form = new FormData();
      form.append('title', title); form.append('description', description); form.append('category', category);
      form.append('latitude', String(position[0])); form.append('longitude', String(position[1]));
      form.append('address', address);
      files.forEach((file) => form.append('images', file));
      const { data } = await api.post('/complaints', form);
      toast.success(`Complaint created: ${data.data.trackingNumber}`);
      setTitle(''); setDescription('');
    } catch (error: any) {
      toast.error(error.response?.data?.error?.message || 'Could not submit complaint');
    } finally { setBusy(false); }
  };

  return <div className="container narrow">
    <div className="page-heading"><div><span className="eyebrow">Citizen reporting</span><h1>Report an issue</h1></div></div>
    <form className="complaint-form" onSubmit={submit}>
      <Card>
        <h2>Issue details</h2>
        <label>Title<input value={title} onChange={(e) => setTitle(e.target.value)} placeholder="e.g. Large pothole near market" required /></label>
        <label>Description<textarea value={description} onChange={(e) => setDescription(e.target.value)} placeholder="Describe the issue, nearby landmark, and urgency..." required minLength={15} /></label>
        {prediction && <div className="ai-suggestion"><b>AI suggestion</b><span>{prediction.category?.replaceAll('_', ' ')}</span><span>Severity: {prediction.severity}</span><small>{Math.round(prediction.confidence * 100)}% confidence</small></div>}
        <div className="form-grid">
          <label>Category<select value={category} onChange={(e) => setCategory(e.target.value)}>
            {['GARBAGE','ROAD_DAMAGE','STREETLIGHT','WATER_LEAKAGE','DRAINAGE','OTHER'].map((v) => <option key={v} value={v}>{v.replaceAll('_',' ')}</option>)}
          </select></label>
          <label>Severity<select value={severity} onChange={(e) => setSeverity(e.target.value)}>
            {['LOW','MEDIUM','HIGH','CRITICAL'].map((v) => <option key={v}>{v}</option>)}
          </select></label>
        </div>
      </Card>
      <Card>
        <h2>Location</h2>
        <label>Address<input value={address} onChange={(e) => setAddress(e.target.value)} placeholder="Area or landmark" /></label>
        <button type="button" className="btn btn-outline locate" onClick={locate}><Crosshair size={17}/> Use my location</button>
        <div className="map-wrap"><MapContainer center={position} zoom={13} scrollWheelZoom><TileLayer attribution="&copy; OpenStreetMap" url="https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png" /><LocationPicker position={position} setPosition={setPosition} /></MapContainer></div>
      </Card>
      <Card>
        <h2>Photos</h2>
        <label className="upload-box"><Camera size={28}/><b>Choose photos</b><span>JPEG, PNG or WebP · up to 3 files</span><input type="file" accept="image/jpeg,image/png,image/webp" multiple onChange={(e) => setFiles(Array.from(e.target.files || []).slice(0,3))}/></label>
        <div className="photo-preview">{files.map((file) => <img key={file.name} src={URL.createObjectURL(file)} alt="Preview" />)}</div>
      </Card>
      <button className="btn btn-primary btn-wide submit-button" disabled={busy}><Send size={17}/>{busy ? 'Submitting...' : 'Submit complaint'}</button>
    </form>
  </div>;
}

export function ComplaintsPage() {
  const [items, setItems] = useState<any[]>([]);
  const [loading, setLoading] = useState(true);
  const [search, setSearch] = useState('');
  useEffect(() => {
    api.get('/complaints/citizen/me', { params: { search, limit: 50 } }).then(({ data }) => setItems(data.data || [])).finally(() => setLoading(false));
  }, [search]);
  return <div className="container">
    <div className="page-heading"><div><span className="eyebrow">Citizen account</span><h1>My complaints</h1></div><Link to="/submit" className="btn btn-primary">New complaint</Link></div>
    <Card className="toolbar"><Search size={18}/><input value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Search by title or tracking number" /></Card>
    {loading ? <Loader/> : items.length === 0 ? <EmptyState title="No complaints found" text="New reports you submit will appear here."/> :
      <div className="table-card"><table><thead><tr><th>Tracking</th><th>Issue</th><th>Category</th><th>Status</th><th>Updated</th></tr></thead><tbody>{items.map((item) => <tr key={item.id}><td><Link to={`/complaints/${item.id}`}>{item.trackingNumber}</Link></td><td>{item.title}</td><td>{item.category?.replaceAll('_',' ')}</td><td><StatusBadge status={item.status}/></td><td>{new Date(item.updatedAt).toLocaleDateString()}</td></tr>)}</tbody></table></div>}
  </div>;
}

export function PublicMapPage() {
  const [items, setItems] = useState<any[]>([]);
  useEffect(() => { api.get('/complaints/citizen/me', { params: { limit: 100 } }).then(({ data }) => setItems(data.data || [])).catch(() => setItems([])); }, []);
  return <div className="container"><div className="page-heading"><div><span className="eyebrow">Community view</span><h1>Nearby complaints</h1></div></div>
    <Card className="map-card"><MapContainer center={[28.6139,77.209]} zoom={12} style={{height:'70vh'}}><TileLayer attribution="&copy; OpenStreetMap" url="https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png"/>{items.map((item) => item.latitude && <Marker key={item.id} position={[item.latitude,item.longitude]} icon={defaultIcon}/>)}</MapContainer></Card>
  </div>;
}
