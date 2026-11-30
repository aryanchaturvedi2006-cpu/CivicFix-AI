import { ReactNode } from 'react';
import { AlertCircle, LoaderCircle } from 'lucide-react';

export function Card({ children, className = '' }: { children: ReactNode; className?: string }) {
  return <section className={`card ${className}`}>{children}</section>;
}

export function StatusBadge({ status }: { status: string }) {
  const tone = /resolved|verified/i.test(status) ? 'green' : /reject/i.test(status) ? 'red' : /progress|assigned/i.test(status) ? 'blue' : 'amber';
  return <span className={`badge badge-${tone}`}>{status?.replaceAll('_', ' ')}</span>;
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
