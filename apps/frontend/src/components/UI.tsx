import { CSSProperties, ReactNode, useEffect, useState } from 'react';
import { AlertCircle, ImageOff, LoaderCircle } from 'lucide-react';

export function Card({
  children,
  className = '',
  style,
}: {
  children: ReactNode;
  className?: string;
  style?: CSSProperties;
}) {
  return <section className={`card ${className}`} style={style}>{children}</section>;
}

export function StatusBadge({ status }: { status: string }) {
  const tone = /resolved|verified/i.test(status) ? 'green' : /reject/i.test(status) ? 'red' : /progress|assigned/i.test(status) ? 'blue' : 'amber';
  return <span className={`badge badge-${tone}`}>{status?.replaceAll('_', ' ')}</span>;
}

export function PriorityBadge({
  priority,
}: {
  priority?: { level?: string; score?: number } | null;
}) {
  const validLevels = ['CRITICAL', 'HIGH', 'MEDIUM', 'LOW'];
  const level = validLevels.includes(priority?.level || '') ? priority?.level : null;
  const score = typeof priority?.score === 'number' && Number.isFinite(priority.score)
    ? priority.score
    : null;

  return (
    <span
      className={`priority-badge ${level ? `priority-${level.toLowerCase()}` : 'priority-unassessed'}`}
      aria-label={level ? `${level} priority${score === null ? '' : `, score ${score} out of 100`}` : 'Priority not assessed'}
    >
      {level || 'UNASSESSED'}{score === null ? '' : ` · ${score}/100`}
    </span>
  );
}

export function Loader({ label = 'Loading...' }: { label?: string }) {
  return <div className="loader"><LoaderCircle className="spin" size={22} /> {label}</div>;
}

export function EmptyState({ title, text }: { title: string; text: string }) {
  return <div className="empty"><AlertCircle size={28} /><h3>{title}</h3><p>{text}</p></div>;
}

export function Modal({ open, title, children, onClose }: { open: boolean; title: string; children: ReactNode; onClose: () => void }) {
  if (!open) return null;
  return <div className="modal-backdrop" role="dialog" aria-modal="true">
    <div className="modal"><div className="modal-head"><h2>{title}</h2><button onClick={onClose} aria-label="Close">×</button></div>{children}</div>
  </div>;
}

export function CivicFixLogo({ light = false, size = 34 }: { light?: boolean; size?: number }) {
  return (
    <div style={{ display: 'inline-flex', alignItems: 'center', gap: '10px' }}>
      <svg
        width={size}
        height={size}
        viewBox="0 0 40 44"
        fill="none"
        xmlns="http://www.w3.org/2000/svg"
        aria-hidden="true"
      >
        <path
          d="M20 2L5 8.5V20.5C5 30.2 11.4 38.9 20 42C28.6 38.9 35 30.2 35 20.5V8.5L20 2Z"
          fill={light ? 'rgba(15, 118, 110, 0.9)' : '#0f766e'}
          stroke={light ? '#5eead4' : '#0f766e'}
          strokeWidth="2"
        />
        <path
          d="M20 9C15.8 9 12.5 12.3 12.5 16.5C12.5 21.8 20 29 20 29C20 29 27.5 21.8 27.5 16.5C27.5 12.3 24.2 9 20 9Z"
          fill="#ffffff"
        />
        <circle cx="20" cy="16.5" r="2.8" fill="#f59e0b" />
        <path
          d="M11 33H29M13 33V30H16V28L17.5 27L19 28V30H21V28L22.5 27L24 28V30H27V33"
          stroke={light ? '#e2e8f0' : '#ffffff'}
          strokeWidth="1.2"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
      </svg>
      <span style={{ fontWeight: 800, fontSize: '20px', letterSpacing: '-0.3px', color: light ? '#ffffff' : '#0f2942' }}>
        CivicFix <span style={{ color: '#f59e0b' }}>AI</span>
      </span>
    </div>
  );
}

export const HAWA_MAHAL_HERO_URL =
  'https://images.unsplash.com/photo-1477587458883-47145ed94245?auto=format&fit=crop&w=1600&q=80';

function getIndiaTimeAndGreeting(now: Date = new Date()): { time: string; greeting: string } {
  const parts = new Intl.DateTimeFormat('en-IN', {
    timeZone: 'Asia/Kolkata',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hourCycle: 'h23',
  }).formatToParts(now);

  const hourStr = parts.find((p) => p.type === 'hour')?.value ?? '00';
  const minStr = parts.find((p) => p.type === 'minute')?.value ?? '00';
  const secStr = parts.find((p) => p.type === 'second')?.value ?? '00';
  const hour = parseInt(hourStr, 10);

  let greeting = 'Good night';
  if (hour >= 5 && hour < 12) greeting = 'Good morning';
  else if (hour >= 12 && hour < 17) greeting = 'Good afternoon';
  else if (hour >= 17 && hour < 21) greeting = 'Good evening';

  return { time: `${hourStr}:${minStr}:${secStr}`, greeting };
}

export function useIndiaTimeGreeting() {
  const [state, setState] = useState(() => getIndiaTimeAndGreeting());

  useEffect(() => {
    const timer = setInterval(() => {
      setState(getIndiaTimeAndGreeting());
    }, 1000);
    return () => clearInterval(timer);
  }, []);

  return state;
}

export function formatComplaintDateTime(value?: string | null): string {
  if (!value) return '—';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return '—';
  return new Intl.DateTimeFormat('en-IN', {
    timeZone: 'Asia/Kolkata',
    day: '2-digit',
    month: 'short',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    hour12: true,
  }).format(date);
}

function resolveMediaUrl(src: string): string {
  if (!src) return src;
  if (/^(https?:|data:|blob:)/i.test(src)) return src;
  const apiUrl = import.meta.env.VITE_API_URL?.trim();
  if (!apiUrl || !/^https?:/i.test(apiUrl)) return src;
  try {
    const backendOrigin = new URL(apiUrl).origin;
    return `${backendOrigin}${src.startsWith('/') ? '' : '/'}${src}`;
  } catch {
    return src;
  }
}

export function MediaImage({ src, alt }: { src: string; alt: string }) {
  const [failed, setFailed] = useState(false);
  const resolvedSrc = resolveMediaUrl(src);
  if (failed || !resolvedSrc) {
    return (
      <div
        style={{
          height: '130px',
          borderRadius: '8px',
          background: '#f1f5f9',
          border: '1px dashed #cbd5e1',
          display: 'flex',
          flexDirection: 'column',
          alignItems: 'center',
          justifyContent: 'center',
          gap: '4px',
          color: '#64748b',
          fontSize: '12px',
        }}
      >
        <ImageOff size={20} />
        <span>Image unavailable</span>
      </div>
    );
  }
  return <img src={resolvedSrc} alt={alt} onError={() => setFailed(true)} />;
}
