import { useEffect, useState, type FormEvent } from 'react';
import {
  AlertTriangle,
  KeyRound,
  Loader2,
  LogIn,
  MonitorCheck,
  ShieldCheck,
  Terminal,
} from 'lucide-react';
import { getAuthProviders, type AuthProviderDto } from '../../api/auth';
import { THIRD_PARTY_LICENSES_URL } from '../../api/config';
import { useAuthStore } from '../../store/authStore';

const SETUP_STEPS = [
  { icon: LogIn, label: 'Sign in', desc: 'Verify your account' },
  { icon: KeyRound, label: 'Create token', desc: 'One-click key issue' },
  { icon: MonitorCheck, label: 'Connect app', desc: 'Paste in desktop relay' },
] as const;

export function LoginGate() {
  const { loading, error, devSignIn } = useAuthStore();
  const [devCallsign, setDevCallsign] = useState('CommandOne');
  const [asAdmin, setAsAdmin] = useState(true);
  const [providers, setProviders] = useState<AuthProviderDto[] | null>(null);

  useEffect(() => {
    let cancelled = false;
    getAuthProviders()
      .then((list) => {
        if (!cancelled) setProviders(list);
      })
      .catch(() => {
        if (!cancelled) setProviders([]);
      });
    return () => {
      cancelled = true;
    };
  }, []);

  const handleDevSubmit = (e: FormEvent) => {
    e.preventDefault();
    void devSignIn(devCallsign.trim() || 'DevAdmin', asAdmin);
  };

  return (
    <div className="relative min-h-screen w-full tactical-grid-bg flex items-center justify-center p-4 overflow-hidden">
      {/* Subtle orbital range rings (purely architectural backdrop) */}
      <svg
        aria-hidden="true"
        viewBox="0 0 800 800"
        className="pointer-events-none absolute left-1/2 top-1/2 -translate-x-1/2 -translate-y-1/2 w-[920px] h-[920px] opacity-[0.07]"
      >
        <circle cx="400" cy="400" r="140" fill="none" stroke="#94a3b8" strokeWidth="1" />
        <circle
          cx="400"
          cy="400"
          r="250"
          fill="none"
          stroke="#94a3b8"
          strokeWidth="1"
          strokeDasharray="6 8"
        />
        <circle cx="400" cy="400" r="360" fill="none" stroke="#38bdf8" strokeWidth="1" />
        <line x1="40" y1="400" x2="760" y2="400" stroke="#94a3b8" strokeWidth="0.75" />
        <line x1="400" y1="40" x2="400" y2="760" stroke="#94a3b8" strokeWidth="0.75" />
      </svg>

      <div className="relative z-10 w-full max-w-md space-y-4">
        <div className="glass-panel-elevated rounded-xl p-7 space-y-6">
          {/* Brand Header */}
          <div className="flex flex-col items-center text-center space-y-3">
            <div className="flex items-center justify-center w-14 h-14 rounded-xl bg-[#0e1015] border border-white/[0.1] shadow-inner">
              <img
                src="/orb-logo.png"
                alt="ORB — Operational Relay Board"
                className="w-10 h-10 object-contain"
              />
            </div>
            <div className="space-y-1.5">
              <div className="inline-flex items-center gap-1.5 text-[11px] font-medium mono-telemetry text-[#64748b] uppercase tracking-widest">
                <span className="w-1.5 h-1.5 rounded-full bg-emerald-400" />
                Operational Relay Board
              </div>
              <h1 className="text-2xl font-semibold tracking-tight text-[#f1f5f9]">
                Sign in to ORB
              </h1>
              <p className="text-sm text-[#94a3b8] leading-relaxed max-w-xs mx-auto">
                Sign in to generate your desktop relay token or open fleet
                telemetry.
              </p>
            </div>
          </div>

          {error && (
            <div
              role="alert"
              className="flex items-start gap-2.5 rounded-lg bg-red-500/10 border border-red-500/25 px-3.5 py-2.5 text-xs text-red-200"
            >
              <AlertTriangle
                className="w-4 h-4 shrink-0 text-red-400 mt-0.5"
                strokeWidth={1.75}
              />
              <span>{error}</span>
            </div>
          )}

          {/* Enabled OAuth Provider Buttons */}
          <div className="space-y-2.5">
            {providers === null ? (
              <div className="flex items-center justify-center gap-2 py-3 text-xs text-[#64748b]">
                <Loader2 className="w-4 h-4 animate-spin" strokeWidth={1.75} />
                Loading sign-in options…
              </div>
            ) : providers.length === 0 ? (
              <div className="rounded-lg bg-[#0e1015] border border-dashed border-white/[0.12] px-4 py-3 text-center text-xs text-[#94a3b8]">
                No OAuth login providers are enabled on this server.
              </div>
            ) : (
              providers.map((provider) => {
                const isDiscord = provider.id === 'discord';
                return (
                  <a
                    key={provider.id}
                    href={provider.loginUrl}
                    className={
                      isDiscord
                        ? 'w-full flex items-center justify-center gap-2.5 rounded-lg bg-[#5865F2] hover:bg-[#4c58db] active:bg-[#414cc2] text-white font-medium text-sm py-3 px-4 transition-colors shadow-[inset_0_1px_0_rgba(255,255,255,0.16)]'
                        : 'w-full flex items-center justify-center gap-2.5 rounded-lg bg-sky-500 hover:bg-sky-400 active:bg-sky-600 text-[#0c0d10] font-medium text-sm py-3 px-4 transition-colors shadow-[inset_0_1px_0_rgba(255,255,255,0.2)]'
                    }
                  >
                    {isDiscord ? (
                      <LogIn className="w-4 h-4" strokeWidth={2} />
                    ) : (
                      <ShieldCheck className="w-4 h-4" strokeWidth={2} />
                    )}
                    Continue with {provider.name}
                  </a>
                );
              })
            )}
          </div>

          {/* 3-Step Flow Expectation */}
          <div className="grid grid-cols-3 gap-2 pt-5 border-t border-white/[0.075]">
            {SETUP_STEPS.map((step, i) => {
              const Icon = step.icon;
              return (
                <div key={step.label} className="text-center space-y-1">
                  <div className="mx-auto w-7 h-7 rounded-md bg-[#0e1015] border border-white/[0.08] flex items-center justify-center text-[#94a3b8]">
                    <Icon className="w-3.5 h-3.5" strokeWidth={1.6} />
                  </div>
                  <div className="text-[11px] font-medium text-[#f1f5f9]">
                    <span className="mono-telemetry text-[#64748b] mr-1">
                      {i + 1}.
                    </span>
                    {step.label}
                  </div>
                  <div className="text-[10.5px] text-[#64748b] leading-tight">
                    {step.desc}
                  </div>
                </div>
              );
            })}
          </div>
        </div>

        {/* Dev-Only Login Panel */}
        {import.meta.env.DEV && (
          <form
            onSubmit={handleDevSubmit}
            className="glass-panel rounded-xl p-4 border-dashed border-amber-500/25 space-y-3"
          >
            <div className="flex items-center justify-between">
              <span className="inline-flex items-center gap-1.5 text-xs font-medium text-amber-400">
                <Terminal className="w-3.5 h-3.5" strokeWidth={1.75} />
                Local dev login
              </span>
              <span className="text-[10.5px] mono-telemetry text-[#64748b]">
                POST /api/dev/login
              </span>
            </div>

            <div className="flex items-center gap-2">
              <input
                type="text"
                value={devCallsign}
                onChange={(e) => setDevCallsign(e.target.value)}
                placeholder="CommandOne"
                aria-label="Dev callsign"
                className="flex-1 min-w-0 rounded-lg bg-[#0e1015] border border-white/[0.09] focus:border-sky-400/50 px-3 py-2 text-xs text-[#f1f5f9] mono-telemetry placeholder:text-[#64748b]"
              />
              <button
                type="submit"
                disabled={loading}
                className="shrink-0 rounded-lg bg-[#171a22] hover:bg-white/[0.08] border border-white/[0.14] text-[#f1f5f9] font-medium text-xs py-2 px-3.5 transition-colors disabled:opacity-50 cursor-pointer"
              >
                {loading
                  ? 'Signing in…'
                  : asAdmin
                    ? 'Enter Admin'
                    : 'Enter Member'}
              </button>
            </div>

            <label className="flex items-center gap-2 text-xs text-[#94a3b8] cursor-pointer select-none">
              <input
                type="checkbox"
                checked={asAdmin}
                onChange={(e) => setAsAdmin(e.target.checked)}
                className="rounded border-white/[0.16] bg-[#0e1015] accent-sky-400"
              />
              Sign in with Admin privileges
            </label>
          </form>
        )}

        <div className="flex flex-col items-center gap-1.5 text-[11px] text-[#64748b]">
          <p>Authorized members only</p>
          <div className="flex items-center gap-3">
            <a href="#/privacy" className="hover:text-[#f1f5f9] transition-colors">
              Privacy Policy
            </a>
            <span aria-hidden="true">·</span>
            <a href="#/terms" className="hover:text-[#f1f5f9] transition-colors">
              Terms of Service
            </a>
            <span aria-hidden="true">·</span>
            <a
              href={THIRD_PARTY_LICENSES_URL}
              target="_blank"
              rel="noreferrer"
              className="hover:text-[#f1f5f9] transition-colors"
            >
              Third-party licenses
            </a>
          </div>
        </div>
      </div>
    </div>
  );
}
