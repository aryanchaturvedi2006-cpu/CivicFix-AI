import { FormEvent, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import toast from 'react-hot-toast';
import { Eye, EyeOff, MapPin, Activity, CheckCircle2, Mail, Lock, User, Phone, ShieldCheck } from 'lucide-react';
import { useAuth } from '../context/AuthContext';
import { CivicFixLogo } from '../components/UI';

const JAIPUR_HERO_PHOTO =
  'https://images.unsplash.com/photo-1477587458883-47145ed94245?auto=format&fit=crop&w=1600&q=80';

export default function AuthPage({ registerMode = false }: { registerMode?: boolean }) {
  const [search] = useSearchParams();
  const mode = registerMode || search.get('mode') === 'register';
  const [panel, setPanel] = useState<'user' | 'admin'>('user');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [fullName, setFullName] = useState('');
  const [phone, setPhone] = useState('');
  const [phoneError, setPhoneError] = useState('');
  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  const { login, loginWithGoogle, register, logout } = useAuth();
  const navigate = useNavigate();

  const validatePhone = (value: string): { valid: boolean; formatted: string; message?: string } => {
    const trimmed = value.trim();
    if (!trimmed) {
      return { valid: false, formatted: '', message: 'Phone number is required' };
    }
    let candidate = trimmed;
    if (/^\d{10}$/.test(candidate)) {
      candidate = `+91${candidate}`;
    } else if (/^91\d{10}$/.test(candidate)) {
      candidate = `+${candidate}`;
    }
    const internationalRegex = /^\+?[1-9]\d{6,14}$/;
    if (!internationalRegex.test(candidate)) {
      return {
        valid: false,
        formatted: candidate,
        message: 'Phone number must follow international format (e.g. +919876543210 or 10-digit number)',
      };
    }
    return { valid: true, formatted: candidate };
  };

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    setFieldErrors({});

    let formattedPhone = phone.trim();
    if (mode) {
      const phoneValidation = validatePhone(phone);
      if (!phoneValidation.valid) {
        setPhoneError(phoneValidation.message || 'Invalid phone number');
        toast.error(phoneValidation.message || 'Please enter a valid phone number');
        return;
      }
      setPhoneError('');
      formattedPhone = phoneValidation.formatted;

      if (
        password.length < 8 ||
        !/[A-Z]/.test(password) ||
        !/[a-z]/.test(password) ||
        !/[0-9]/.test(password)
      ) {
        const msg = 'Password must be at least 8 characters with uppercase, lowercase, and a number';
        setFieldErrors({ password: msg });
        toast.error(msg);
        return;
      }
    }

    setBusy(true);
    try {
      const user = mode
        ? await register({ email, password, fullName, phone: formattedPhone })
        : await login(email, password);

      if (!mode && panel === 'user' && user.role !== 'CITIZEN') {
        await logout();
        toast.error('Admin accounts must sign in through Admin Login.');
        return;
      }

      if (!mode && panel === 'admin' && user.role !== 'ADMIN' && user.role !== 'AUTHORITY') {
        await logout();
        toast.error('Access denied. This portal is restricted to Admin accounts.');
        return;
      }

      toast.success(mode ? 'Account created' : 'Welcome back');
      navigate(user.role === 'CITIZEN' ? '/' : '/authority');
    } catch (error: any) {
      if (!error.response) {
        toast.error('Unable to reach authentication server. Please ensure the backend service is running.');
        return;
      }
      const apiError = error.response?.data?.error;
      const fallbackMessage = apiError?.message || error.response?.data?.message || 'Authentication failed';
      const details = Array.isArray(apiError?.details) ? apiError.details : [];
      if (details.length > 0) {
        const nextErrors: Record<string, string> = {};
        details.forEach((d: any) => {
          const rawField = d.field || (Array.isArray(d.path) ? d.path[d.path.length - 1] : '');
          const key = String(rawField).replace(/^body\./, '');
          if (key && d.message) nextErrors[key] = d.message;
        });
        setFieldErrors(nextErrors);
        toast.error(details[0]?.message || fallbackMessage);
      } else {
        toast.error(fallbackMessage);
      }
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="auth-page">
      <div
        className="auth-art"
        style={{ backgroundImage: `url("${JAIPUR_HERO_PHOTO}")` }}
      >
        <div className="auth-art-overlay" />

        <div className="auth-art-top">
          <CivicFixLogo light size={34} />
          <div className="auth-location-badge">
            <MapPin size={13} />
            <span>Jaipur, Rajasthan</span>
          </div>
        </div>

        <div className="auth-art-content">
          <h1>
            Report. Track. <span style={{ color: '#f59e0b' }}>Resolve.</span>
          </h1>
          <p>
            A smart, citizen-first platform to report civic issues, track progress, and build a cleaner, better Jaipur.
          </p>
          <div className="auth-highlights">
            <div className="auth-highlight-item">
              <span className="auth-highlight-icon"><MapPin size={16} /></span>
              <span>Report Issues with Location</span>
            </div>
            <div className="auth-highlight-item">
              <span className="auth-highlight-icon"><Activity size={16} /></span>
              <span>Track Real-time Status</span>
            </div>
            <div className="auth-highlight-item">
              <span className="auth-highlight-icon"><CheckCircle2 size={16} /></span>
              <span>Faster Civic Resolution</span>
            </div>
          </div>
        </div>
      </div>

      <div className="auth-form-wrap">
        <form className="auth-form" onSubmit={submit}>
          <div className="auth-card-logo">
            <CivicFixLogo size={36} />
          </div>
          <div className="auth-card-tagline" style={{ marginBottom: '12px' }}>
            {panel === 'admin' && !mode ? 'Administration Portal' : 'A Smarter Jaipur, Together'}
          </div>

          {!mode && (
            <div
              role="tablist"
              aria-label="Login portal selection"
              style={{
                display: 'grid',
                gridTemplateColumns: '1fr 1fr',
                gap: '8px',
                marginBottom: '18px',
              }}
            >
              <button
                type="button"
                role="tab"
                aria-selected={panel === 'user'}
                onClick={() => {
                  setPanel('user');
                  setPassword('');
                }}
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  gap: '10px',
                  padding: '10px 12px',
                  borderRadius: '10px',
                  border: panel === 'user' ? '1px solid #0f766e' : '1px solid var(--border)',
                  background: panel === 'user' ? '#0f766e' : '#f1f5f9',
                  color: panel === 'user' ? '#ffffff' : 'var(--ink)',
                  textAlign: 'left',
                  transition: 'background-color 0.15s ease, color 0.15s ease',
                }}
              >
                <User size={18} style={{ flexShrink: 0 }} />
                <div>
                  <div style={{ fontSize: '13px', fontWeight: 700, lineHeight: 1.2 }}>User Login</div>
                  <div style={{ fontSize: '11px', opacity: panel === 'user' ? 0.9 : 0.7 }}>Citizen Portal</div>
                </div>
              </button>

              <button
                type="button"
                role="tab"
                aria-selected={panel === 'admin'}
                onClick={() => {
                  setPanel('admin');
                  setPassword('');
                }}
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  gap: '10px',
                  padding: '10px 12px',
                  borderRadius: '10px',
                  border: panel === 'admin' ? '1px solid #0f766e' : '1px solid var(--border)',
                  background: panel === 'admin' ? '#0f766e' : '#f1f5f9',
                  color: panel === 'admin' ? '#ffffff' : 'var(--ink)',
                  textAlign: 'left',
                  transition: 'background-color 0.15s ease, color 0.15s ease',
                }}
              >
                <ShieldCheck size={18} style={{ flexShrink: 0 }} />
                <div>
                  <div style={{ fontSize: '13px', fontWeight: 700, lineHeight: 1.2 }}>Admin Login</div>
                  <div style={{ fontSize: '11px', opacity: panel === 'admin' ? 0.9 : 0.7 }}>Administration Portal</div>
                </div>
              </button>
            </div>
          )}

          <h2>
            {mode
              ? 'Create your account'
              : panel === 'admin'
                ? 'Admin Login'
                : 'Welcome back to CivicFix AI'}
          </h2>
          <p className="auth-subtitle">
            {mode
              ? 'Register to report issues, track your complaints, and help improve your city.'
              : panel === 'admin'
                ? 'Sign in with your administrator credentials to manage civic complaints.'
                : 'Sign in to report issues, track your complaints, and help improve your city.'}
          </p>

          {mode && (
            <label>
              Full name <span className="field-required">*</span>
              <div className="input-with-icon">
                <span className="input-icon-left"><User size={16} /></span>
                <input
                  value={fullName}
                  onChange={(e) => setFullName(e.target.value)}
                  placeholder="e.g. Aarav Sharma"
                  required
                  minLength={2}
                />
              </div>
              {fieldErrors.fullName && <span className="field-error-text">{fieldErrors.fullName}</span>}
            </label>
          )}

          <label>
            Email address <span className="field-required">*</span>
            <div className="input-with-icon">
              <span className="input-icon-left"><Mail size={16} /></span>
              <input
                type="email"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                placeholder="Enter your email address"
                required
              />
            </div>
            {fieldErrors.email && <span className="field-error-text">{fieldErrors.email}</span>}
          </label>

          {mode && (
            <label>
              Phone number <span className="field-required">*</span>
              <div className="input-with-icon">
                <span className="input-icon-left"><Phone size={16} /></span>
                <input
                  type="tel"
                  value={phone}
                  onChange={(e) => {
                    setPhone(e.target.value);
                    if (phoneError) setPhoneError('');
                  }}
                  placeholder="+919876543210"
                  required
                />
              </div>
              {(phoneError || fieldErrors.phone) && (
                <span className="field-error-text">{phoneError || fieldErrors.phone}</span>
              )}
              <small className="field-hint">
                Indian (+91) or international format (e.g. +919876543210 or 10-digit number)
              </small>
            </label>
          )}

          <label>
            Password <span className="field-required">*</span>
            <div className="password-input-wrap input-with-icon">
              <span className="input-icon-left"><Lock size={16} /></span>
              <input
                type={showPassword ? 'text' : 'password'}
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                placeholder={mode ? 'Minimum 8 characters' : 'Enter your password'}
                required
                minLength={mode ? 8 : 1}
              />
              <button
                type="button"
                className="password-toggle-btn"
                onClick={() => setShowPassword(!showPassword)}
                aria-label={showPassword ? 'Hide password' : 'Show password'}
                title={showPassword ? 'Hide password' : 'Show password'}
              >
                {showPassword ? <EyeOff size={18} /> : <Eye size={18} />}
              </button>
            </div>
            {fieldErrors.password && <span className="field-error-text">{fieldErrors.password}</span>}
          </label>

          <button className="btn btn-primary btn-wide" disabled={busy} style={{ marginTop: '6px', height: '44px' }}>
            {busy ? 'Please wait...' : mode ? 'Create account' : panel === 'admin' ? 'Sign in as Admin' : 'Sign in as User'}
          </button>

          {(mode || panel === 'user') && (
            <button
              type="button"
              className="btn btn-wide"
              disabled={busy}
              style={{ marginTop: '8px', height: '42px', border: '1px solid var(--border)', background: '#ffffff', color: 'var(--ink)' }}
              onClick={() => {
                const clientId = import.meta.env.VITE_GOOGLE_CLIENT_ID;
                const googleAccounts = (window as any).google?.accounts?.id;
                if (!clientId || !googleAccounts) {
                  toast.error('Google Sign-In requires VITE_GOOGLE_CLIENT_ID and Google Identity Services.');
                  return;
                }
                googleAccounts.initialize({
                  client_id: clientId,
                  callback: async (resp: any) => {
                    if (!resp?.credential) return;
                    setBusy(true);
                    try {
                      await loginWithGoogle(resp.credential);
                      toast.success('Welcome to CivicFix AI');
                      navigate('/');
                    } catch (err: any) {
                      toast.error(err.response?.data?.error?.message || 'Google Sign-In failed');
                    } finally {
                      setBusy(false);
                    }
                  },
                });
                googleAccounts.prompt();
              }}
            >
              Continue with Google
            </button>
          )}

          {panel === 'user' && (
            <button
              type="button"
              className="link-button"
              onClick={() => navigate(mode ? '/login' : '/register')}
            >
              {mode ? 'Already have an account? Log in' : 'New to CivicFix AI? Create an account'}
            </button>
          )}

          <div style={{ display: 'flex', justifyContent: 'center', gap: '1rem', fontSize: '0.85rem', marginTop: '0.75rem' }}>
            <a href="/privacy-policy">Privacy Policy</a>
            <span aria-hidden="true">·</span>
            <a href="/terms">Terms &amp; Conditions</a>
          </div>

          <div className="auth-skyline" aria-hidden="true">
            <svg viewBox="0 0 420 52" fill="none" xmlns="http://www.w3.org/2000/svg" width="100%" height="52">
              <path
                d="M0 51H420M18 51V36H34V28L42 22L50 28V36H64V51M78 51V26H92V18L102 10L112 18V26H126V51M142 51V32H164V20C164 14 172 10 178 10C184 10 192 14 192 20V32H214V51M228 51V24H244V14L254 6L264 14V24H280V51M296 51V34H316V22L326 14L336 22V34H356V51M370 51V38H388V30L396 24L404 30V38H414V51"
                stroke="#94a3b8"
                strokeWidth="1.2"
                strokeLinecap="round"
                strokeLinejoin="round"
              />
            </svg>
          </div>
        </form>
      </div>
    </div>
  );
}
