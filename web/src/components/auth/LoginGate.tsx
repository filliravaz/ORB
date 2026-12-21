import { useState, type FormEvent } from 'react';
import { Terminal, LogIn, AlertTriangle } from 'lucide-react';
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
      <div className="w-full max-w-md glass-panel-elevated rounded-lg p-6 space-y-6">
        <div className="flex flex-col items-center text-center space-y-3">
          <div className="flex items-center justify-center w-16 h-16 rounded-lg bg-[#141415] border border-white/[0.08]">
            <img
              src="/orb-logo.png"
              alt="ORB — Operational Relay Board"
              className="w-12 h-12 object-contain"
            />
          </div>
          <div>
            <h1 className="text-xl font-semibold text-[#ededed]">
              Fleetview Command Link
            </h1>
            <p className="text-xs text-[#a1a1a6] mt-2 leading-relaxed">
              Verified Discord guild authentication required to issue relay
              tokens or monitor live fleet telemetry
            </p>
          </div>
        </div>

        {error && (
          <div className="flex items-start gap-2 rounded-md bg-red-500/10 border border-red-500/25 px-3 py-2 text-xs text-red-300">
            <AlertTriangle className="w-4 h-4 shrink-0 text-red-400 mt-0.5" strokeWidth={1.5} />
            <span>{error}</span>
          </div>
        )}

        <div className="space-y-3">
          <a
            href={getDiscordLoginUrl()}
            className="w-full flex items-center justify-center gap-2 rounded-md bg-[#5865F2] hover:bg-[#4752C4] active:bg-[#3c45a5] text-white font-medium text-sm py-2.5 px-4 transition-colors"
          >
            <LogIn className="w-4 h-4" strokeWidth={1.5} />
            Sign in with Discord
          </a>
        </div>

        {import.meta.env.DEV && (
          <form
            onSubmit={handleDevSubmit}
            className="pt-4 border-t border-white/[0.08] space-y-3"
          >
            <div className="flex items-center justify-between">
              <span className="inline-flex items-center gap-1.5 text-xs font-medium text-amber-400">
                <Terminal className="w-3.5 h-3.5" strokeWidth={1.5} />
                Dev admin login
              </span>
              <span className="text-[11px] mono-telemetry text-[#85858b]">
                POST /api/dev/login
              </span>
            </div>

            <div className="space-y-2">
              <label className="block">
                <span className="text-xs text-[#a1a1a6] block mb-1">
                  Callsign
                </span>
                <input
                  type="text"
                  value={devCallsign}
                  onChange={(e) => setDevCallsign(e.target.value)}
                  placeholder="CommandOne"
                  className="w-full rounded-md bg-[#141415] border border-white/[0.08] focus:border-sky-400/50 px-3 py-2 text-sm text-[#ededed] mono-telemetry"
                />
              </label>

              <label className="flex items-center gap-2 text-xs text-[#a1a1a6] cursor-pointer select-none">
                <input
                  type="checkbox"
                  checked={asAdmin}
                  onChange={(e) => setAsAdmin(e.target.checked)}
                  className="rounded border-white/[0.16] bg-[#141415] text-sky-400 focus:ring-sky-400"
                />
                Sign in with Admin privileges
              </label>
            </div>

            <button
              type="submit"
              disabled={loading}
              className="w-full rounded-md bg-[#232325] hover:bg-white/[0.08] border border-white/[0.16] text-[#ededed] font-medium text-xs py-2 px-4 transition-colors disabled:opacity-50 cursor-pointer"
            >
              {loading
                ? 'Authenticating'
                : asAdmin
                  ? 'Sign in as dev admin'
                  : 'Sign in as dev member'}
            </button>
          </form>
        )}

        <div className="text-center text-[11px] text-[#85858b]">
          ORB telemetry system · Authorized personnel only
        </div>
      </div>
    </div>
  );
}
