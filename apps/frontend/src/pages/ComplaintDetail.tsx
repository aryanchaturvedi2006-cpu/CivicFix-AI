import { useEffect, useState } from 'react';
import { useParams } from 'react-router-dom';
import toast from 'react-hot-toast';
import { MapPin, ThumbsUp } from 'lucide-react';
import { api } from '../lib/api';
import { Card, Loader, StatusBadge } from '../components/UI';
import { useAuth } from '../context/AuthContext';

export default function ComplaintDetail() {
  const { id } = useParams();
  const [item, setItem] = useState<any>(null);
  const [loading, setLoading] = useState(true);
  const [workers,setWorkers]=useState<any[]>([]);
  const [workerId,setWorkerId]=useState('');
  const [status,setStatus]=useState('');
  const [comment,setComment]=useState('');
  const { user }=useAuth();
  useEffect(() => {
    api.get(`/complaints/${id}`).then(({ data }) => setItem(data.data)).finally(() => setLoading(false));
    if (user?.departmentId) {
      api.get(`/departments/${user.departmentId}/workers`).then(({data})=>setWorkers(data.data||[])).catch(()=>setWorkers([]));
    }
  }, [id]);
  const upvote = async () => {
    try {
      const { data } = await api.post(`/complaints/${id}/upvote`);
      setItem(data.data);
      toast.success('Upvote recorded');
    } catch (error: any) { toast.error(error.response?.data?.error?.message || 'Could not upvote'); }
  };
  const assignWorker=async()=>{
    if(!workerId)return toast.error('Select a worker');
    try{
      await api.post(`/complaints/${id}/assign`,{workerId,notes:comment||undefined});
      toast.success('Worker assigned');
    }catch(error:any){toast.error(error.response?.data?.error?.message||'Could not assign worker');}
  };
  const changeStatus=async()=>{
    if(!status)return toast.error('Select a status');
    try{
      await api.patch(`/complaints/${id}/status`,{status,comment});
      toast.success('Status updated');
    }catch(error:any){toast.error(error.response?.data?.error?.message||'Could not update status');}
  };
  if (loading) return <Loader />;
  if (!item) return <div className="container"><Card>Complaint not found.</Card></div>;

  const initials = item.media?.filter((m: any) => m.mediaType === 'INITIAL');
  const resolutions = item.media?.filter((m: any) => m.mediaType === 'RESOLUTION' || m.mediaType === 'AFTER');
  return <div className="container">
    <div className="detail-head"><div><span className="eyebrow">{item.trackingNumber}</span><h1>{item.title}</h1><div className="detail-meta"><StatusBadge status={item.status}/><span>{item.category?.replaceAll('_',' ')}</span><span>{item.severity}</span></div></div><button className="btn btn-outline" onClick={upvote}><ThumbsUp size={16}/> {item.upvoteCount ?? 0} Upvote</button></div>
    <div className="detail-grid">
      <Card><h2>Complaint details</h2><p>{item.description}</p><div className="location-line"><MapPin size={17}/>{item.address || `${item.latitude}, ${item.longitude}`}</div>
        {item.suggestedCategory && <div className="ai-suggestion"><b>AI assisted</b><span>{item.suggestedCategory.replaceAll('_',' ')}</span><span>{item.suggestedSeverity}</span><small>{Math.round((item.ai?.confidence || 0)*100)}% confidence</small></div>}
      </Card>
      <Card><h2>Status timeline</h2><div className="timeline">{(item.statusHistory || []).map((event: any, index: number) => <div key={event.id || index}><i/><div><b>{event.toStatus.replaceAll('_',' ')}</b><span>{new Date(event.createdAt).toLocaleString()}</span>{event.comment && <p>{event.comment}</p>}</div></div>)}</div></Card>
    </div>
    <Card><h2>Before & after photos</h2><div className="photo-columns"><div><h3>Before</h3>{initials?.length ? <div className="detail-photos">{initials.map((m: any) => <img key={m.id} src={m.url} alt="Before" />)}</div> : <p className="muted">No initial photos.</p>}</div><div><h3>After / proof</h3>{resolutions?.length ? <div className="detail-photos">{resolutions.map((m: any) => <img key={m.id} src={m.url} alt="After" />)}</div> : <p className="muted">No resolution proof yet.</p>}</div></div></Card>
    {(user?.role==='AUTHORITY'||user?.role==='ADMIN')&&<Card><h2>Authority actions</h2><div className="form-grid">
      <label>Assign worker<select value={workerId} onChange={(e)=>setWorkerId(e.target.value)}><option value="">Select worker</option>{workers.map((worker)=><option key={worker.id} value={worker.id}>{worker.fullName}</option>)}</select></label>
      <label>Status<select value={status} onChange={(e)=>setStatus(e.target.value)}><option value="">Select status</option>{['PENDING_REVIEW','ASSIGNED','IN_PROGRESS','RESOLVED','VERIFIED','REJECTED'].map((value)=><option key={value}>{value}</option>)}</select></label>
    </div><label>Internal notes<textarea value={comment} onChange={(e)=>setComment(e.target.value)} placeholder="Assignment or status note"/></label><div className="task-actions"><button className="btn btn-outline" onClick={assignWorker}>Assign worker</button><button className="btn btn-primary" onClick={changeStatus}>Change status</button></div></Card>}
  </div>;
}
