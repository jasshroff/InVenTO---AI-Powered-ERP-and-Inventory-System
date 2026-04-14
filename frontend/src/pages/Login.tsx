import { useState } from 'react';
import type { FormEvent } from 'react';
import { useDispatch, useSelector } from 'react-redux';
import { useNavigate } from 'react-router-dom';
import type { RootState } from '../store';
import { loginStart, loginSuccess, loginFailure } from '../store/slices/authSlice';
import { authAPI } from '../services/api';
import { Gem, AlertCircle } from 'lucide-react';

export default function Login() {
  const [email, setEmail] = useState('admin@invento.com');
  const [password, setPassword] = useState('admin123');
  const [error, setError] = useState('');
  
  const dispatch = useDispatch();
  const navigate = useNavigate();
  const { loading } = useSelector((state: RootState) => state.auth);

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setError('');
    dispatch(loginStart());

    try {
      const res = await authAPI.login(email, password);
      
      // Successfully authenticated
      dispatch(loginSuccess({ 
        user: res.data.user, 
        token: res.data.token 
      }));
      
      // Navigate to home/dashboard
      navigate('/');
    } catch (err: any) {
      const msg = err.response?.data?.error || err.response?.data?.message || 'Connection failed. Check backend.';
      setError(msg);
      dispatch(loginFailure(msg));
      console.error("Login Error:", msg);
    }
  };

  return (
    <div className="auth-container">
      <div className="auth-hero">
        <div className="auth-hero-content">
          <h1>InVenTO.</h1>
          <p>Enterprise management suite for Shree Gopaldas Vallabhdas Jewellers.</p>
        </div>
      </div>

      <div className="auth-form-wrapper">
        <div className="auth-card">
          <div style={{ marginBottom: '32px' }}>
            <Gem size={40} color="var(--gold-400)" />
            <h2 style={{ marginTop: '16px' }}>Welcome back</h2>
          </div>

          <form onSubmit={handleSubmit}>
            {error && (
              <div style={{
                background: 'rgba(239, 68, 68, 0.1)', border: '1px solid #ef444433',
                borderRadius: '8px', padding: '12px', marginBottom: '20px',
                color: '#ef4444', display: 'flex', alignItems: 'center', gap: '8px'
              }}>
                <AlertCircle size={16} />
                <span style={{ fontSize: '0.85rem' }}>{error}</span>
              </div>
            )}

            <div className="form-group">
              <label htmlFor="email">Email Address</label>
              <input 
                id="email"
                name="email"
                className="form-input" 
                type="email" 
                value={email} 
                onChange={e => setEmail(e.target.value)} 
                required 
                autoComplete="email"
              />
            </div>

            <div className="form-group">
              <label htmlFor="password">Password</label>
              <input 
                id="password"
                name="password"
                className="form-input" 
                type="password" 
                value={password} 
                onChange={e => setPassword(e.target.value)} 
                required 
                autoComplete="current-password"
              />
            </div>

            <button className="btn btn-primary" type="submit" disabled={loading} style={{ width: '100%' }}>
              {loading ? 'Authenticating...' : 'Sign In Securely'}
            </button>
          </form>
        </div>
      </div>
    </div>
  );
}