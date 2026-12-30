import { useEffect, useState } from 'react';
import { ArrowLeft, ExternalLink, FileText, Shield } from 'lucide-react';
import { SOURCE_URL, THIRD_PARTY_LICENSES_URL } from '../../api/config';
import { getLegalInfo, type LegalInfoDto } from '../../api/legal';

export type LegalDoc = 'privacy' | 'terms';

interface LegalPageProps {
  doc: LegalDoc;
  onNavigate: (doc: LegalDoc) => void;
  onBack: () => void;
}

const LAST_UPDATED = 'December 29, 2026';

export function LegalPage({ doc, onNavigate, onBack }: LegalPageProps) {
  const isPrivacy = doc === 'privacy';
  const [legalInfo, setLegalInfo] = useState<LegalInfoDto | null>(null);

  useEffect(() => {
    let cancelled = false;
    getLegalInfo()
      .then((info) => {
        if (!cancelled) setLegalInfo(info);
      })
      .catch(() => {
        // Fallback text shown if unavailable
      });
    return () => {
      cancelled = true;
    };
  }, []);

  return (
    <div className="min-h-screen w-full tactical-grid-bg text-[#f1f5f9] flex flex-col">
      {/* Compact Header */}
      <header className="h-14 shrink-0 px-4 border-b border-white/[0.075] bg-[#0e1015]/95 backdrop-blur-md flex items-center justify-between gap-3">
        <div className="flex items-center gap-3">
          <button
            type="button"
            onClick={onBack}
            className="inline-flex items-center gap-1.5 rounded-lg bg-[#12141a] hover:bg-[#171a22] border border-white/[0.08] hover:border-white/[0.15] px-3 py-1.5 text-xs font-medium text-[#f1f5f9] transition-colors cursor-pointer"
          >
            <ArrowLeft className="w-3.5 h-3.5 text-[#94a3b8]" />
            Back
          </button>
          <div className="flex items-center gap-2">
            <img
              src="/orb-logo.png"
              alt="ORB"
              className="w-6 h-6 object-contain"
            />
            <span className="text-sm font-semibold tracking-tight">ORB</span>
          </div>
        </div>

        <nav
          aria-label="Legal documents"
          className="flex items-center gap-1 p-1 rounded-lg bg-[#12141a] border border-white/[0.08]"
        >
          <button
            type="button"
            onClick={() => onNavigate('privacy')}
            aria-current={isPrivacy ? 'page' : undefined}
            className={`inline-flex items-center gap-1.5 px-3 py-1 rounded-md text-xs font-medium transition-colors cursor-pointer ${
              isPrivacy
                ? 'bg-sky-500/15 text-sky-300 border border-sky-400/30'
                : 'text-[#94a3b8] hover:text-[#f1f5f9] border border-transparent'
            }`}
          >
            <Shield className="w-3.5 h-3.5" />
            Privacy
          </button>
          <button
            type="button"
            onClick={() => onNavigate('terms')}
            aria-current={!isPrivacy ? 'page' : undefined}
            className={`inline-flex items-center gap-1.5 px-3 py-1 rounded-md text-xs font-medium transition-colors cursor-pointer ${
              !isPrivacy
                ? 'bg-sky-500/15 text-sky-300 border border-sky-400/30'
                : 'text-[#94a3b8] hover:text-[#f1f5f9] border border-transparent'
            }`}
          >
            <FileText className="w-3.5 h-3.5" />
            Terms
          </button>
        </nav>
      </header>

      {/* Document Body */}
      <main className="flex-1 overflow-y-auto px-4 py-8 sm:py-12">
        <article className="max-w-3xl mx-auto glass-panel-elevated rounded-xl p-6 sm:p-10 space-y-8">
          {isPrivacy ? (
            <PrivacyContent legalInfo={legalInfo} />
          ) : (
            <TermsContent legalInfo={legalInfo} />
          )}

          <footer className="pt-6 border-t border-white/[0.075] flex flex-wrap items-center justify-between gap-3 text-[11px] text-[#64748b]">
            <span>
              Last updated:{' '}
              <span className="mono-telemetry text-[#94a3b8]">
                {LAST_UPDATED}
              </span>
            </span>
            <span>
              ORB is an unofficial community project and is not affiliated with
              Cloud Imperium Games or Roberts Space Industries.
            </span>
          </footer>
        </article>
      </main>
    </div>
  );
}

function Section({
  title,
  children,
}: {
  title: string;
  children: React.ReactNode;
}) {
  return (
    <section className="space-y-2.5">
      <h2 className="text-base font-semibold tracking-tight text-[#f1f5f9]">
        {title}
      </h2>
      <div className="text-sm text-[#94a3b8] leading-relaxed space-y-2.5">
        {children}
      </div>
    </section>
  );
}

function safeExternalUrl(raw: string | undefined): string | null {
  if (!raw) return null;
  try {
    const parsed = new URL(raw.trim());
    if (
      parsed.protocol === 'https:' ||
      parsed.protocol === 'http:' ||
      parsed.protocol === 'mailto:'
    ) {
      return parsed.href;
    }
    return null;
  } catch {
    return null;
  }
}

function ControllerCard({ legalInfo }: { legalInfo: LegalInfoDto | null }) {
  const safeDeletionUrl = safeExternalUrl(legalInfo?.deletionRequestUrl);
  const hasAny = Boolean(
    legalInfo?.dataControllerName ||
      legalInfo?.dataControllerContact ||
      legalInfo?.dataLocation ||
      legalInfo?.supervisoryAuthority ||
      safeDeletionUrl,
  );

  if (!hasAny) {
    return (
      <div className="rounded-lg bg-[#0e1015] border border-dashed border-white/[0.12] px-4 py-3 text-xs text-[#94a3b8]">
        No data controller contact has been configured for this instance yet.
        Please contact the administrator who operates this ORB deployment to
        ask who holds your data or to request access or deletion.
      </div>
    );
  }

  return (
    <div className="rounded-lg bg-[#0e1015] border border-white/[0.1] p-4 space-y-2 text-xs">
      {legalInfo?.dataControllerName && (
        <div className="flex flex-wrap items-baseline justify-between gap-2">
          <span className="text-[#64748b]">Data controller (holds data)</span>
          <span className="font-medium text-[#f1f5f9]">
            {legalInfo.dataControllerName}
          </span>
        </div>
      )}
      {legalInfo?.dataControllerContact && (
        <div className="flex flex-wrap items-baseline justify-between gap-2">
          <span className="text-[#64748b]">Privacy &amp; deletion contact</span>
          <span className="font-medium text-[#f1f5f9] mono-telemetry">
            {legalInfo.dataControllerContact}
          </span>
        </div>
      )}
      {legalInfo?.dataLocation && (
        <div className="flex flex-wrap items-baseline justify-between gap-2">
          <span className="text-[#64748b]">Hosting location / region</span>
          <span className="font-medium text-[#f1f5f9]">
            {legalInfo.dataLocation}
          </span>
        </div>
      )}
      {legalInfo?.supervisoryAuthority && (
        <div className="flex flex-wrap items-baseline justify-between gap-2">
          <span className="text-[#64748b]">Supervisory authority</span>
          <span className="font-medium text-[#f1f5f9]">
            {legalInfo.supervisoryAuthority}
          </span>
        </div>
      )}
      {safeDeletionUrl && (
        <div className="pt-2 border-t border-white/[0.07]">
          <a
            href={safeDeletionUrl}
            target="_blank"
            rel="noreferrer"
            className="inline-flex items-center gap-1.5 text-sky-400 hover:text-sky-300 font-medium"
          >
            Submit a data deletion or access request
            <ExternalLink className="w-3.5 h-3.5" />
          </a>
        </div>
      )}
    </div>
  );
}

function PrivacyContent({ legalInfo }: { legalInfo: LegalInfoDto | null }) {
  return (
    <>
      <header className="space-y-2 pb-6 border-b border-white/[0.075]">
        <div className="inline-flex items-center gap-1.5 text-[11px] font-medium mono-telemetry uppercase tracking-widest text-sky-400">
          <Shield className="w-3.5 h-3.5" />
          Privacy Policy · GDPR Notice
        </div>
        <h1 className="text-2xl sm:text-3xl font-semibold tracking-tight text-[#f1f5f9]">
          How ORB processes and protects your data
        </h1>
        <p className="text-sm text-[#94a3b8] leading-relaxed">
          This notice explains how this Operational Relay Board (ORB) instance
          processes personal data in line with Regulation (EU) 2016/679 (GDPR).
        </p>
      </header>

      <Section title="1. Data controller (who holds your data)">
        <p>
          The entity below operates this ORB instance and acts as the{' '}
          <strong className="text-[#f1f5f9]">data controller</strong> under GDPR
          Art. 13(1)(a). Contact them for any privacy, access, or deletion
          request.
        </p>
        <ControllerCard legalInfo={legalInfo} />
      </Section>

      <Section title="2. Categories of personal data processed">
        <ul className="list-disc pl-5 space-y-1.5">
          <li>
            <strong className="text-[#f1f5f9]">Account &amp; identity data:</strong>{' '}
            Provider name (Discord or configured external OAuth2/OIDC provider),
            provider subject ID, username, display callsign, optional avatar
            URL, assigned role, telemetry-view permission flag, telemetry
            profile (send rates and switched-off data), and account
            created / updated / last-login timestamps.
          </li>
          <li>
            <strong className="text-[#f1f5f9]">Relay token metadata:</strong>{' '}
            Token label, short prefix, cryptographic hash, creation date,
            optional expiration, revocation timestamp, and last-used timestamp.
            Raw tokens are displayed only once at creation and are never stored
            in plaintext.
          </li>
          <li>
            <strong className="text-[#f1f5f9]">Gameplay telemetry:</strong>{' '}
            In-game telemetry streamed voluntarily by the ORB desktop client
            (coordinates, reference frame, heading/speed/altitude, ship health,
            shields, fuel, actor vitals, injuries, alerts, and discrete events)
            via Star Citizen&apos;s official local gRPC API.
          </li>
          <li>
            <strong className="text-[#f1f5f9]">Operation recordings:</strong>{' '}
            When an admin explicitly starts a recording, streamed fleet
            telemetry is archived in chunked files on the server for debrief and
            replay.
          </li>
          <li>
            <strong className="text-[#f1f5f9]">Technical &amp; security data:</strong>{' '}
            Transient IP addresses used strictly in memory for rate limiting
            auth and WebSocket endpoints, plus an HTTP-only session cookie.
          </li>
        </ul>
        <p>
          ORB does <strong className="text-[#f1f5f9]">not</strong> intentionally
          collect special-category data (GDPR Art. 9), payment details,
          advertising identifiers, or cross-site tracking data, and does{' '}
          <strong className="text-[#f1f5f9]">not</strong> hook or read game
          process memory.
        </p>
      </Section>

      <Section title="3. Purposes &amp; legal bases (GDPR Art. 6)">
        <div className="overflow-x-auto rounded-lg border border-white/[0.08] bg-[#0e1015]">
          <table className="w-full text-left text-xs">
            <thead className="border-b border-white/[0.08] text-[10.5px] uppercase tracking-wider text-[#64748b]">
              <tr>
                <th className="px-3 py-2.5 font-medium">Data / Activity</th>
                <th className="px-3 py-2.5 font-medium">Purpose</th>
                <th className="px-3 py-2.5 font-medium">Legal basis</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-white/[0.06] text-[#cbd5e1]">
              <tr>
                <td className="px-3 py-2.5 font-medium text-[#f1f5f9]">
                  Account &amp; session cookie
                </td>
                <td className="px-3 py-2.5">
                  Authenticate users, enforce roles and access permissions
                </td>
                <td className="px-3 py-2.5 mono-telemetry text-[11px]">
                  Art. 6(1)(b)
                </td>
              </tr>
              <tr>
                <td className="px-3 py-2.5 font-medium text-[#f1f5f9]">
                  Relay tokens
                </td>
                <td className="px-3 py-2.5">
                  Authorize desktop client streams and allow instant revocation
                </td>
                <td className="px-3 py-2.5 mono-telemetry text-[11px]">
                  Art. 6(1)(b)
                </td>
              </tr>
              <tr>
                <td className="px-3 py-2.5 font-medium text-[#f1f5f9]">
                  Live telemetry &amp; alerts
                </td>
                <td className="px-3 py-2.5">
                  Real-time fleet coordination requested by connecting the client
                </td>
                <td className="px-3 py-2.5 mono-telemetry text-[11px]">
                  Art. 6(1)(a) / (b)
                </td>
              </tr>
              <tr>
                <td className="px-3 py-2.5 font-medium text-[#f1f5f9]">
                  Session recordings
                </td>
                <td className="px-3 py-2.5">
                  Post-operation debrief and replay by authorized admins
                </td>
                <td className="px-3 py-2.5 mono-telemetry text-[11px]">
                  Art. 6(1)(a) / (f)
                </td>
              </tr>
              <tr>
                <td className="px-3 py-2.5 font-medium text-[#f1f5f9]">
                  Rate-limit IP checks
                </td>
                <td className="px-3 py-2.5">
                  Protect authentication and WebSocket endpoints from abuse
                </td>
                <td className="px-3 py-2.5 mono-telemetry text-[11px]">
                  Art. 6(1)(f)
                </td>
              </tr>
            </tbody>
          </table>
        </div>
      </Section>

      <Section title="4. Recipients &amp; third-party providers">
        <ul className="list-disc pl-5 space-y-1.5">
          <li>
            <strong className="text-[#f1f5f9]">Authorized viewers &amp; admins:</strong>{' '}
            Live telemetry, callsigns, and alerts are visible only to admins and
            users explicitly granted telemetry-view access on this instance.
          </li>
          <li>
            <strong className="text-[#f1f5f9]">Authentication provider:</strong>{' '}
            When signing in, your browser redirects to Discord or the configured
            external OAuth2/OIDC provider under their own privacy policy.
          </li>
          <li>
            <strong className="text-[#f1f5f9]">Infrastructure host:</strong>{' '}
            Database and recording files reside solely on the server operated by
            the data controller.
          </li>
        </ul>
        <p>
          If the authentication provider or server host operates outside the
          EEA, any international transfer is governed by the provider&apos;s
          applicable safeguards (e.g. Standard Contractual Clauses or adequacy
          decisions).
        </p>
      </Section>

      <Section title="5. Data retention periods">
        <div className="overflow-x-auto rounded-lg border border-white/[0.08] bg-[#0e1015]">
          <table className="w-full text-left text-xs">
            <thead className="border-b border-white/[0.08] text-[10.5px] uppercase tracking-wider text-[#64748b]">
              <tr>
                <th className="px-3 py-2.5 font-medium">Category</th>
                <th className="px-3 py-2.5 font-medium">Retention</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-white/[0.06] text-[#cbd5e1]">
              <tr>
                <td className="px-3 py-2.5 font-medium text-[#f1f5f9]">
                  Live fleet telemetry
                </td>
                <td className="px-3 py-2.5">
                  In memory only while connected; discarded on disconnect
                </td>
              </tr>
              <tr>
                <td className="px-3 py-2.5 font-medium text-[#f1f5f9]">
                  Session cookie (orb.session)
                </td>
                <td className="px-3 py-2.5">Up to 7 days or until sign-out</td>
              </tr>
              <tr>
                <td className="px-3 py-2.5 font-medium text-[#f1f5f9]">
                  Rate-limit counters (IP)
                </td>
                <td className="px-3 py-2.5">
                  Transient in memory (1-minute fixed windows)
                </td>
              </tr>
              <tr>
                <td className="px-3 py-2.5 font-medium text-[#f1f5f9]">
                  Account, token &amp; telemetry profile records
                </td>
                <td className="px-3 py-2.5">
                  Until an administrator deletes the account
                </td>
              </tr>
              <tr>
                <td className="px-3 py-2.5 font-medium text-[#f1f5f9]">
                  Operation recordings
                </td>
                <td className="px-3 py-2.5">
                  Until deleted by an instance administrator, even if the
                  account is deleted earlier
                </td>
              </tr>
            </tbody>
          </table>
        </div>
        {legalInfo?.retentionSummary && (
          <p className="text-[#cbd5e1]">
            <strong className="text-[#f1f5f9]">Instance policy:</strong>{' '}
            {legalInfo.retentionSummary}
          </p>
        )}
      </Section>

      <Section title="6. Your rights under GDPR">
        <p>
          Subject to applicable law, you have the following rights regarding
          your personal data:
        </p>
        <ul className="list-disc pl-5 space-y-1.5">
          <li>
            <strong className="text-[#f1f5f9]">Access (Art. 15):</strong> obtain
            confirmation of whether your data is processed and receive a copy.
          </li>
          <li>
            <strong className="text-[#f1f5f9]">Rectification (Art. 16):</strong>{' '}
            request correction of inaccurate data (admins can also update your
            callsign directly in the Users panel).
          </li>
          <li>
            <strong className="text-[#f1f5f9]">Erasure (Art. 17):</strong>{' '}
            request deletion of your account. An administrator can then
            permanently remove the account, its relay tokens, and its telemetry
            profile. Telemetry already in operation recordings stays until an
            administrator deletes those recordings, so ask for that too if you
            want it removed.
          </li>
          <li>
            <strong className="text-[#f1f5f9]">Restriction (Art. 18):</strong>{' '}
            request temporary restriction of processing in applicable cases.
          </li>
          <li>
            <strong className="text-[#f1f5f9]">Portability (Art. 20):</strong>{' '}
            receive data you provided in a structured, machine-readable format.
          </li>
          <li>
            <strong className="text-[#f1f5f9]">Objection (Art. 21):</strong>{' '}
            object to processing based on legitimate interests.
          </li>
          <li>
            <strong className="text-[#f1f5f9]">Withdraw consent (Art. 7(3)):</strong>{' '}
            stop streaming or revoke your relay tokens at any time to halt
            further telemetry collection immediately.
          </li>
          <li>
            <strong className="text-[#f1f5f9]">Lodge a complaint (Art. 77):</strong>{' '}
            contact your national data protection supervisory authority
            {legalInfo?.supervisoryAuthority
              ? ` (${legalInfo.supervisoryAuthority})`
              : ''}{' '}
            if you believe your data has been unlawfully processed.
          </li>
        </ul>
      </Section>

      <Section title="7. Automated decision-making">
        <p>
          ORB does <strong className="text-[#f1f5f9]">not</strong> carry out
          automated decision-making or profiling within the meaning of GDPR Art.
          22 that produces legal or similarly significant effects.
        </p>
      </Section>

      <Section title="8. Cookies &amp; local storage">
        <ul className="list-disc pl-5 space-y-1.5">
          <li>
            <code className="mono-telemetry text-[#f1f5f9]">orb.session</code>:
            strictly necessary HTTP-only cookie used solely for session
            authentication.
          </li>
          <li>
            <code className="mono-telemetry text-[#f1f5f9]">orb.squadRoles</code>:
            optional browser-local storage key for admin squad role labels;
            never transmitted to third parties.
          </li>
          <li>
            On your PC, the desktop client encrypts your relay token and Star
            Citizen passphrase at rest in a local SQLite database.
          </li>
        </ul>
      </Section>

      <Section title="9. Security measures (GDPR Art. 32)">
        <ul className="list-disc pl-5 space-y-1.5">
          <li>TLS encryption for remote gRPC relay streams and HTTPS web access.</li>
          <li>Hashed-only storage of relay tokens (raw tokens shown once).</li>
          <li>Short-lived WebSocket tickets and role-based access control.</li>
          <li>
            Explicit consent prompt in the desktop client before applying
            server-pushed telemetry profiles.
          </li>
          <li>Per-IP rate limiting on auth and WebSocket endpoints.</li>
        </ul>
      </Section>

      <Section title="10. Changes to this notice">
        <p>
          This privacy policy may be updated when features, hosting, or legal
          requirements change. The current effective date is shown at the bottom
          of this page.
        </p>
      </Section>
    </>
  );
}

function TermsContent({ legalInfo }: { legalInfo: LegalInfoDto | null }) {
  return (
    <>
      <header className="space-y-2 pb-6 border-b border-white/[0.075]">
        <div className="inline-flex items-center gap-1.5 text-[11px] font-medium mono-telemetry uppercase tracking-widest text-sky-400">
          <FileText className="w-3.5 h-3.5" />
          Terms of Service
        </div>
        <h1 className="text-2xl sm:text-3xl font-semibold tracking-tight text-[#f1f5f9]">
          Terms of use for ORB
        </h1>
        <p className="text-sm text-[#94a3b8] leading-relaxed">
          By signing in to or using this Operational Relay Board (ORB) instance,
          you agree to the terms below.
        </p>
      </header>

      <Section title="1. Operator">
        <ControllerCard legalInfo={legalInfo} />
      </Section>

      <Section title="2. Authorized access">
        <p>
          Access to ORB is restricted to verified members authorized by the
          instance operator (for example, through Discord guild roles or an
          external OAuth2/OIDC provider). Telemetry dashboards and recording
          controls are further restricted to administrators and explicitly
          approved viewers.
        </p>
      </Section>

      <Section title="3. Account &amp; relay token security">
        <ul className="list-disc pl-5 space-y-1.5">
          <li>
            Keep your relay tokens (
            <code className="mono-telemetry text-[#f1f5f9]">orb_live_…</code>)
            confidential. Do not share or commit them to public repositories.
          </li>
          <li>
            If you believe a token has been exposed, revoke or rotate it
            immediately from the Tokens screen.
          </li>
          <li>
            Administrators may revoke tokens or disable access if misuse or
            security risk is suspected.
          </li>
        </ul>
      </Section>

      <Section title="4. Acceptable use">
        <p>You agree not to:</p>
        <ul className="list-disc pl-5 space-y-1.5">
          <li>
            Attempt to bypass authentication, role checks, or rate limits, or
            access telemetry you are not authorized to view.
          </li>
          <li>
            Abuse fleet alerts, broadcasts, or relay connections to disrupt
            other players or the server.
          </li>
          <li>
            Use ORB in violation of applicable laws or Cloud Imperium
            Games&apos; Terms of Service.
          </li>
        </ul>
      </Section>

      <Section title="5. Telemetry &amp; operation recordings">
        <p>
          By connecting a desktop relay client, you acknowledge that your
          streamed gameplay telemetry will be visible to authorized viewers on
          this instance and may be recorded by administrators for debrief and
          replay purposes. You may stop streaming or revoke your token at any
          time.
        </p>
      </Section>

      <Section title="6. Unofficial project &amp; licensing">
        <p>
          ORB is an independent, unofficial community project and is neither
          endorsed nor supported by Roberts Space Industries or Cloud Imperium
          Games. Source code is distributed under the GNU AGPLv3 with a Section
          7 linking exception for the Star Citizen SDK crates; the ORB name and
          brand assets are reserved.
        </p>
        <p>
          <a href={SOURCE_URL} target="_blank" rel="noreferrer" className="text-sky-400 hover:text-sky-300">
            ORB source code
          </a>{' '}
          ·{' '}
          <a
            href={THIRD_PARTY_LICENSES_URL}
            target="_blank"
            rel="noreferrer"
            className="text-sky-400 hover:text-sky-300"
          >
            Licenses of the libraries used by this dashboard
          </a>
        </p>
      </Section>

      <Section title="7. Disclaimer &amp; limitation of liability">
        <p>
          ORB is provided &ldquo;as is&rdquo; without warranty of any kind,
          including availability, accuracy of telemetry, or fitness for a
          particular purpose. The operators and contributors are not liable for
          any loss, interruption, or damages arising from use of the service.
        </p>
      </Section>

      <Section title="8. Changes to these terms">
        <p>
          These terms may be updated as ORB evolves. Continued use of the
          service after updates are posted constitutes acceptance of the revised
          terms.
        </p>
      </Section>
    </>
  );
}
