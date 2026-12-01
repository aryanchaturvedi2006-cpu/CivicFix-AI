import { useEffect, useState, FormEvent } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import toast from 'react-hot-toast';
import { Camera, Navigation, RefreshCw, CheckCircle, ArrowLeft } from 'lucide-react';
import { api } from '../lib/api';
import { Card, EmptyState, Loader, MediaImage, StatusBadge } from '../components/UI';
import { useLanguage } from '../context/LanguageContext';

export function WorkerTasks() {
  const { t } = useLanguage();
  const [items, setItems] = useState<any[]>([]);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    api.get('/worker/tasks', { params: { limit: 50 } })
      .then(({ data }) => setItems(data.data || []))
      .catch(() => setItems([]))
      .finally(() => setLoading(false));
  }, []);

  return (
    <div className="container">
      <div className="page-heading">
        <div>
          <span className="eyebrow">{t.fieldOperations}</span>
          <h1>{t.assignedTasks}</h1>
        </div>
      </div>
      {loading ? (
        <Loader />
      ) : !items.length ? (
        <EmptyState
          title={t.noAssignedTasks}
          text={t.noAssignedTasksDesc}
        />
      ) : (
        <div className="task-grid">
          {items.map((item) => (
            <WorkerTaskCard key={item.id} item={item} />
          ))}
        </div>
      )}
    </div>
  );
}

function WorkerTaskCard({ item }: { item: any }) {
  const { t } = useLanguage();
  const navigate = useNavigate();

  return (
    <Card className="task-card">
      <div className="task-head">
        <StatusBadge status={item.status} />
        <b>Priority {item.priorityScore ?? '—'}</b>
      </div>
      <h2>{item.title}</h2>
      <p>{item.address || `${item.latitude}, ${item.longitude}`}</p>
      <div className="task-meta">
        <span>{item.category?.replaceAll('_', ' ')}</span>
        <span>{item.severity}</span>
      </div>
      <div className="task-actions">
        <a
          className="btn btn-outline"
          target="_blank"
          rel="noreferrer"
          href={`https://www.google.com/maps/dir/?api=1&destination=${item.latitude},${item.longitude}`}
        >
          <Navigation size={16} /> {t.navigateMaps}
        </a>
        <button className="btn btn-primary" onClick={() => navigate(`/worker/tasks/${item.id}`)}>
          {t.openTask}
        </button>
      </div>
    </Card>
  );
}

export function WorkerTaskDetail() {
  const { t } = useLanguage();
  const navigate = useNavigate();
  const [item, setItem] = useState<any>(null);
  const [status, setStatus] = useState('IN_PROGRESS');
  const [comment, setComment] = useState('');
  const [proof, setProof] = useState<File | null>(null);
  const [proofPreview, setProofPreview] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const { id } = useParams();

  const loadTask = () => {
    api.get(`/complaints/${id}`)
      .then(({ data }) => {
        setItem(data.data);
        setStatus(data.data.status === 'ASSIGNED' ? 'IN_PROGRESS' : 'RESOLVED');
      })
      .catch(() => toast.error('Task not found'));
  };

  useEffect(() => {
    loadTask();
  }, [id]);

  const handleProofChange = (file: File | null) => {
    setProof(file);
    if (file) {
      setProofPreview(URL.createObjectURL(file));
    } else {
      setProofPreview(null);
    }
  };

  const update = async (event: FormEvent) => {
    event.preventDefault();
    if (status === 'RESOLVED' && !proof) {
      return toast.error('Please upload an after-photo proof before resolving this task');
    }

    setBusy(true);
    try {
      // 1. If resolving, upload resolution proof photograph first (restricted to assigned worker)
      if (status === 'RESOLVED' && proof) {
        const form = new FormData();
        form.append('proof', proof);
        await api.post(`/complaints/${id}/proof`, form);
      }

      // 2. Transition status with notes
      await api.patch(`/complaints/${id}/status`, {
        status,
        comment: comment.trim() || undefined,
      });

      toast.success(t.updateTaskBtn + ' success');
      loadTask();
      setProof(null);
      setProofPreview(null);
    } catch (error: any) {
      toast.error(error.response?.data?.error?.message || 'Could not update task');
    } finally {
      setBusy(false);
    }
  };

  if (!item) return <Loader />;

  const initials = item.media?.filter((m: any) => m.mediaType === 'INITIAL');
  const resolutions = item.media?.filter((m: any) => m.mediaType === 'RESOLUTION' || m.mediaType === 'AFTER');

  return (
    <div className="container narrow">
      <div className="page-heading">
        <div>
          <button
            type="button"
            className="btn btn-outline btn-small"
            onClick={() => navigate('/worker/tasks')}
            style={{ marginBottom: '8px' }}
          >
            <ArrowLeft size={15} /> Back to tasks
          </button>
          <span className="eyebrow">{t.fieldOperations}</span>
          <h1>{item.title}</h1>
        </div>
      </div>

      <Card>
        <div className="detail-meta">
          <StatusBadge status={item.status} />
          <span>{item.category?.replaceAll('_', ' ')}</span>
          <span>Severity {item.severity}</span>
          {item.trackingNumber && <b>#{item.trackingNumber}</b>}
        </div>
        <p style={{ marginTop: '14px', fontSize: '15px' }}>{item.description}</p>
        <div style={{ margin: '14px 0', color: '#64748b', fontSize: '13px' }}>
          <strong>Location:</strong> {item.address || `${item.latitude}, ${item.longitude}`}
        </div>
        <a
          className="btn btn-outline"
          target="_blank"
          rel="noreferrer"
          href={`https://www.google.com/maps/dir/?api=1&destination=${item.latitude},${item.longitude}`}
        >
          <Navigation size={16} /> Open in Google Maps directions
        </a>
      </Card>

      <Card style={{ marginTop: '16px' }}>
        <h2>{t.beforeAndAfter}</h2>
        <div className="photo-columns">
          <div>
            <h3>{t.before}</h3>
            {initials?.length ? (
              <div className="detail-photos">
                {initials.map((m: any) => (
                  <MediaImage key={m.id || m.url} src={m.url} alt="Initial issue photo" />
                ))}
              </div>
            ) : (
              <p className="muted">{t.noInitialPhotos}</p>
            )}
          </div>
          <div>
            <h3>{t.afterProof}</h3>
            {resolutions?.length ? (
              <div className="detail-photos">
                {resolutions.map((m: any) => (
                  <MediaImage key={m.id || m.url} src={m.url} alt="Resolution proof" />
                ))}
              </div>
            ) : (
              <p className="muted">{t.noResolutionProof}</p>
            )}
          </div>
        </div>
      </Card>

      {item.status !== 'RESOLVED' && item.status !== 'VERIFIED' && (
        <form className="complaint-form" onSubmit={update} style={{ marginTop: '16px' }}>
          <Card>
            <h2>{t.updateStatus}</h2>
            <label>
              {t.status}
              <select value={status} onChange={(e) => setStatus(e.target.value)}>
                <option value="IN_PROGRESS">In progress</option>
                <option value="RESOLVED">Resolved (Requires after-photo proof)</option>
              </select>
            </label>
            <label>
              {t.workerNotes}
              <textarea
                value={comment}
                onChange={(e) => setComment(e.target.value)}
                placeholder="Work performed, parts used, or observations on site..."
              />
            </label>
            {status === 'RESOLVED' && (
              <label className="upload-box">
                <Camera size={28} />
                <b>{t.uploadProof}</b>
                <span>{t.proofRequired}</span>
                <input
                  type="file"
                  accept="image/jpeg,image/png,image/webp"
                  onChange={(e) => handleProofChange(e.target.files?.[0] || null)}
                  required
                />
              </label>
            )}
            {proofPreview && (
              <div style={{ marginTop: '8px' }}>
                <small style={{ color: '#0f766e', fontWeight: 600 }}>Selected after-photo preview:</small>
                <div style={{ width: '120px', height: '120px', marginTop: '4px', borderRadius: '8px', overflow: 'hidden' }}>
                  <img src={proofPreview} alt="Proof preview" style={{ width: '100%', height: '100%', objectFit: 'cover' }} />
                </div>
              </div>
            )}
            <button className="btn btn-primary" disabled={busy} style={{ marginTop: '14px' }}>
              <RefreshCw size={16} className={busy ? 'spin' : ''} />
              {busy ? 'Saving...' : t.updateTaskBtn}
            </button>
          </Card>
        </form>
      )}

      {(item.status === 'RESOLVED' || item.status === 'VERIFIED') && (
        <div style={{ marginTop: '16px', padding: '16px', background: '#dcfce7', borderRadius: '10px', display: 'flex', alignItems: 'center', gap: '10px', color: '#166534' }}>
          <CheckCircle size={20} />
          <div>
            <b>Task Resolved</b>
            <p style={{ margin: 0, fontSize: '13px' }}>This task has been completed and submitted with resolution proof.</p>
          </div>
        </div>
      )}
    </div>
  );
}
