import { useState } from 'react';
import { ArrowRight } from 'lucide-react';
import { supabase } from '../lib/supabase.js';

export function Login({ onAuthenticated }) {
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);

  async function handleSubmit(e) {
    e.preventDefault();
    setError('');
    if (!supabase) {
      setError('Supabase environment variables (VITE_SUPABASE_URL / VITE_SUPABASE_ANON_KEY) are missing.');
      return;
    }
    setLoading(true);
    try {
      const { error: signErr } = await supabase.auth.signInWithPassword({ email, password });
      if (signErr) throw signErr;
      onAuthenticated();
    } catch (err) {
      setError(err.message || 'Sign-in failed.');
    } finally {
      setLoading(false);
    }
  }

  return (
    <main className="grid min-h-screen overflow-x-hidden bg-slate-50 lg:grid-cols-[44%_56%]">
      <section className="flex items-center justify-center bg-gradient-to-br from-[#f4f7fb] to-[#eaf0f7] px-5 py-8 sm:px-8 lg:px-10">
        <div className="w-full max-w-[440px] rounded-2xl border border-slate-200/80 bg-white p-8 shadow-[0_12px_40px_-12px_rgba(15,23,42,0.08)] sm:p-10">
          <div className="flex items-center gap-2.5" aria-label="ResQShip">
            <svg aria-hidden="true" className="h-9 w-9 shrink-0" viewBox="0 0 40 40" fill="none" xmlns="http://www.w3.org/2000/svg">
              <path d="M10 14.5 20 9l10 5.5v11L20 31l-10-5.5v-11Z" stroke="#0A1428" strokeWidth="2.2" strokeLinejoin="round" />
              <path d="m10 14.5 10 5.7 10-5.7M20 20.2V31M15.3 11.6l9.8 5.6" stroke="#0A1428" strokeWidth="2.2" strokeLinejoin="round" />
              <path d="M7.5 23.8c.7 5.7 5.4 9.7 11.4 9.7 4.3 0 8-2.1 10-5.3" stroke="#2563EB" strokeWidth="2.3" strokeLinecap="round" />
              <path d="m26.4 27.3 2.9.9-.4-3" stroke="#2563EB" strokeWidth="2.3" strokeLinecap="round" strokeLinejoin="round" />
            </svg>
            <span className="text-lg font-bold tracking-tight text-slate-900">ResQShip</span>
          </div>

          <div className="mt-9">
            <h1 className="text-2xl font-semibold tracking-tight text-slate-900">ResQShip Ops Console</h1>
            <p className="mt-1.5 text-sm text-slate-500">Every failed delivery deserves another chance.</p>
          </div>

          <form onSubmit={handleSubmit} className="mt-8 space-y-5">
            <div>
              <label className="mb-1.5 block text-sm font-medium text-slate-700" htmlFor="email">Email</label>
              <input
                id="email"
                type="email"
                required
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                className="h-11 w-full rounded-lg border border-slate-200 bg-white px-3.5 text-sm text-slate-900 outline-none transition focus:border-blue-500 focus:ring-2 focus:ring-blue-500/20"
                placeholder="ops@resqship.com"
              />
            </div>
            <div>
              <div className="mb-1.5 flex items-center justify-between gap-3">
                <label className="text-sm font-medium text-slate-700" htmlFor="password">Password</label>
              </div>
              <input
                id="password"
                type="password"
                required
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                className="h-11 w-full rounded-lg border border-slate-200 bg-white px-3.5 text-sm text-slate-900 outline-none transition focus:border-blue-500 focus:ring-2 focus:ring-blue-500/20"
              />
            </div>
            {error && (
              <div className="rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-xs text-rose-700">
                {error}
              </div>
            )}
            <button
              type="submit"
              disabled={loading}
              className="flex h-11 w-full items-center justify-center gap-2 rounded-lg bg-[#0a1428] text-sm font-medium text-white transition-colors hover:bg-[#132240] disabled:cursor-not-allowed disabled:opacity-50"
            >
              {loading ? 'Signing in...' : <><span>Sign in</span><ArrowRight className="h-4 w-4" aria-hidden="true" /></>}
            </button>
          </form>

          <p className="mt-8 text-center text-[11px] text-slate-400">
            Powered by ResQShip <span aria-hidden="true">·</span> Terms of Service <span aria-hidden="true">·</span> Privacy Policy
          </p>
        </div>
      </section>

      <section className="hidden items-center justify-center bg-gradient-to-br from-white to-slate-50 p-12 lg:flex">
        <img
          src="/images/delivery-recovery-illustration.png"
          alt="ResQShip delivery recovery route illustration"
          className="h-auto w-full max-w-[780px] select-none object-contain"
          draggable="false"
        />
      </section>
    </main>
  );
}
