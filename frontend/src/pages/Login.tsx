import { useState } from 'react';
import type { FormEvent } from 'react';
import { useDispatch, useSelector } from 'react-redux';
import { useNavigate } from 'react-router-dom';
import type { RootState } from '../store';
import { loginStart, loginSuccess, loginFailure } from '../store/slices/authSlice';
import { authAPI, apiError } from '../services/api';
import { Gem, AlertCircle, Info } from 'lucide-react';

export default function Login() {
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState('');

  const dispatch = useDispatch();
  const navigate = useNavigate();
  const { loading } = useSelector((state: RootState) => state.auth);
  const store = useSelector((state: RootState) => state.settings.public);
  const setupPending = !store?.setup_completed;

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setError('');
    dispatch(loginStart());
    try {
      const res = await authAPI.login(email, password);
      dispatch(loginSuccess({ user: res.data.user, token: res.data.token }));
      navigate(setupPending ? '/setup' : '/');
    } catch (err: any) {
      const msg = apiError(err, 'Sign-in failed.');
      setError(msg);
      dispatch(loginFailure(msg));
    }
  };

  return (
    <div className="auth-container">
      <div className="auth-hero">
        <div className="auth-hero-content">
          <h1>{store?.business_name || 'InVenTO.'}</h1>
          <p>{store?.tagline || (store?.business_name ? `Store management${store.city ? ` · ${store.city}` : ''}` : 'Smart management for jewellery stores.')}</p>
          {store?.business_name && <p style={{ fontSize: '0.8rem', opacity: 0.6, marginTop: 24 }}>Powered by InVenTO</p>}
        </div>
      </div>

      <div className="auth-form-wrapper">
        <div className="auth-card">
          <div style={{ marginBottom: '32px' }}>
            {store?.logo
              ? <img src={store.logo} alt="" style={{ width: 56, height: 56, objectFit: 'contain', borderRadius: 12 }} />
              : <Gem size={40} color="var(--gold-400)" />}
            <h2 style={{ marginTop: '16px' }}>Welcome back</h2>
          </div>

          {setupPending && (
            <div className="alert-banner info" style={{ marginBottom: 20 }}>
              <Info size={16} />
              <span>Sign in as an admin to finish setting up your store.</span>
            </div>
          )}

          <form onSubmit={handleSubmit}>
            {error && (
              <div className="alert-banner error" style={{ marginBottom: 20 }}>
                <AlertCircle size={16} />
                <span>{error}</span>
              </div>
            )}

            <div className="form-group">
              <label htmlFor="email" className="form-label">Email address</label>
              <input id="email" name="email" className="form-input" type="email" value={email}
                onChange={e => setEmail(e.target.value)} required autoComplete="username" autoFocus />
            </div>

            <div className="form-group">
              <label htmlFor="password" className="form-label">Password</label>
              <input id="password" name="password" className="form-input" type="password" value={password}
                onChange={e => setPassword(e.target.value)} required autoComplete="current-password" />
            </div>

            <button className="btn btn-primary" type="submit" disabled={loading} style={{ width: '100%' }}>
              {loading ? 'Signing in…' : 'Sign in'}
            </button>
          </form>
        </div>
      </div>
    </div>
  );
}
