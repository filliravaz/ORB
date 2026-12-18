import { useState, type FormEvent } from 'react';
import { Shield, Terminal, LogIn, AlertTriangle } from 'lucide-react';
import { getDiscordLoginUrl } from '../../api/auth';
import { useAuthStore } from '../../store/authStore';

export function LoginGate() {
  const { loading, error, devSignIn } = useAuthStore();
  const [devCallsign, setDevCallsign] = useState('CommandOne');
  const [asAdmin, setAsAdmin] = useState(true);

  const handleDevSubmit = (e: FormEvent) => {
    e.preventDefault();
    void devSignIn(devCallsign.trim() || 'DevAdmin', asAdmin);
  };

  return (
    <div className="min-h-screen w-full tactical-grid-bg flex items-center justify-center p-4">
      <div className="w-full max-w-md glass-panel-elevated rounded-xl p-7 space-y-6">
        <div className="flex flex-col items-center text-center space-y-3">
          <div className="relative flex items-center justify-center w-20 h-20 rounded-2xl bg-slate-950/80 border border-sky-400/30 shadow-[0_0_30px_-6px_rgba(56,189,248,0.45)]">
            <img
              src="/orb-logo.png"
              alt="ORB — Operational Relay Board"
              className="w-14 h-14 object-contain"
            />
          </div>
          <div>
            <div className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full bg-sky-500/10 border border-sky-400/25 text-[11px] uppercase tracking-[0.2em] text-sky-300 font-semibold mb-2">
              <Shield className="w-3 h-3" />
              Operational Relay Board
            </div>
            <h1 className="text-2xl font-bold tracking-tight text-slate-100">
              Fleetview Command Link
            </h1>
            <p className="text-xs text-slate-400 mt-1.5 leading-relaxed">
              Verified Discord guild authentication required to issue relay
              tokens or monitor live fleet telemetry.
            </p>
          </div>
        </div>

        {error && (
          <div className="flex items-start gap-2.5 rounded-lg bg-red-500/10 border border-red-500/30 px-3.5 py-2.5 text-xs text-red-300">
            <AlertTriangle className="w-4 h-4 shrink-0 text-red-400 mt-0.5" />
            <span>{error}</span>
          </div>
        )}

        <div className="space-y-3">
          <a
            href={getDiscordLoginUrl()}
            className="w-full flex items-center justify-center gap-2.5 rounded-lg bg-[#5865F2] hover:bg-[#4752C4] active:bg-[#3c45a5] text-white font-semibold text-sm py-3 px-4 transition-colors shadow-[0_0_20px_-4px_rgba(88,101,242,0.5)]"
          >
            <LogIn className="w-4 h-4" />
            Sign in with Discord
          </a>
        </div>

        {import.meta.env.DEV && (
          <form
            onSubmit={handleDevSubmit}
            className="pt-5 border-t border-sky-400/15 space-y-3"
          >
            <div className="flex items-center justify-between">
              <span className="inline-flex items-center gap-1.5 text-[11px] uppercase tracking-wider font-semibold text-amber-400">
                <Terminal className="w-3.5 h-3.5" />
                Dev Admin Login
              </span>
              <span className="text-[10px] mono-telemetry text-slate-500">
                POST /api/dev/login
              </span>
            </div>

            <div className="space-y-2">
              <label className="block">
                <span className="text-[11px] text-slate-400 block mb-1">
                  Callsign
                </span>
                <input
                  type="text"
                  value={devCallsign}
                  onChange={(e) => setDevCallsign(e.target.value)}
                  placeholder="CommandOne"
                  className="w-full rounded-lg bg-slate-950/80 border border-slate-700/80 focus:border-sky-400/60 focus:outline-none px-3 py-2 text-sm text-slate-100 mono-telemetry"
                />
              </label>

              <label className="flex items-center gap-2 text-xs text-slate-300 cursor-pointer select-none">
                <input
                  type="checkbox"
                  checked={asAdmin}
                  onChange={(e) => setAsAdmin(e.target.checked)}
                  className="rounded border-slate-600 bg-slate-900 text-sky-400 focus:ring-sky-500"
                />
                Sign in with Admin privileges
              </label>
            </div>

            <button
              type="submit"
              disabled={loading}
              className="w-full rounded-lg bg-amber-500/15 hover:bg-amber-500/25 border border-amber-400/40 text-amber-300 font-semibold text-xs uppercase tracking-wider py-2.5 px-4 transition-colors disabled:opacity-50 cursor-pointer"
            >
              {loading
                ? 'Authenticating...'
                : asAdmin
                  ? 'Sign in as Dev Admin'
                  : 'Sign in as Dev Member'}
            </button>
          </form>
        )}

        <div className="text-center text-[10px] text-slate-500 tracking-wide">
          ORB Telemetry System · Authorized Personnel Only
        </div>
      </div>
    </div>
  );
}
