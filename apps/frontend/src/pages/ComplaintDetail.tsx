import { useEffect, useState } from 'react';
import { useParams, Link } from 'react-router-dom';
import toast from 'react-hot-toast';
import { MapPin, ThumbsUp, ArrowLeft, CheckCircle } from 'lucide-react';
import { api } from '../lib/api';
import { Card, Loader, MediaImage, StatusBadge } from '../components/UI';
import { useAuth } from '../context/AuthContext';
import { useLanguage } from '../context/LanguageContext';
import { CivicMap } from '../components/CivicMap';

export default function ComplaintDetail() {
  const { id } = useParams();
  const { user } = useAuth();
  const { t } = useLanguage();
  const [item, setItem] = useState<any>(null);
  const [loading, setLoading] = useState(true);
  const [workers, setWorkers] = useState<any[]>([]);
  const [workerId, setWorkerId] = useState('');
  const [status, setStatus] = useState('');
  const [comment, setComment] = useState('');
  const [upvoted, setUpvoted] = useState(false);
  const [busyAction, setBusyAction] = useState(false);

  const fetchDetail = () => {
    api.get(`/complaints/${id}`)
      .then(({ data }) => {
        setItem(data.data);
      })
      .catch((err) => {
        if (err.response?.status === 403) {
          toast.error('You do not have permission to view this complaint.');
        } else {
          toast.error('Complaint not found');
        }
      })
      .finally(() => setLoading(false));
  };

  useEffect(() => {
    fetchDetail();
    if (user && (user.role === 'AUTHORITY' || user.role === 'ADMIN') && user.departmentId) {
      api.get(`/departments/${user.departmentId}/workers`)
        .then(({ data }) => setWorkers(data.data || []))
        .catch(() => setWorkers([]));
    }
  }, [id, user]);

  const upvote = async () => {
    if (user?.role !== 'CITIZEN') {
      return toast.error('Only citizens can upvote civic complaints');
    }
    try {
      const { data } = await api.post(`/complaints/${id}/upvote`);
      setItem(data.data);
      setUpvoted(true);
      toast.success(t.upvoted);
    } catch (error: any) {
      toast.error(error.response?.data?.error?.message || 'Could not upvote');
    }
  };

  const assignWorker = async () => {
    if (!workerId) return toast.error(t.selectWorker);
    setBusyAction(true);
    try {
      await api.post(`/complaints/${id}/assign`, {
        workerId,
        notes: comment.trim() || undefined,
      });
      toast.success('Worker assigned successfully');
      setWorkerId('');
      fetchDetail();
    } catch (error: any) {
      toast.error(error.response?.data?.error?.message || 'Could not assign worker');
    } finally {
      setBusyAction(false);
    }
  };

  const changeStatus = async () => {
    if (!status) return toast.error(t.selectStatus);
    setBusyAction(true);
    try {
      await api.patch(`/complaints/${id}/status`, {
        status,
        comment: comment.trim() || undefined,
      });
      toast.success('Status updated successfully');
      setStatus('');
      setComment('');
      fetchDetail();
    } catch (error: any) {
      toast.error(error.response?.data?.error?.message || 'Could not update status');
    } finally {
      setBusyAction(false);
    }
  };

  if (loading) return <Loader />;
  if (!item) {
    return (
      <div className="container">
        <Card>
          <h2>Complaint Not Available</h2>
          <p>The requested complaint could not be found or you do not have permission to view it.</p>
          <Link to="/" className="btn btn-primary" style={{ marginTop: '12px' }}>
            Return Home
          </Link>
        </Card>
      </div>
    );
  }

  const initials = item.media?.filter((m: any) => m.mediaType === 'INITIAL');
  const resolutions = item.media?.filter((m: any) => m.mediaType === 'RESOLUTION' || m.mediaType === 'AFTER');
  const hasValidCoords = typeof item.latitude === 'number' && typeof item.longitude === 'number';

  return (
    <div className="container">
      <div className="detail-head">
        <div>
          <span className="eyebrow">{item.trackingNumber}</span>
          <h1>{item.title}</h1>
          <div className="detail-meta">
            <StatusBadge status={item.status} />
            <span>{item.category?.replaceAll('_', ' ')}</span>
            <span>{t.severityLabel}: {item.severity}</span>
            {item.wardNumber && <span>{t.ward}: {item.wardNumber}</span>}
          </div>
        </div>
        {user?.role === 'CITIZEN' && (
          <button
            type="button"
            className="btn btn-outline"
            onClick={upvote}
            disabled={upvoted}
          >
            <ThumbsUp size={16} />
            {upvoted ? t.upvoted : `${item.upvoteCount ?? 0} ${t.upvote}`}
          </button>
        )}
      </div>

      <div className="detail-grid">
        <Card>
          <h2>{t.complaintDetails}</h2>
          <p style={{ fontSize: '15px', lineHeight: '1.5' }}>{item.description}</p>
          <div className="location-line" style={{ marginTop: '12px' }}>
            <MapPin size={17} />
            <span>{item.address || `${item.latitude}, ${item.longitude}`}</span>
          </div>
          {item.suggestedCategory && (
            <div className="ai-suggestion" style={{ marginTop: '14px' }}>
              <b>{t.aiSuggestion}</b>
              <span>{item.suggestedCategory.replaceAll('_', ' ')}</span>
              <span>Severity: {item.suggestedSeverity}</span>
              <small>{Math.round((item.ai?.confidence || 0) * 100)}% {t.confidence}</small>
            </div>
          )}
          {hasValidCoords && (
            <div style={{ marginTop: '14px' }}>
              <CivicMap
                center={[item.latitude, item.longitude]}
                zoom={14}
                height="320px"
                markers={[{
                  id: item.id,
                  latitude: item.latitude,
                  longitude: item.longitude,
                  title: item.title,
                  status: item.status,
                  address: item.address,
                }]}
                showLocateMe={false}
              />
            </div>
          )}
        </Card>

        <Card>
          <h2>{t.statusTimeline}</h2>
          <div className="timeline">
            {(item.statusHistory || []).map((event: any, index: number) => (
              <div key={event.id || index}>
                <i />
                <div>
                  <b>{event.toStatus.replaceAll('_', ' ')}</b>
                  <span>{new Date(event.createdAt).toLocaleString()}</span>
                  {event.comment && <p>{event.comment}</p>}
                </div>
              </div>
            ))}
          </div>
        </Card>
      </div>

      <Card style={{ marginTop: '16px' }}>
        <h2>{t.beforeAndAfter}</h2>
        <div className="photo-columns">
          <div>
            <h3>{t.before}</h3>
            {initials?.length ? (
              <div className="detail-photos">
                {initials.map((m: any) => (
                  <MediaImage key={m.id || m.url} src={m.url} alt="Initial problem photograph" />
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
                  <MediaImage key={m.id || m.url} src={m.url} alt="Resolution proof photograph" />
                ))}
              </div>
            ) : (
              <p className="muted">{t.noResolutionProof}</p>
            )}
          </div>
        </div>
      </Card>

      {(user?.role === 'AUTHORITY' || user?.role === 'ADMIN') && (
        <Card style={{ marginTop: '16px' }}>
          <h2>{t.authorityActions}</h2>
          <div className="form-grid">
            <label>
              {t.assignWorker}
              <select value={workerId} onChange={(e) => setWorkerId(e.target.value)}>
                <option value="">{t.selectWorker}</option>
                {workers.map((worker) => (
                  <option key={worker.id} value={worker.id}>
                    {worker.fullName} ({worker.phone || 'No phone'})
                  </option>
                ))}
              </select>
            </label>
            <label>
              {t.changeStatus}
              <select value={status} onChange={(e) => setStatus(e.target.value)}>
                <option value="">{t.selectStatus}</option>
                {['PENDING_REVIEW', 'ASSIGNED', 'IN_PROGRESS', 'RESOLVED', 'VERIFIED', 'REJECTED'].map((value) => (
                  <option key={value} value={value}>{value.replaceAll('_', ' ')}</option>
                ))}
              </select>
            </label>
          </div>
          <label>
            {t.internalNotes}
            <textarea
              value={comment}
              onChange={(e) => setComment(e.target.value)}
              placeholder="Add internal assignment instructions or status change rationale..."
            />
          </label>
          <div className="task-actions">
            <button
              type="button"
              className="btn btn-outline"
              onClick={assignWorker}
              disabled={busyAction || !workerId}
            >
              {busyAction ? 'Saving...' : t.assignWorker}
            </button>
            <button
              type="button"
              className="btn btn-primary"
              onClick={changeStatus}
              disabled={busyAction || !status}
            >
              {busyAction ? 'Saving...' : t.changeStatus}
            </button>
          </div>
        </Card>
      )}
    </div>
  );
}
