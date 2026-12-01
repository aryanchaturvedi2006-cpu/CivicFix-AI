import { useEffect, useState } from 'react';
import { useParams, Link } from 'react-router-dom';
import toast from 'react-hot-toast';
import { MapPin, ThumbsUp, Camera } from 'lucide-react';
import { api } from '../lib/api';
import { Card, Loader, MediaImage, PriorityBadge, StatusBadge } from '../components/UI';
import { useAuth } from '../context/AuthContext';
import { useLanguage } from '../context/LanguageContext';
import { CivicMap } from '../components/CivicMap';

export default function ComplaintDetail() {
  const { id } = useParams();
  const { user } = useAuth();
  const { t } = useLanguage();
  const [item, setItem] = useState<any>(null);
  const [loading, setLoading] = useState(true);
  const [status, setStatus] = useState('');
  const [comment, setComment] = useState('');
  const [proof, setProof] = useState<File | null>(null);
  const [proofPreview, setProofPreview] = useState<string | null>(null);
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

  const changeStatus = async () => {
    if (!status) return toast.error(t.selectStatus);
    if (status === 'RESOLVED') {
      if (!comment.trim()) {
        return toast.error('Please enter a resolution note before marking as Resolved.');
      }
      if (!proof) {
        return toast.error('Please upload an after-resolution photograph before marking as Resolved.');
      }
    }

    setBusyAction(true);
    try {
      if (status === 'RESOLVED' && proof) {
        const form = new FormData();
        form.append('proof', proof);
        await api.post(`/complaints/${id}/proof`, form);
      }

      await api.patch(`/complaints/${id}/status`, {
        status,
        comment: comment.trim() || undefined,
      });
      toast.success('Status updated successfully');
      setStatus('');
      setComment('');
      setProof(null);
      setProofPreview(null);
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
            <PriorityBadge priority={item.priority} />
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
          {item.priority && (
            <div className="priority-assessment" aria-label="Complaint priority assessment">
              <div>
                <PriorityBadge priority={item.priority} />
                <span>AI priority score: <b>{item.priority.score}/100</b></span>
                {item.priority.estimatedAffected !== null && (
                  <span>Estimated impact: about {item.priority.estimatedAffected} people or entities</span>
                )}
              </div>
              <ul>
                {(item.priority.reasons || []).map((reason: string, index: number) => (
                  <li key={`${index}-${reason}`}>{reason}</li>
                ))}
              </ul>
            </div>
          )}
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
        <Card style={{ marginTop: '18px' }}>
          <h2 style={{ marginBottom: '18px' }}>Admin Resolution &amp; Status Control</h2>
          <div style={{ display: 'flex', flexDirection: 'column', gap: '16px' }}>
            <div>
              <label style={{ display: 'flex', flexDirection: 'column', gap: '6px', fontSize: '13px', fontWeight: 700 }}>
                <span>Complaint Status</span>
                <select
                  value={status}
                  onChange={(e) => setStatus(e.target.value)}
                  style={{
                    width: '100%',
                    border: '1px solid var(--border-strong)',
                    borderRadius: '8px',
                    padding: '10px 12px',
                    background: '#fff',
                  }}
                >
                  <option value="">{t.selectStatus}</option>
                  {['PENDING_REVIEW', 'IN_PROGRESS', 'RESOLVED', 'VERIFIED', 'REJECTED'].map((value) => (
                    <option key={value} value={value}>{value.replaceAll('_', ' ')}</option>
                  ))}
                </select>
              </label>
            </div>

            <div>
              <label style={{ display: 'flex', flexDirection: 'column', gap: '6px', fontSize: '13px', fontWeight: 700 }}>
                <span>{status === 'RESOLVED' ? 'Resolution Note (Required & Citizen-Visible)' : 'Internal Notes (Admin Only)'}</span>
                <textarea
                  value={comment}
                  onChange={(e) => setComment(e.target.value)}
                  rows={4}
                  placeholder={
                    status === 'RESOLVED'
                      ? 'Describe the resolution work completed...'
                      : 'Add internal administrative notes...'
                  }
                  style={{
                    width: '100%',
                    border: '1px solid var(--border-strong)',
                    borderRadius: '8px',
                    padding: '10px 12px',
                    background: '#fff',
                    resize: 'vertical',
                  }}
                />
              </label>
            </div>

            {status === 'RESOLVED' && (
              <div style={{ padding: '14px', borderRadius: '10px', background: '#f8fafc', border: '1px solid var(--border)' }}>
                <div style={{ fontSize: '13px', fontWeight: 700, marginBottom: '8px', color: 'var(--ink)' }}>
                  Resolution Evidence <span className="field-required">*</span>
                </div>
                <p style={{ margin: '0 0 10px', fontSize: '12px', color: 'var(--muted)' }}>
                  An after-resolution photograph is mandatory before marking this complaint as Resolved.
                </p>
                <label className="upload-box">
                  <Camera size={26} />
                  <b>Upload After-Resolution Photograph</b>
                  <span>JPEG, PNG or WebP</span>
                  <input
                    type="file"
                    accept="image/jpeg,image/png,image/webp"
                    onChange={(e) => {
                      const file = e.target.files?.[0] || null;
                      setProof(file);
                      setProofPreview(file ? URL.createObjectURL(file) : null);
                    }}
                  />
                </label>
                {proofPreview && (
                  <div style={{ marginTop: '10px', width: '130px', height: '130px', borderRadius: '8px', overflow: 'hidden' }}>
                    <img src={proofPreview} alt="After-resolution preview" style={{ width: '100%', height: '100%', objectFit: 'cover' }} />
                  </div>
                )}
              </div>
            )}

            <div style={{ display: 'flex', justifyContent: 'flex-end', paddingTop: '4px' }}>
              <button
                type="button"
                className="btn btn-primary"
                onClick={changeStatus}
                disabled={busyAction || !status}
              >
                {busyAction ? 'Saving...' : t.changeStatus}
              </button>
            </div>
          </div>
        </Card>
      )}
    </div>
  );
}
