import { useEffect, useState } from 'react';
import {
  Check,
  Copy,
  Gamepad2,
  KeyRound,
  Monitor,
  Pause,
  Play,
  Radio,
  RotateCcw,
  Server,
} from 'lucide-react';
import {
  getPublicServerConfig,
  resolvePublicGrpcAddress,
} from '../../api/config';

interface StepMeta {
  id: number;
  shortLabel: string;
  title: string;
  caption: string;
  durationMs: number;
}

const STEPS: StepMeta[] = [
  {
    id: 0,
    shortLabel: '1. Token & URL',
    title: 'Copy your relay token & server URL',
    caption:
      'In this dashboard, create a personal relay token and copy the live gRPC relay address.',
    durationMs: 4800,
  },
  {
    id: 1,
    shortLabel: '2. Connect Relay',
    title: 'Paste token & URL in ORB Control Center',
    caption:
      'Open Connection → Relay account, paste both values, and click Save until ORB Relay turns ONLINE.',
    durationMs: 5400,
  },
  {
    id: 2,
    shortLabel: '3. SC Options',
    title: 'Enable telemetry in Star Citizen',
    caption:
      'Set Borderless Windowed, turn on Local Telemetry (127.0.0.1:2942), and copy the passphrase.',
    durationMs: 5000,
  },
  {
    id: 3,
    shortLabel: '4. Link SC',
    title: 'Paste passphrase & click LINK SC',
    caption:
      'In Connection → Star Citizen link, paste the passphrase and click LINK SC. Both links turn ONLINE.',
    durationMs: 5400,
  },
];

const TICK_MS = 100;

function prefersReducedMotion(): boolean {
  if (typeof window === 'undefined' || !window.matchMedia) return false;
  return window.matchMedia('(prefers-reduced-motion: reduce)').matches;
}

interface ClientSetupAnimationProps {
  /** Optional explicit relay address; defaults to the server's public gRPC address. */
  relayAddress?: string;
  /** Compact mode slightly tightens vertical padding for embedded cards. */
  compact?: boolean;
}

export function ClientSetupAnimation({
  relayAddress: relayAddressProp,
  compact = false,
}: ClientSetupAnimationProps) {
  const [fetchedAddress, setFetchedAddress] = useState<string>(() =>
    resolvePublicGrpcAddress(''),
  );
  const [playback, setPlayback] = useState({ stepIndex: 0, elapsedMs: 0 });
  const [playing, setPlaying] = useState(() => !prefersReducedMotion());

  const { stepIndex, elapsedMs } = playback;

  useEffect(() => {
    if (relayAddressProp) return;
    let cancelled = false;
    void getPublicServerConfig().then((cfg) => {
      if (!cancelled) {
        setFetchedAddress(
          resolvePublicGrpcAddress(
            cfg.publicGrpcAddress,
            cfg.grpcPort,
            undefined,
            cfg.grpcTls,
          ),
        );
      }
    });
    return () => {
      cancelled = true;
    };
  }, [relayAddressProp]);

  const resolvedAddress = relayAddressProp || fetchedAddress;

  const currentStep = STEPS[stepIndex];
  const progress = Math.min(1, elapsedMs / currentStep.durationMs);

  useEffect(() => {
    if (!playing) return;
    const id = window.setInterval(() => {
      setPlayback((prev) => {
        const nextElapsed = prev.elapsedMs + TICK_MS;
        if (nextElapsed >= STEPS[prev.stepIndex].durationMs) {
          return {
            stepIndex: (prev.stepIndex + 1) % STEPS.length,
            elapsedMs: 0,
          };
        }
        return { stepIndex: prev.stepIndex, elapsedMs: nextElapsed };
      });
    }, TICK_MS);
    return () => window.clearInterval(id);
  }, [playing]);

  const selectStep = (idx: number) => {
    // When paused, jump to the completed phase of that step so users can inspect the result.
    setPlayback({
      stepIndex: idx,
      elapsedMs: playing ? 0 : Math.round(STEPS[idx].durationMs * 0.78),
    });
  };

  const handleRestart = () => {
    setPlayback({ stepIndex: 0, elapsedMs: 0 });
    setPlaying(true);
  };

  // Phase booleans drive the animated state transitions inside each scene.
  const relayConnected =
    stepIndex > 1 || (stepIndex === 1 && progress >= 0.72);
  const scConnected = stepIndex === 3 && progress >= 0.68;

  return (
    <div className="rounded-xl border border-white/[0.1] bg-[#0b0c10] overflow-hidden shadow-[0_12px_32px_rgba(0,0,0,0.4)]">
      {/* Live 3-Node Architecture Strip */}
      <div className="px-3.5 py-2.5 border-b border-white/[0.075] bg-[#101218] flex items-center justify-between gap-2 overflow-x-auto">
        <div className="flex items-center gap-1.5 sm:gap-2.5 min-w-0 w-full justify-between">
          {/* Node 1: Star Citizen */}
          <div
            className={`flex items-center gap-1.5 px-2 py-1 rounded-md border text-[11px] shrink-0 transition-colors duration-300 ${
              scConnected
                ? 'bg-emerald-500/12 border-emerald-500/35 text-emerald-200'
                : stepIndex === 2
                  ? 'bg-sky-500/12 border-sky-400/35 text-sky-200'
                  : 'bg-[#0e1015] border-white/[0.08] text-[#94a3b8]'
            }`}
          >
            <Gamepad2 className="w-3.5 h-3.5 shrink-0" strokeWidth={1.75} />
            <span className="font-medium">Star Citizen</span>
            <span className="hidden md:inline mono-telemetry text-[10px] opacity-70">
              :2942
            </span>
          </div>

          {/* Link 1: SC -> Client */}
          <SignalBridge
            active={scConnected}
            pulsing={stepIndex === 3 && !scConnected}
            label="Local gRPC"
          />

          {/* Node 2: ORB Desktop Client */}
          <div
            className={`flex items-center gap-1.5 px-2 py-1 rounded-md border text-[11px] shrink-0 transition-colors duration-300 ${
              scConnected && relayConnected
                ? 'bg-emerald-500/12 border-emerald-500/35 text-emerald-200'
                : stepIndex === 1 || stepIndex === 3
                  ? 'bg-sky-500/12 border-sky-400/35 text-sky-200'
                  : 'bg-[#0e1015] border-white/[0.08] text-[#f1f5f9]'
            }`}
          >
            <Monitor className="w-3.5 h-3.5 shrink-0" strokeWidth={1.75} />
            <span className="font-medium">ORB Client</span>
          </div>

          {/* Link 2: Client -> Relay */}
          <SignalBridge
            active={relayConnected}
            pulsing={stepIndex === 1 && !relayConnected}
            label="TLS gRPC"
          />

          {/* Node 3: ORB Relay Server */}
          <div
            className={`flex items-center gap-1.5 px-2 py-1 rounded-md border text-[11px] shrink-0 transition-colors duration-300 ${
              relayConnected
                ? 'bg-emerald-500/12 border-emerald-500/35 text-emerald-200'
                : stepIndex === 0
                  ? 'bg-sky-500/12 border-sky-400/35 text-sky-200'
                  : 'bg-[#0e1015] border-white/[0.08] text-[#94a3b8]'
            }`}
          >
            <Server className="w-3.5 h-3.5 shrink-0" strokeWidth={1.75} />
            <span className="font-medium">ORB Relay</span>
          </div>
        </div>
      </div>

      {/* Animated Viewport Stage */}
      <div
        className={`relative bg-[#090a0e] px-3.5 sm:px-5 ${
          compact ? 'py-3.5' : 'py-4 sm:py-5'
        }`}
      >
        <div className="min-h-[268px] sm:min-h-[276px] flex flex-col justify-center">
          {stepIndex === 0 && (
            <SceneWebsiteToken
              progress={progress}
              relayAddress={resolvedAddress}
            />
          )}
          {stepIndex === 1 && (
            <SceneClientRelay
              progress={progress}
              relayAddress={resolvedAddress}
            />
          )}
          {stepIndex === 2 && <SceneStarCitizenOptions progress={progress} />}
          {stepIndex === 3 && (
            <SceneClientScLink
              progress={progress}
              relayAddress={resolvedAddress}
            />
          )}
        </div>
      </div>

      {/* Caption + Playback & Step Controls */}
      <div className="px-3.5 sm:px-4 py-3 border-t border-white/[0.075] bg-[#101218] space-y-2.5">
        <div className="flex items-start justify-between gap-3">
          <div className="min-w-0 space-y-0.5">
            <div className="flex items-center gap-2">
              <span className="inline-flex items-center px-1.5 py-0.5 rounded bg-sky-500/15 border border-sky-400/30 text-[10px] font-semibold mono-telemetry text-sky-300">
                STEP {stepIndex + 1}/{STEPS.length}
              </span>
              <span className="text-xs font-semibold text-[#f1f5f9] truncate">
                {currentStep.title}
              </span>
            </div>
            <p className="text-[11.5px] text-[#94a3b8] leading-snug">
              {currentStep.caption}
            </p>
          </div>

          <div className="flex items-center gap-1.5 shrink-0">
            <button
              type="button"
              onClick={() => setPlaying((p) => !p)}
              aria-label={playing ? 'Pause walkthrough' : 'Play walkthrough'}
              title={playing ? 'Pause' : 'Play'}
              className="inline-flex items-center gap-1 rounded-md bg-[#171a22] hover:bg-white/[0.08] border border-white/[0.1] px-2.5 py-1.5 text-[11px] font-medium text-[#f1f5f9] transition-colors cursor-pointer"
            >
              {playing ? (
                <Pause className="w-3 h-3 text-sky-400" strokeWidth={2} />
              ) : (
                <Play className="w-3 h-3 text-sky-400" strokeWidth={2} />
              )}
              <span className="hidden sm:inline">
                {playing ? 'Pause' : 'Play'}
              </span>
            </button>
            <button
              type="button"
              onClick={handleRestart}
              aria-label="Restart walkthrough"
              title="Restart from step 1"
              className="p-1.5 rounded-md bg-[#171a22] hover:bg-white/[0.08] border border-white/[0.1] text-[#94a3b8] hover:text-[#f1f5f9] transition-colors cursor-pointer"
            >
              <RotateCcw className="w-3.5 h-3.5" strokeWidth={1.75} />
            </button>
          </div>
        </div>

        {/* Step Scrubber Pills */}
        <div
          className="grid grid-cols-2 sm:grid-cols-4 gap-1.5"
          role="tablist"
          aria-label="Setup walkthrough steps"
        >
          {STEPS.map((step, i) => {
            const isActive = i === stepIndex;
            const isDone = i < stepIndex;
            const barWidth = isActive
              ? `${Math.round(progress * 100)}%`
              : isDone
                ? '100%'
                : '0%';

            return (
              <button
                key={step.id}
                type="button"
                role="tab"
                aria-selected={isActive}
                onClick={() => selectStep(i)}
                className={`relative overflow-hidden rounded-md px-2.5 py-1.5 text-left border transition-colors cursor-pointer ${
                  isActive
                    ? 'bg-sky-500/12 border-sky-400/40 text-sky-200'
                    : 'bg-[#0e1015] border-white/[0.07] text-[#94a3b8] hover:text-[#f1f5f9] hover:border-white/[0.14]'
                }`}
              >
                <span className="block text-[10.5px] font-medium truncate">
                  {step.shortLabel}
                </span>
                <span
                  aria-hidden="true"
                  className="absolute left-0 bottom-0 h-[2px] bg-sky-400 transition-[width] duration-100 ease-linear"
                  style={{ width: barWidth }}
                />
              </button>
            );
          })}
        </div>
      </div>
    </div>
  );
}

/* -------------------------------------------------------------------------- */
/* Animated Signal Bridge between nodes                                       */
/* -------------------------------------------------------------------------- */

function SignalBridge({
  active,
  pulsing,
  label,
}: {
  active: boolean;
  pulsing: boolean;
  label: string;
}) {
  return (
    <div className="flex-1 min-w-[44px] flex flex-col items-center gap-0.5">
      <span
        className={`text-[9.5px] mono-telemetry leading-none ${
          active
            ? 'text-emerald-400'
            : pulsing
              ? 'text-sky-300'
              : 'text-[#64748b]'
        }`}
      >
        {label}
      </span>
      <div className="relative w-full h-1.5 flex items-center">
        <div
          className={`w-full h-[2px] rounded-full transition-colors duration-300 ${
            active
              ? 'bg-emerald-500/40'
              : pulsing
                ? 'bg-sky-500/30'
                : 'bg-white/[0.08]'
          }`}
        />
        {active && (
          <span
            aria-hidden="true"
            className="orb-signal-dot absolute left-0 w-2 h-1.5 rounded-full bg-emerald-400 shadow-[0_0_8px_rgba(52,211,153,0.9)]"
          />
        )}
        {!active && pulsing && (
          <span
            aria-hidden="true"
            className="orb-signal-dot absolute left-0 w-2 h-1.5 rounded-full bg-sky-400 shadow-[0_0_8px_rgba(56,189,248,0.85)]"
          />
        )}
      </div>
    </div>
  );
}

/* -------------------------------------------------------------------------- */
/* Scene 1: Website — Create & Copy Relay Token + Copy Relay URL              */
/* -------------------------------------------------------------------------- */

function SceneWebsiteToken({
  progress,
  relayAddress,
}: {
  progress: number;
  relayAddress: string;
}) {
  const tokenCreated = progress >= 0.28;
  const tokenCopied = progress >= 0.56;
  const urlCopied = progress >= 0.82;

  return (
    <div className="rounded-lg border border-white/[0.1] bg-[#12141a] overflow-hidden shadow-lg">
      {/* Mini Browser Chrome */}
      <div className="px-3 py-1.5 border-b border-white/[0.075] bg-[#0e1015] flex items-center justify-between gap-2">
        <div className="flex items-center gap-1.5">
          <span className="w-2 h-2 rounded-full bg-white/15" />
          <span className="w-2 h-2 rounded-full bg-white/15" />
          <span className="w-2 h-2 rounded-full bg-white/15" />
          <span className="ml-2 text-[10.5px] mono-telemetry text-[#94a3b8]">
            ORB Web Dashboard · Relay Tokens
          </span>
        </div>
        <span className="text-[10px] mono-telemetry text-sky-400">STEP 1</span>
      </div>

      <div className="p-3.5 sm:p-4 space-y-3">
        {/* Token Creation Row */}
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <KeyRound className="w-3.5 h-3.5 text-sky-400" strokeWidth={1.75} />
            <span className="text-xs font-medium text-[#f1f5f9]">
              Your relay token
            </span>
          </div>
          <span
            className={`inline-flex items-center gap-1.5 rounded-md px-2.5 py-1 text-[11px] font-medium transition-all duration-200 ${
              !tokenCreated
                ? 'bg-sky-500 text-[#0c0d10] ring-2 ring-sky-400/60 scale-[1.03]'
                : 'bg-sky-500/20 text-sky-300 border border-sky-400/30'
            }`}
          >
            {tokenCreated ? 'Token created' : '+ Create relay token'}
          </span>
        </div>

        {/* Revealed Token Box */}
        <div
          className={`rounded-lg border p-2.5 transition-all duration-300 ${
            tokenCreated
              ? 'bg-emerald-500/[0.06] border-emerald-500/35 opacity-100 translate-y-0'
              : 'bg-[#0e1015] border-dashed border-white/[0.08] opacity-45'
          }`}
        >
          <div className="flex items-center justify-between gap-2">
            <code className="text-[11px] mono-telemetry text-[#f1f5f9] truncate">
              {tokenCreated
                ? 'orb_live_7f3c9a2e4b8d1056f2a9c4e18b73'
                : 'Click "Create relay token" to generate…'}
            </code>
            <span
              className={`shrink-0 inline-flex items-center gap-1 rounded px-2 py-1 text-[10.5px] font-medium transition-all duration-200 ${
                tokenCopied
                  ? 'bg-emerald-500/25 text-emerald-200 border border-emerald-400/45'
                  : tokenCreated
                    ? 'bg-emerald-500/15 text-emerald-300 border border-emerald-400/30 ring-2 ring-emerald-400/50'
                    : 'bg-[#171a22] text-[#64748b] border border-white/[0.08]'
              }`}
            >
              {tokenCopied ? (
                <>
                  <Check className="w-3 h-3" strokeWidth={2.2} />
                  Copied
                </>
              ) : (
                <>
                  <Copy className="w-3 h-3" strokeWidth={1.75} />
                  Copy
                </>
              )}
            </span>
          </div>
        </div>

        {/* Live Relay Endpoint Row */}
        <div className="space-y-1">
          <div className="text-[10.5px] text-[#94a3b8]">
            gRPC Relay Endpoint
          </div>
          <div className="flex items-center justify-between gap-2 rounded-lg bg-[#0e1015] border border-white/[0.1] px-2.5 py-2">
            <code className="text-[11px] mono-telemetry text-sky-200 truncate">
              {relayAddress}
            </code>
            <span
              className={`shrink-0 inline-flex items-center gap-1 rounded px-2 py-1 text-[10.5px] font-medium transition-all duration-200 ${
                urlCopied
                  ? 'bg-emerald-500/20 text-emerald-300 border border-emerald-400/40'
                  : tokenCopied
                    ? 'bg-[#171a22] text-[#f1f5f9] border border-sky-400/50 ring-2 ring-sky-400/40'
                    : 'bg-[#171a22] text-[#94a3b8] border border-white/[0.08]'
              }`}
            >
              {urlCopied ? (
                <>
                  <Check className="w-3 h-3" strokeWidth={2.2} />
                  Copied
                </>
              ) : (
                <>
                  <Copy className="w-3 h-3" strokeWidth={1.75} />
                  Copy
                </>
              )}
            </span>
          </div>
        </div>
      </div>
    </div>
  );
}

/* -------------------------------------------------------------------------- */
/* Shared Mini Replica of the ORB Desktop Client Control Center               */
/* -------------------------------------------------------------------------- */

function MockClientFrame({
  scStatus,
  relayStatus,
  fleetCount,
  children,
}: {
  scStatus: 'OFFLINE' | 'AUTH' | 'ONLINE';
  relayStatus: 'OFFLINE' | 'AUTH' | 'ONLINE';
  fleetCount: number;
  children: React.ReactNode;
}) {
  const dotClass = (s: 'OFFLINE' | 'AUTH' | 'ONLINE') =>
    s === 'ONLINE'
      ? 'bg-emerald-400'
      : s === 'AUTH'
        ? 'bg-amber-400 animate-pulse'
        : 'bg-[#64748b]';

  const textClass = (s: 'OFFLINE' | 'AUTH' | 'ONLINE') =>
    s === 'ONLINE'
      ? 'text-emerald-300'
      : s === 'AUTH'
        ? 'text-amber-300'
        : 'text-[#64748b]';

  return (
    <div className="rounded-lg border border-white/[0.1] bg-[#0c0d10] overflow-hidden shadow-lg">
      {/* Window Title Bar */}
      <div className="px-3 py-1.5 border-b border-white/[0.075] bg-[#12141a] flex items-center justify-between">
        <div className="flex items-center gap-2">
          <img
            src="/orb-logo.png"
            alt=""
            aria-hidden="true"
            className="w-3.5 h-3.5 object-contain"
          />
          <span className="text-[11px] font-medium text-[#f1f5f9]">
            ORB — Control Center
          </span>
        </div>
        <span className="text-[10px] mono-telemetry text-[#64748b]">
          Desktop App
        </span>
      </div>

      {/* Sidebar + Main Content */}
      <div className="grid grid-cols-1 sm:grid-cols-[168px_1fr]">
        {/* Sidebar */}
        <div className="bg-[#12141a] border-b sm:border-b-0 sm:border-r border-white/[0.075] p-2.5 flex sm:flex-col justify-between gap-2">
          <div className="flex sm:flex-col gap-1 overflow-x-auto">
            {['Overview', 'Connection', 'Overlay', 'Hotkeys'].map((item) => {
              const active = item === 'Connection';
              return (
                <div
                  key={item}
                  className={`px-2 py-1 rounded text-[10.5px] font-medium whitespace-nowrap ${
                    active
                      ? 'bg-sky-500/15 text-sky-300 border border-sky-400/30'
                      : 'text-[#64748b] border border-transparent'
                  }`}
                >
                  {item}
                </div>
              );
            })}
          </div>

          {/* Bottom Status Well */}
          <div className="rounded-md bg-[#0e1015] border border-white/[0.075] px-2 py-1.5 space-y-1 shrink-0 min-w-[144px]">
            <div className="flex items-center justify-between gap-2 text-[10px]">
              <span className="text-[#94a3b8] whitespace-nowrap">Star Citizen</span>
              <span className="inline-flex items-center gap-1 mono-telemetry shrink-0">
                <span className={`w-1.5 h-1.5 rounded-full ${dotClass(scStatus)}`} />
                <span className={textClass(scStatus)}>{scStatus}</span>
              </span>
            </div>
            <div className="flex items-center justify-between gap-2 text-[10px]">
              <span className="text-[#94a3b8] whitespace-nowrap">ORB Relay</span>
              <span className="inline-flex items-center gap-1 mono-telemetry shrink-0">
                <span
                  className={`w-1.5 h-1.5 rounded-full ${dotClass(relayStatus)}`}
                />
                <span className={textClass(relayStatus)}>{relayStatus}</span>
              </span>
            </div>
            <div className="flex items-center justify-between gap-2 text-[10px] pt-0.5 border-t border-white/[0.05]">
              <span className="text-[#64748b]">Fleet</span>
              <span className="mono-telemetry text-[#f1f5f9]">{fleetCount}</span>
            </div>
          </div>
        </div>

        {/* Content Card */}
        <div className="p-3 sm:p-3.5 bg-[#0c0d10]">{children}</div>
      </div>
    </div>
  );
}

/* -------------------------------------------------------------------------- */
/* Scene 2: Desktop Client — Paste Relay Token & Relay Address -> Save        */
/* -------------------------------------------------------------------------- */

function SceneClientRelay({
  progress,
  relayAddress,
}: {
  progress: number;
  relayAddress: string;
}) {
  const tokenPasted = progress >= 0.22;
  const urlPasted = progress >= 0.46;
  const saved = progress >= 0.72;

  return (
    <MockClientFrame
      scStatus="OFFLINE"
      relayStatus={saved ? 'ONLINE' : 'AUTH'}
      fleetCount={saved ? 8 : 0}
    >
      <div className="rounded-lg bg-[#12141a] border border-white/[0.08] p-3 space-y-2.5">
        <div className="flex items-center justify-between">
          <span className="text-[11px] font-semibold text-[#f1f5f9]">
            Relay account
          </span>
          <span
            className={`px-2 py-0.5 rounded-full text-[10px] mono-telemetry border transition-colors duration-300 ${
              saved
                ? 'bg-emerald-500/15 text-emerald-300 border-emerald-500/35'
                : 'bg-[#171a22] text-[#64748b] border-white/[0.08]'
            }`}
          >
            {saved ? 'token stored' : 'no token'}
          </span>
        </div>

        {/* Relay Token Field */}
        <div className="grid grid-cols-[88px_1fr] items-center gap-2 text-[11px]">
          <span className="text-[#94a3b8]">Relay token</span>
          <div
            className={`rounded bg-[#0e1015] border px-2 py-1.5 mono-telemetry text-[10.5px] truncate transition-all duration-200 ${
              !tokenPasted
                ? 'border-sky-400/60 text-[#64748b] ring-1 ring-sky-400/30'
                : 'border-white/[0.1] text-[#f1f5f9]'
            }`}
          >
            {tokenPasted
              ? '••••••••••••••••••••••••••••'
              : 'paste relay token…'}
          </div>
        </div>

        {/* Relay Address Field */}
        <div className="grid grid-cols-[88px_1fr] items-center gap-2 text-[11px]">
          <span className="text-[#94a3b8]">Relay address</span>
          <div
            className={`rounded bg-[#0e1015] border px-2 py-1.5 mono-telemetry text-[10.5px] truncate transition-all duration-200 ${
              tokenPasted && !urlPasted
                ? 'border-sky-400/60 text-[#64748b] ring-1 ring-sky-400/30'
                : 'border-white/[0.1] text-sky-200'
            }`}
          >
            {urlPasted ? relayAddress : 'https://127.0.0.1:5001'}
          </div>
        </div>

        {/* Save Button & Feedback */}
        <div className="flex items-center justify-between gap-2 pt-1">
          <div className="flex items-center gap-2">
            <span
              className={`inline-flex items-center gap-1 rounded px-3 py-1 text-[11px] font-medium transition-all duration-200 ${
                saved
                  ? 'bg-emerald-500/20 text-emerald-200 border border-emerald-400/40'
                  : urlPasted
                    ? 'bg-sky-500 text-[#0c0d10] ring-2 ring-sky-400/60 scale-[1.03]'
                    : 'bg-sky-500/25 text-sky-300 border border-sky-400/30'
              }`}
            >
              {saved ? (
                <>
                  <Check className="w-3 h-3" strokeWidth={2.2} />
                  Saved
                </>
              ) : (
                'Save'
              )}
            </span>
            {saved && (
              <span className="text-[10.5px] text-emerald-300">
                Account saved — relay online
              </span>
            )}
          </div>
        </div>
      </div>
    </MockClientFrame>
  );
}

/* -------------------------------------------------------------------------- */
/* Scene 3: Star Citizen In-Game Options — Borderless + Local Telemetry       */
/* -------------------------------------------------------------------------- */

function SceneStarCitizenOptions({ progress }: { progress: number }) {
  const borderlessOn = progress >= 0.18;
  const telemetryOn = progress >= 0.45;
  const passCopied = progress >= 0.74;

  return (
    <div className="rounded-lg border border-sky-400/25 bg-[#0e131b] overflow-hidden shadow-lg">
      {/* SC-style HUD Header */}
      <div className="px-3.5 py-2 border-b border-sky-400/20 bg-[#121a26] flex items-center justify-between">
        <div className="flex items-center gap-2">
          <Gamepad2 className="w-3.5 h-3.5 text-sky-400" strokeWidth={1.75} />
          <span className="text-[11px] font-semibold tracking-wide uppercase text-sky-100">
            Star Citizen · Options
          </span>
        </div>
        <span className="text-[10px] mono-telemetry text-sky-300/80">
          IN-GAME SETTINGS
        </span>
      </div>

      <div className="p-3.5 sm:p-4 space-y-2.5 text-[11.5px]">
        {/* Row 1: Window Mode */}
        <div className="flex items-center justify-between gap-2 rounded-md bg-[#0b0f16] border border-white/[0.07] px-3 py-2">
          <span className="text-[#94a3b8]">Graphics · Window Mode</span>
          <span
            className={`px-2 py-0.5 rounded mono-telemetry text-[10.5px] border transition-colors duration-300 ${
              borderlessOn
                ? 'bg-emerald-500/15 text-emerald-300 border-emerald-500/35'
                : 'bg-[#171a22] text-[#94a3b8] border-white/[0.1]'
            }`}
          >
            {borderlessOn ? 'Borderless Windowed' : 'Fullscreen'}
          </span>
        </div>

        {/* Row 2: Local Telemetry Toggle */}
        <div className="flex items-center justify-between gap-2 rounded-md bg-[#0b0f16] border border-white/[0.07] px-3 py-2">
          <div>
            <span className="text-[#f1f5f9] font-medium">Local Telemetry</span>
            <span className="ml-2 mono-telemetry text-[10px] text-[#64748b]">
              127.0.0.1:2942
            </span>
          </div>
          <span
            className={`inline-flex items-center gap-1.5 px-2 py-0.5 rounded mono-telemetry text-[10.5px] border transition-all duration-300 ${
              telemetryOn
                ? 'bg-emerald-500/15 text-emerald-300 border-emerald-500/35'
                : borderlessOn
                  ? 'bg-sky-500/15 text-sky-200 border-sky-400/50 ring-1 ring-sky-400/40'
                  : 'bg-[#171a22] text-[#64748b] border-white/[0.08]'
            }`}
          >
            <Radio className="w-3 h-3" strokeWidth={1.75} />
            {telemetryOn ? 'ENABLED' : 'OFF'}
          </span>
        </div>

        {/* Row 3: Telemetry Passphrase */}
        <div
          className={`flex items-center justify-between gap-2 rounded-md border px-3 py-2 transition-all duration-300 ${
            telemetryOn
              ? 'bg-[#0b0f16] border-sky-400/30 opacity-100'
              : 'bg-[#0b0f16] border-white/[0.06] opacity-40'
          }`}
        >
          <div className="min-w-0">
            <div className="text-[10px] text-[#94a3b8]">
              Telemetry Passphrase
            </div>
            <code className="mono-telemetry text-[11px] text-[#f1f5f9]">
              {telemetryOn ? 'SC-7K9M-4P2X-Q8WN' : '————-————-————'}
            </code>
          </div>
          <span
            className={`shrink-0 inline-flex items-center gap-1 rounded px-2.5 py-1 text-[10.5px] font-medium transition-all duration-200 ${
              passCopied
                ? 'bg-emerald-500/20 text-emerald-200 border border-emerald-400/45'
                : telemetryOn
                  ? 'bg-sky-500 text-[#0c0d10] ring-2 ring-sky-400/60'
                  : 'bg-[#171a22] text-[#64748b] border border-white/[0.08]'
            }`}
          >
            {passCopied ? (
              <>
                <Check className="w-3 h-3" strokeWidth={2.2} />
                Copied
              </>
            ) : (
              <>
                <Copy className="w-3 h-3" strokeWidth={1.75} />
                Copy
              </>
            )}
          </span>
        </div>
      </div>
    </div>
  );
}

/* -------------------------------------------------------------------------- */
/* Scene 4: Desktop Client — Paste SC Passphrase & Click LINK SC              */
/* -------------------------------------------------------------------------- */

function SceneClientScLink({
  progress,
}: {
  progress: number;
  relayAddress: string;
}) {
  const passPasted = progress >= 0.3;
  const linked = progress >= 0.68;

  return (
    <MockClientFrame
      scStatus={linked ? 'ONLINE' : 'AUTH'}
      relayStatus="ONLINE"
      fleetCount={linked ? 12 : 8}
    >
      <div className="rounded-lg bg-[#12141a] border border-white/[0.08] p-3 space-y-2.5">
        <div className="flex items-center justify-between">
          <span className="text-[11px] font-semibold text-[#f1f5f9]">
            Star Citizen link
          </span>
          {linked && (
            <span className="px-2 py-0.5 rounded-full text-[10px] mono-telemetry bg-emerald-500/15 text-emerald-300 border border-emerald-500/35">
              stored
            </span>
          )}
        </div>

        {/* SC gRPC Address (default) */}
        <div className="grid grid-cols-[96px_1fr] items-center gap-2 text-[11px]">
          <span className="text-[#94a3b8]">SC gRPC address</span>
          <div className="flex items-center justify-between rounded bg-[#0e1015] border border-white/[0.09] px-2 py-1.5 mono-telemetry text-[10.5px] text-[#94a3b8]">
            <span>127.0.0.1:2942</span>
            <span className="text-[9.5px] text-[#64748b]">default</span>
          </div>
        </div>

        {/* SC Passphrase + LINK SC */}
        <div className="grid grid-cols-[96px_1fr] items-center gap-2 text-[11px]">
          <span className="text-[#94a3b8]">SC passphrase</span>
          <div className="flex items-center gap-1.5">
            <div
              className={`flex-1 min-w-0 rounded bg-[#0e1015] border px-2 py-1.5 mono-telemetry text-[10.5px] truncate transition-all duration-200 ${
                !passPasted
                  ? 'border-sky-400/60 text-[#64748b] ring-1 ring-sky-400/30'
                  : 'border-white/[0.1] text-[#f1f5f9]'
              }`}
            >
              {passPasted ? '••••••••••••••••' : 'SC telemetry passphrase…'}
            </div>
            <span
              className={`shrink-0 inline-flex items-center gap-1 rounded px-2.5 py-1.5 text-[10.5px] font-semibold transition-all duration-200 ${
                linked
                  ? 'bg-emerald-500/20 text-emerald-200 border border-emerald-400/40'
                  : passPasted
                    ? 'bg-sky-500 text-[#0c0d10] ring-2 ring-sky-400/60 scale-[1.03]'
                    : 'bg-[#171a22] text-[#94a3b8] border border-white/[0.1]'
              }`}
            >
              {linked ? (
                <>
                  <Check className="w-3 h-3" strokeWidth={2.2} />
                  LINKED
                </>
              ) : (
                'LINK SC'
              )}
            </span>
          </div>
        </div>

        {/* Confirmation banner */}
        <div
          className={`rounded-md px-2.5 py-1.5 text-[10.5px] flex items-center justify-between transition-all duration-300 ${
            linked
              ? 'bg-emerald-500/12 border border-emerald-500/30 text-emerald-200'
              : 'bg-amber-500/10 border border-amber-500/25 text-amber-200'
          }`}
        >
          <span>
            {linked
              ? 'Both links ONLINE — live telemetry streaming to fleet!'
              : 'Waiting for Star Citizen telemetry passphrase…'}
          </span>
          {linked && (
            <span className="mono-telemetry text-[10px] text-emerald-300 shrink-0 ml-2">
              5 Hz / 1 Hz
            </span>
          )}
        </div>
      </div>
    </MockClientFrame>
  );
}
