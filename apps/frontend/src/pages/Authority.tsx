import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { MapContainer, TileLayer, Marker, Circle } from 'react-leaflet';
import L from 'leaflet';
import { BarChart, Bar, XAxis, YAxis, Tooltip, ResponsiveContainer, PieChart, Pie, Cell, LineChart, Line } from 'recharts';
import toast from 'react-hot-toast';
import { Search, SlidersHorizontal, ExternalLink } from 'lucide-react';
import { api } from '../lib/api';
import { Card, EmptyState, Loader, StatusBadge, Modal } from '../components/UI';

const colors = ['#0f766e','#f59e0b','#3b82f6','#ef4444','#8b5cf6','#64748b'];
const icon = L.icon({ iconUrl:'https://unpkg.com/leaflet@1.9.4/dist/images/marker-icon.png', shadowUrl:'https://unpkg.com/leaflet@1.9.4/dist/images/marker-shadow.png', iconSize:[25,41], iconAnchor:[12,41] });

export function AuthorityDashboard() {
  const [items,setItems]=useState<any[]>([]);
  const [overview,setOverview]=useState<any>(null);
  const [search,setSearch]=useState('');
  const [status,setStatus]=useState('');
  const [category,setCategory]=useState('');
  const [loading,setLoading]=useState(true);
  useEffect(()=>{ Promise.all([
    api.get('/complaints',{params:{limit:50,search,status,category}}),
    api.get('/analytics/overview')
  ]).then(([c,o])=>{setItems(c.data.data||[]);setOverview(o.data.data||null);}).catch(()=>toast.error('Could not load authority data')).finally(()=>setLoading(false)); },[search,status,category]);
  return <div className="container">
    <div className="page-heading"><div><span className="eyebrow">Authority operations</span><h1>Complaint control center</h1></div><Link to="/authority/analytics" className="btn btn-outline">Open analytics</Link></div>
    <div className="metric-grid authority-metrics">
      <Card><span>Total complaints</span><strong>{overview?.totalComplaints ?? '—'}</strong></Card><Card><span>In progress</span><strong>{overview?.inProgressComplaints ?? '—'}</strong></Card><Card><span>Resolved</span><strong>{overview?.resolvedComplaints ?? '—'}</strong></Card><Card className="alert-card"><span>Overdue / escalated</span><strong>{overview?.overdueComplaints ?? '—'}</strong></Card>
    </div>
    <Card className="toolbar authority-toolbar"><Search size={18}/><input value={search} onChange={(e)=>setSearch(e.target.value)} placeholder="Search complaints"/><SlidersHorizontal size={18}/><select value={status} onChange={(e)=>setStatus(e.target.value)}><option value="">All statuses</option>{['SUBMITTED','AI_PROCESSED','PENDING_REVIEW','ASSIGNED','IN_PROGRESS','RESOLVED','VERIFIED','REJECTED'].map(v=> <option key={v}>{v}</option>)}</select><select value={category} onChange={(e)=>setCategory(e.target.value)}><option value="">All categories</option>{['GARBAGE','ROAD_DAMAGE','STREETLIGHT','WATER_LEAKAGE','DRAINAGE','OTHER'].map(v=> <option key={v}>{v}</option>)}</select></Card>
    {loading?<Loader/>:!items.length?<EmptyState title="No complaints found" text="Try changing your filters."/>:<div className="table-card"><table><thead><tr><th>Tracking</th><th>Issue</th><th>Ward</th><th>Priority</th><th>Status</th><th></th></tr></thead><tbody>{items.map((item)=><tr key={item.id} className={item.isEscalated?'escalated-row':''}><td><b>{item.trackingNumber}</b></td><td>{item.title}</td><td>{item.wardNumber||'—'}</td><td><b>{item.priorityScore??'—'}</b></td><td><StatusBadge status={item.status}/></td><td><Link className="row-link" to={`/complaints/${item.id}`}><ExternalLink size={16}/></Link></td></tr>)}</tbody></table></div>}
  </div>;
}

export function AuthorityMap() {
  const [items,setItems]=useState<any[]>([]);
  useEffect(()=>{api.get('/complaints',{params:{limit:200}}).then(({data})=>setItems(data.data||[])).catch(()=>setItems([]));},[]);
  return <div className="container"><div className="page-heading"><div><span className="eyebrow">Spatial intelligence</span><h1>Complaint map</h1></div></div><Card className="map-card"><MapContainer center={[28.6139,77.209]} zoom={11} style={{height:'72vh'}}><TileLayer attribution="&copy; OpenStreetMap" url="https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png"/>{items.map((item)=><div key={item.id}>{item.latitude&&<><Marker position={[item.latitude,item.longitude]} icon={icon}/><Circle center={[item.latitude,item.longitude]} radius={180} pathOptions={{color:item.slaBreached?'#ef4444':'#f59e0b',fillOpacity:.12}}/></>}</div>)}</MapContainer></Card></div>;
}

export function AuthorityAnalytics() {
  const [categories,setCategories]=useState<any[]>([]);
  const [sla,setSla]=useState<any>(null);
  const [trends,setTrends]=useState<any>(null);
  useEffect(()=>{Promise.all([api.get('/analytics/categories'),api.get('/analytics/sla'),api.get('/analytics/resolution-trends')]).then(([c,s,t])=>{setCategories(c.data.data||[]);setSla(s.data.data);setTrends(t.data.data);}).catch(()=>toast.error('Analytics unavailable'));},[]);
  const categoryData=categories.map((x)=>({name:x.category.replaceAll('_',' '),value:x.total}));
  const statusData=categories.map((x)=>({name:x.category.replaceAll('_',' '),pending:x.pending,resolved:x.resolved}));
  const trendData=(trends?.trends||[]);
  return <div className="container"><div className="page-heading"><div><span className="eyebrow">Management insight</span><h1>Analytics</h1></div></div>
    <div className="metric-grid"><Card><span>SLA compliance</span><strong>{sla?.complianceRate??'—'}%</strong></Card><Card><span>Breached</span><strong>{sla?.breached??'—'}</strong></Card><Card><span>Avg resolution</span><strong>{trends?.avgResolutionTimeHours??'—'}h</strong></Card></div>
    <div className="chart-grid"><Card><h2>Category mix</h2><ResponsiveContainer width="100%" height={280}><PieChart><Pie data={categoryData} dataKey="value" nameKey="name" outerRadius={90}>{categoryData.map((_,i)=><Cell key={i} fill={colors[i%colors.length]}/>)}</Pie><Tooltip/></PieChart></ResponsiveContainer></Card><Card><h2>Status by category</h2><ResponsiveContainer width="100%" height={280}><BarChart data={statusData}><XAxis dataKey="name" hide/><YAxis/><Tooltip/><Bar dataKey="pending" fill="#f59e0b"/><Bar dataKey="resolved" fill="#0f766e"/></BarChart></ResponsiveContainer></Card><Card className="wide-chart"><h2>Monthly resolution trend</h2><ResponsiveContainer width="100%" height={280}><LineChart data={trendData}><XAxis dataKey="date"/><YAxis/><Tooltip/><Line type="monotone" dataKey="resolvedCount" stroke="#0f766e" strokeWidth={3}/></LineChart></ResponsiveContainer></Card></div>
  </div>;
}
