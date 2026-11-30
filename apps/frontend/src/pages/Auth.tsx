import { FormEvent, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import toast from 'react-hot-toast';
import { useAuth } from '../context/AuthContext';

export default function AuthPage({ registerMode = false }: { registerMode?: boolean }) {
  const [search] = useSearchParams();
  const mode = registerMode || search.get('mode') === 'register';
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [fullName, setFullName] = useState('');
  const [phone, setPhone] = useState('');
  const [busy, setBusy] = useState(false);
  const { login, register } = useAuth();
  const navigate = useNavigate();

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    setBusy(true);
    try {
      const user = mode ? await register({ email, password, fullName, phone }) : await login(email, password);
      toast.success(mode ? 'Account created' : 'Welcome back');
      navigate(user.role === 'CITIZEN' ? '/' : user.role === 'WORKER' ? '/worker/tasks' : '/authority');
    } catch (error: any) {
      toast.error(error.response?.data?.error?.message || 'Authentication failed');
    } finally {
      setBusy(false);
    }
  };

  return <div className="auth-page">
    <div className="auth-art">
      <div className="auth-brand">CivicFix <span>AI</span></div>
      <h1>Better reporting.<br />Faster resolution.</h1>
      <p>AI-assisted civic complaints for cleaner, safer communities.</p>
    </div>
    <form className="auth-form" onSubmit={submit}>
      <h2>{mode ? 'Create your account' : 'Sign in to CivicFix'}</h2>
      {mode && <label>Full name<input value={fullName} onChange={(e) => setFullName(e.target.value)} required minLength={2} /></label>}
      <label>Email address<input type="email" value={email} onChange={(e) => setEmail(e.target.value)} required /></label>
      {mode && <label>Phone (optional)<input value={phone} onChange={(e) => setPhone(e.target.value)} placeholder="+91..." /></label>}
      <label>Password<input type="password" value={password} onChange={(e) => setPassword(e.target.value)} required minLength={mode ? 8 : 1} /></label>
      <button className="btn btn-primary btn-wide" disabled={busy}>{busy ? 'Please wait...' : mode ? 'Create account' : 'Sign in'}</button>
      <button type="button" className="link-button" onClick={() => navigate(mode ? '/login' : '/register')}>{mode ? 'Already have an account? Sign in' : 'New citizen? Create account'}</button>
    </form>
  </div>;
}
