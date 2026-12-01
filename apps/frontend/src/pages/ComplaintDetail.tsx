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
  const [feedback, setFeedback] = useState<any>(null);
  const [feedbackLoading, setFeedbackLoading] = useState(false);
  const [fbRating, setFbRating] = useState<number>(5);
  const [fbSatisfaction, setFbSatisfaction] = useState<'SATISFIED' | 'PARTIALLY_SATISFIED' | 'NOT_SATISFIED'>('SATISFIED');
  const [fbComment, setFbComment] = useState('');
  const [fbSubmitting, setFbSubmitting] = useState(false);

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

  useEffect(() => {
    if (!id || !item || !['RESOLVED', 'CLOSED'].includes(item.status)) return;
    setFeedbackLoading(true);
    api
      .get(`/feedback/complaint/${id}`)
      .then(({ data }) => setFeedback(data.data?.feedback || null))
      .catch(() => {})
      .finally(() => setFeedbackLoading(false));
  }, [id, item?.status]);

  const submitFeedback = async () => {
    if (!id) return;
    setFbSubmitting(true);
    try {
      const { data } = await api.post(`/feedback/${id}`, {
        rating: fbRating,
        satisfaction: fbSatisfaction,
        comment: fbComment.trim(),
      });
      setFeedback(data.data);
      toast.success('Thank you! Your feedback has been submitted.');
    } catch (err: any) {
      toast.error(err.response?.data?.error?.message || 'Could not submit feedback');
    } finally {
      setFbSubmitting(false);
    }
  };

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
          {(() => {
            const history = [...(item.statusHistory || [])].sort(
              (a: any, b: any) =>
                new Date(a.createdAt || a.timestamp || item.createdAt).getTime() -
                new Date(b.createdAt || b.timestamp || item.createdAt).getTime()
            );
            const reachedStatuses = new Set<string>([
              item.status,
              ...history.map((h: any) => h.toStatus),
            ]);
            const stages = [
              {
                key: 'SUBMITTED',
                title: 'Complaint Submitted',
                done: true,
                time: item.createdAt,
                remarks: 'Complaint registered by citizen.',
              },
              {
                key: 'AI_PROCESSED',
                title: 'AI Analysis Completed',
                done: Boolean(item.ai?.processedAt || reachedStatuses.has('AI_PROCESSED')),
                time: item.ai?.processedAt || history.find((h: any) => h.toStatus === 'AI_PROCESSED')?.createdAt,
                remarks: item.ai?.category ? `Categorized as ${item.ai.category}` : undefined,
              },
              {
                key: 'DEPARTMENT_ASSIGNED',
                title: 'Assigned to Department',
                done: Boolean(item.departmentId || item.department),
                time: item.departmentId ? item.updatedAt : undefined,
                remarks: item.department?.name ? `Department: ${item.department.name}` : undefined,
              },
              {
                key: 'ASSIGNED',
                title: 'Officer Assigned',
                done: Boolean(
                  (item.assignments && item.assignments.length > 0) ||
                    reachedStatuses.has('ASSIGNED')
                ),
                time:
                  item.assignments?.[0]?.assignedAt ||
                  history.find((h: any) => h.toStatus === 'ASSIGNED')?.createdAt,
                remarks: item.assignments?.[0]?.assignedTo?.fullName
                  ? `Officer: ${item.assignments[0].assignedTo.fullName}`
                  : undefined,
              },
              {
                key: 'IN_PROGRESS',
                title: 'Work In Progress',
                done: reachedStatuses.has('IN_PROGRESS') || reachedStatuses.has('RESOLVED') || reachedStatuses.has('CLOSED'),
                time: history.find((h: any) => h.toStatus === 'IN_PROGRESS')?.createdAt,
                remarks: history.find((h: any) => h.toStatus === 'IN_PROGRESS')?.reason,
              },
              {
                key: 'RESOLVED',
                title: 'Resolved',
                done: reachedStatuses.has('RESOLVED') || reachedStatuses.has('CLOSED'),
                time: item.resolvedAt || history.find((h: any) => h.toStatus === 'RESOLVED')?.createdAt,
                remarks:
                  item.resolutionNote ||
                  history.find((h: any) => h.toStatus === 'RESOLVED')?.reason,
              },
              {
                key: 'CLOSED',
                title: 'Closed',
                done: reachedStatuses.has('CLOSED'),
                time: history.find((h: any) => h.toStatus === 'CLOSED')?.createdAt,
                remarks: history.find((h: any) => h.toStatus === 'CLOSED')?.reason,
              },
            ];

            return (
              <div className="timeline">
                {stages.map((stage) => {
                  const isCurrent =
                    (stage.key === item.status) ||
                    (stage.key === 'DEPARTMENT_ASSIGNED' && item.status === 'PENDING_REVIEW' && stage.done);
                  const stateLabel = isCurrent ? 'Current' : stage.done ? 'Completed' : 'Pending';
                  return (
                    <div
                      key={stage.key}
                      style={{ opacity: stage.done || isCurrent ? 1 : 0.55 }}
                    >
                      <i
                        style={{
                          background: isCurrent
                            ? '#f59e0b'
                            : stage.done
                              ? '#0f766e'
                              : '#cbd5e1',
                        }}
                      />
                      <div>
                        <b>
                          {stage.title}{' '}
                          <span className="muted" style={{ fontWeight: 500, fontSize: '12px' }}>
                            ({stateLabel})
                          </span>
                        </b>
                        {stage.time && (
                          <span>{new Date(stage.time).toLocaleString()}</span>
                        )}
                        {stage.remarks && <p>{stage.remarks}</p>}
                      </div>
                    </div>
                  );
                })}
              </div>
            );
          })()}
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

      {user?.role === 'CITIZEN' && ['RESOLVED', 'CLOSED'].includes(item.status) && (
        <Card style={{ marginTop: '16px' }}>
          <h2 style={{ marginBottom: '12px' }}>Citizen Feedback &amp; Rating</h2>
          {feedbackLoading ? (
            <Loader />
          ) : feedback ? (
            <div style={{ display: 'grid', gap: '8px' }}>
              <div>
                <strong>Rating:</strong> {feedback.rating} / 5
              </div>
              <div>
                <strong>Satisfaction:</strong> {String(feedback.satisfaction).replaceAll('_', ' ')}
              </div>
              {feedback.comment && (
                <div>
                  <strong>Feedback:</strong> {feedback.comment}
                </div>
              )}
              <div className="muted" style={{ fontSize: '12px' }}>
                Submitted on {new Date(feedback.createdAt).toLocaleString()}
              </div>
            </div>
          ) : (
            <div style={{ display: 'grid', gap: '12px' }}>
              <div>
                <label style={{ display: 'block', fontWeight: 600, marginBottom: '6px' }}>
                  Star Rating (1 to 5)
                </label>
                <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap' }}>
                  {[1, 2, 3, 4, 5].map((star) => (
                    <button
                      key={star}
                      type="button"
                      className={fbRating === star ? 'btn btn-primary' : 'btn'}
                      onClick={() => setFbRating(star)}
                    >
                      {star} {star === 1 ? 'Star' : 'Stars'}
                    </button>
                  ))}
                </div>
              </div>
              <div>
                <label style={{ display: 'block', fontWeight: 600, marginBottom: '6px' }}>
                  Resolution Satisfaction
                </label>
                <select
                  value={fbSatisfaction}
                  onChange={(e) => setFbSatisfaction(e.target.value as any)}
                >
                  <option value="SATISFIED">Satisfied</option>
                  <option value="PARTIALLY_SATISFIED">Partially Satisfied</option>
                  <option value="NOT_SATISFIED">Not Satisfied</option>
                </select>
              </div>
              <div>
                <label style={{ display: 'block', fontWeight: 600, marginBottom: '6px' }}>
                  Written Feedback (Optional)
                </label>
                <textarea
                  rows={3}
                  maxLength={1000}
                  value={fbComment}
                  onChange={(e) => setFbComment(e.target.value)}
                  placeholder="Share your experience with the resolution..."
                />
              </div>
              <div>
                <button
                  type="button"
                  className="btn btn-primary"
                  disabled={fbSubmitting}
                  onClick={submitFeedback}
                >
                  {fbSubmitting ? 'Submitting...' : 'Submit Feedback'}
                </button>
              </div>
            </div>
          )}
        </Card>
      )}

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
