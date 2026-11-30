import { useEffect, useState, FormEvent } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import toast from 'react-hot-toast';
import { Camera, Navigation, RefreshCw } from 'lucide-react';
import { api } from '../lib/api';
import { Card, EmptyState, Loader, StatusBadge } from '../components/UI';

export function WorkerTasks() {
  const [items,setItems]=useState<any[]>([]);
  const [loading,setLoading]=useState(true);
  useEffect(()=>{api.get('/worker/tasks',{params:{limit:50}}).then(({data})=>setItems(data.data||[])).finally(()=>setLoading(false));},[]);
  return <div className="container"><div className="page-heading"><div><span className="eyebrow">Field operations</span><h1>Assigned tasks</h1></div></div>
    {loading?<Loader/>:!items.length?<EmptyState title="No assigned tasks" text="Completed assignments will be removed from this queue."/>:<div className="task-grid">{items.map((item)=><WorkerTaskCard key={item.id} item={item}/>)}</div>}
  </div>;
}

function WorkerTaskCard({item}:{item:any}) {
  const navigate=useNavigate();
  return <Card className="task-card"><div className="task-head"><StatusBadge status={item.status}/><b>Priority {item.priorityScore ?? '—'}</b></div><h2>{item.title}</h2><p>{item.address||`${item.latitude}, ${item.longitude}`}</p><div className="task-meta"><span>{item.category?.replaceAll('_',' ')}</span><span>{item.severity}</span></div><div className="task-actions"><a className="btn btn-outline" target="_blank" rel="noreferrer" href={`https://www.google.com/maps/dir/?api=1&destination=${item.latitude},${item.longitude}`}><Navigation size={16}/> Navigate</a><button className="btn btn-primary" onClick={()=>navigate(`/worker/tasks/${item.id}`)}>Open task</button></div></Card>;
}

export function WorkerTaskDetail() {
  const [item,setItem]=useState<any>(null);
  const [status,setStatus]=useState('IN_PROGRESS');
  const [comment,setComment]=useState('');
  const [proof,setProof]=useState<File|null>(null);
  const [busy,setBusy]=useState(false);
  const { id }=useParams();
  useEffect(()=>{api.get(`/complaints/${id}`).then(({data})=>{setItem(data.data);setStatus(data.data.status==='ASSIGNED'?'IN_PROGRESS':'RESOLVED');}).catch(()=>toast.error('Task not found'));},[id]);
  const update=async (event:FormEvent)=>{event.preventDefault();setBusy(true);try{
    await api.patch(`/complaints/${id}/status`,{status,comment});
    if(status==='RESOLVED'&&proof){const form=new FormData();form.append('proof',proof);await api.post(`/complaints/${id}/proof`,form);}
    toast.success('Task updated');
  }catch(error:any){toast.error(error.response?.data?.error?.message||'Could not update task');}finally{setBusy(false);}};
  if(!item)return <Loader/>;
  return <div className="container narrow"><div className="page-heading"><div><span className="eyebrow">Field task</span><h1>{item.title}</h1></div></div><Card><div className="detail-meta"><StatusBadge status={item.status}/><span>{item.category?.replaceAll('_',' ')}</span><span>Severity {item.severity}</span></div><p>{item.description}</p><a className="btn btn-outline" target="_blank" rel="noreferrer" href={`https://www.google.com/maps/dir/?api=1&destination=${item.latitude},${item.longitude}`}><Navigation size={16}/> Google Maps directions</a></Card>
    <form className="complaint-form" onSubmit={update}><Card><h2>Update status</h2><label>Status<select value={status} onChange={(e)=>setStatus(e.target.value)}><option value="IN_PROGRESS">In progress</option><option value="RESOLVED">Resolved</option></select></label><label>Worker notes<textarea value={comment} onChange={(e)=>setComment(e.target.value)} placeholder="Work completed, observations, or reason for delay"/></label>{status==='RESOLVED'&&<label className="upload-box"><Camera size={28}/><b>Upload after-photo proof</b><span>Required before a complaint can close</span><input type="file" accept="image/jpeg,image/png,image/webp" onChange={(e)=>setProof(e.target.files?.[0]||null)} required/></label>}<button className="btn btn-primary" disabled={busy}><RefreshCw size={16}/>{busy?'Saving...':'Update task'}</button></Card></form>
  </div>;
}
