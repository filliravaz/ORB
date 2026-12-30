import { useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  ChevronDown,
  Download,
  Gamepad2,
  KeyRound,
  Keyboard,
  Link2,
  Server,
} from 'lucide-react';
import { GrpcEndpointDisplay } from '../auth/GrpcEndpointDisplay';
import { ClientSetupAnimation } from './ClientSetupAnimation';

interface SetupGuideContentProps {
  /** Optional callback to open the Token Manager modal (available when signed in). */
  onOpenTokens?: () => void;
  /** Whether the user is currently signed in. */
  isSignedIn?: boolean;
}

interface TroubleshootingItem {
  id: string;
  symptom: string;
  badge: string;
  badgeTone: 'amber' | 'red' | 'sky';
  fix: string;
}

const TROUBLESHOOTING_ITEMS: TroubleshootingItem[] = [
  {
    id: 'relay-auth',
    symptom: 'ORB Relay shows AUTH or "Relay rejected the token"',
    badge: 'AUTH',
    badgeTone: 'amber',
    fix: 'Your token was revoked, expired, or pasted with extra characters. Create a fresh token on this site, paste the full orb_live_… string into Relay token, and click Save. Note: tokens also pause if you have not signed into this website recently.',
  },
  {
    id: 'relay-err',
    symptom: 'ORB Relay shows ERR or stays OFFLINE',
    badge: 'ERR',
    badgeTone: 'red',
    fix: 'Verify that Relay address matches the live gRPC URL shown above and starts with https://. If you edited Relay address using Save endpoints, restart the ORB desktop client so the new address takes effect.',
  },
  {
    id: 'sc-offline',
    symptom: 'Star Citizen stays OFFLINE or asks for a passphrase',
    badge: 'SC LINK',
    badgeTone: 'amber',
    fix: 'Make sure Star Citizen is running, Local Telemetry is turned ON in Star Citizen Options, and SC gRPC address is left at the default 127.0.0.1:2942. Copy the Telemetry Passphrase from Star Citizen, paste it into SC passphrase, and click LINK SC (you can also paste it directly in the in-game overlay).',
  },
  {
    id: 'overlay-keys',
    symptom: 'Overlay is hidden over the game or F-keys trigger in-game actions',
    badge: 'OVERLAY',
    badgeTone: 'sky',
    fix: 'Switch Star Citizen to Borderless Windowed mode (exclusive fullscreen hides external overlays). In ORB Control Center → Hotkeys, rebind the default bare F8–F11 keys to modifier combos like CTRL+SHIFT+H so they never clash with Star Citizen.',
  },
];

export function SetupGuideContent({
  onOpenTokens,
  isSignedIn = false,
}: SetupGuideContentProps) {
  const [openTroubleId, setOpenTroubleId] = useState<string | null>(
    TROUBLESHOOTING_ITEMS[0].id,
  );

  return (
    <div className="space-y-6">
      {/* 1. Animated Interactive Walkthrough */}
      <section className="space-y-2.5">
        <div className="flex items-center justify-between gap-2">
          <div>
            <h3 className="text-xs font-semibold uppercase tracking-wider text-sky-400 mono-telemetry">
              Animated Walkthrough
            </h3>
            <p className="text-xs text-[#94a3b8] mt-0.5">
              Watch how Star Citizen, the ORB desktop client, and this relay
              connect end-to-end. Click any step below to jump or pause.
            </p>
          </div>
        </div>
        <ClientSetupAnimation />
      </section>

      {/* 2. Live Relay Details & Quick Actions */}
      <section className="rounded-xl bg-[#0e1015] border border-white/[0.08] p-4 space-y-2.5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h3 className="text-xs font-semibold text-[#f1f5f9]">
              Your live relay endpoint & download
            </h3>
            <p className="text-[11.5px] text-[#94a3b8]">
              Copy this exact URL into the{' '}
              <span className="text-[#f1f5f9] font-medium">Relay address</span>{' '}
              field in ORB Control Center.
            </p>
          </div>
          {isSignedIn && onOpenTokens && (
            <button
              type="button"
              onClick={onOpenTokens}
              className="inline-flex items-center gap-1.5 rounded-md bg-sky-500/15 hover:bg-sky-500/25 border border-sky-400/35 px-3 py-1.5 text-xs font-medium text-sky-200 transition-colors cursor-pointer"
            >
              <KeyRound className="w-3.5 h-3.5" strokeWidth={1.75} />
              Manage relay tokens
            </button>
          )}
        </div>
        <GrpcEndpointDisplay />
      </section>

      {/* 3. Step-by-Step Checklist */}
      <section className="space-y-3">
        <h3 className="text-xs font-semibold uppercase tracking-wider text-[#94a3b8] mono-telemetry">
          Step-by-step setup
        </h3>

        <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
          {/* Step 1 */}
          <div className="rounded-xl bg-[#12141a] border border-white/[0.08] p-4 space-y-2">
            <div className="flex items-center gap-2">
              <span className="w-6 h-6 rounded-md bg-sky-500/15 border border-sky-400/30 text-sky-300 text-xs font-semibold mono-telemetry flex items-center justify-center shrink-0">
                1
              </span>
              <Download className="w-3.5 h-3.5 text-[#94a3b8]" strokeWidth={1.75} />
              <h4 className="text-xs font-semibold text-[#f1f5f9]">
                Install & open ORB Client
              </h4>
            </div>
            <p className="text-xs text-[#94a3b8] leading-relaxed">
              Download the Windows (<code className="mono-telemetry text-[#f1f5f9]">.zip</code>) or
              Linux (<code className="mono-telemetry text-[#f1f5f9]">.tar.gz</code>) archive above,
              extract it, and launch <code className="mono-telemetry text-[#f1f5f9]">orb-client</code>.
              Open the <strong className="text-[#f1f5f9] font-medium">Connection</strong> tab in the
              left sidebar.
            </p>
          </div>

          {/* Step 2 */}
          <div className="rounded-xl bg-[#12141a] border border-white/[0.08] p-4 space-y-2">
            <div className="flex items-center gap-2">
              <span className="w-6 h-6 rounded-md bg-sky-500/15 border border-sky-400/30 text-sky-300 text-xs font-semibold mono-telemetry flex items-center justify-center shrink-0">
                2
              </span>
              <Server className="w-3.5 h-3.5 text-[#94a3b8]" strokeWidth={1.75} />
              <h4 className="text-xs font-semibold text-[#f1f5f9]">
                Connect to the ORB Relay
              </h4>
            </div>
            <p className="text-xs text-[#94a3b8] leading-relaxed">
              Create a relay token and click{' '}
              <strong className="text-[#f1f5f9] font-medium">
                One-click setup in ORB Client
              </strong>{' '}
              (<code className="mono-telemetry text-sky-300">orb://</code>) to
              auto-configure your relay address and token. Or manually paste
              them in <strong className="text-[#f1f5f9] font-medium">Connection → Relay account</strong>{' '}
              and click <strong className="text-[#f1f5f9] font-medium">Save</strong> until{' '}
              <span className="mono-telemetry text-emerald-300">ORB Relay: ONLINE</span>.
            </p>
          </div>

          {/* Step 3 */}
          <div className="rounded-xl bg-[#12141a] border border-white/[0.08] p-4 space-y-2">
            <div className="flex items-center gap-2">
              <span className="w-6 h-6 rounded-md bg-sky-500/15 border border-sky-400/30 text-sky-300 text-xs font-semibold mono-telemetry flex items-center justify-center shrink-0">
                3
              </span>
              <Gamepad2 className="w-3.5 h-3.5 text-[#94a3b8]" strokeWidth={1.75} />
              <h4 className="text-xs font-semibold text-[#f1f5f9]">
                Enable Star Citizen Telemetry
              </h4>
            </div>
            <p className="text-xs text-[#94a3b8] leading-relaxed">
              Launch Star Citizen and open <strong className="text-[#f1f5f9] font-medium">Options</strong>.
              Set Window Mode to{' '}
              <strong className="text-[#f1f5f9] font-medium">Borderless Windowed</strong>, turn{' '}
              <strong className="text-[#f1f5f9] font-medium">Local Telemetry</strong> ON, and copy
              the generated <strong className="text-[#f1f5f9] font-medium">Telemetry Passphrase</strong>.
            </p>
          </div>

          {/* Step 4 */}
          <div className="rounded-xl bg-[#12141a] border border-white/[0.08] p-4 space-y-2">
            <div className="flex items-center gap-2">
              <span className="w-6 h-6 rounded-md bg-emerald-500/15 border border-emerald-400/35 text-emerald-300 text-xs font-semibold mono-telemetry flex items-center justify-center shrink-0">
                4
              </span>
              <Link2 className="w-3.5 h-3.5 text-emerald-400" strokeWidth={1.75} />
              <h4 className="text-xs font-semibold text-[#f1f5f9]">
                Link Star Citizen in ORB
              </h4>
            </div>
            <p className="text-xs text-[#94a3b8] leading-relaxed">
              In <strong className="text-[#f1f5f9] font-medium">Star Citizen link</strong>, keep{' '}
              <strong className="text-[#f1f5f9] font-medium">SC gRPC address</strong> at{' '}
              <code className="mono-telemetry text-[#f1f5f9]">127.0.0.1:2942</code>. Paste your
              passphrase into <strong className="text-[#f1f5f9] font-medium">SC passphrase</strong>{' '}
              and click <strong className="text-[#f1f5f9] font-medium">LINK SC</strong> until{' '}
              <span className="mono-telemetry text-emerald-300">Star Citizen: ONLINE</span>.
            </p>
          </div>
        </div>

        {/* Helpful Pro-Tips Bar */}
        <div className="rounded-xl bg-sky-500/[0.06] border border-sky-400/20 px-4 py-3 flex flex-col sm:flex-row sm:items-center gap-2.5 text-xs text-[#94a3b8]">
          <div className="flex items-center gap-2 text-sky-300 font-medium shrink-0">
            <Keyboard className="w-4 h-4" strokeWidth={1.75} />
            First-flight tips
          </div>
          <p className="leading-relaxed">
            Rebind default <code className="mono-telemetry text-[#f1f5f9]">F8–F11</code> hotkeys
            under <strong className="text-[#f1f5f9] font-medium">Hotkeys</strong> to modifier combos
            (e.g. <code className="mono-telemetry text-[#f1f5f9]">CTRL+SHIFT+…</code>). If your org
            pushes a telemetry profile, approve it on{' '}
            <strong className="text-[#f1f5f9] font-medium">Overview</strong> to start streaming at
            the org rate.
          </p>
        </div>
      </section>

      {/* 4. Troubleshooting */}
      <section className="space-y-2.5">
        <div className="flex items-center gap-2">
          <AlertTriangle className="w-3.5 h-3.5 text-amber-400" strokeWidth={1.75} />
          <h3 className="text-xs font-semibold uppercase tracking-wider text-[#94a3b8] mono-telemetry">
            Troubleshooting common issues
          </h3>
        </div>

        <div className="divide-y divide-white/[0.06] rounded-xl border border-white/[0.08] bg-[#0e1015] overflow-hidden">
          {TROUBLESHOOTING_ITEMS.map((item) => {
            const expanded = openTroubleId === item.id;
            const badgeStyle =
              item.badgeTone === 'red'
                ? 'bg-red-500/12 text-red-300 border-red-500/30'
                : item.badgeTone === 'amber'
                  ? 'bg-amber-500/12 text-amber-300 border-amber-500/30'
                  : 'bg-sky-500/12 text-sky-300 border-sky-400/30';

            return (
              <div key={item.id}>
                <button
                  type="button"
                  onClick={() =>
                    setOpenTroubleId(expanded ? null : item.id)
                  }
                  aria-expanded={expanded}
                  className="w-full px-4 py-3 flex items-center justify-between gap-3 text-left hover:bg-white/[0.025] transition-colors cursor-pointer"
                >
                  <div className="flex items-center gap-2.5 min-w-0">
                    <span
                      className={`shrink-0 px-1.5 py-0.5 rounded border text-[10px] font-semibold mono-telemetry ${badgeStyle}`}
                    >
                      {item.badge}
                    </span>
                    <span className="text-xs font-medium text-[#f1f5f9]">
                      {item.symptom}
                    </span>
                  </div>
                  <ChevronDown
                    className={`w-4 h-4 text-[#64748b] shrink-0 transition-transform duration-200 ${
                      expanded ? 'rotate-180 text-[#94a3b8]' : ''
                    }`}
                    strokeWidth={1.75}
                  />
                </button>
                {expanded && (
                  <div className="px-4 pb-3.5 pt-0.5 text-xs text-[#94a3b8] leading-relaxed flex items-start gap-2">
                    <CheckCircle2
                      className="w-3.5 h-3.5 text-emerald-400 shrink-0 mt-0.5"
                      strokeWidth={1.75}
                    />
                    <span>{item.fix}</span>
                  </div>
                )}
              </div>
            );
          })}
        </div>
      </section>
    </div>
  );
}
