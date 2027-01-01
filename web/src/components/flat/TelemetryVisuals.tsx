import type {
  ActorHealthDto,
  Direction3Dto,
  ShipHealthDto,
} from '../../types/telemetry';
import {
  clampPercent,
  classifyLimbSeverity,
  formatAltitude,
  formatHeading,
  formatSpeed,
  getShieldFaces,
  getShieldLevel,
  integrityColor,
  limbSvgStyle,
  normalizeHeading,
  shieldFaceStroke,
  type ShieldFace,
} from './telemetryHelpers';

/* -------------------------------------------------------------------------- */
/*                                 RingGauge                                  */
/* -------------------------------------------------------------------------- */

interface RingGaugeProps {
  label: string;
  value: number | null | undefined;
  colorHex: string;
  size?: number;
}

export function RingGauge({
  label,
  value,
  colorHex,
  size = 38,
}: RingGaugeProps) {
  const hasValue = typeof value === 'number' && !Number.isNaN(value);
  const pct = hasValue ? clampPercent(value) : 0;
  const strokeWidth = 3.5;
  const radius = (size - strokeWidth) / 2;
  const circumference = 2 * Math.PI * radius;
  const offset = circumference - (pct / 100) * circumference;

  return (
    <div className="flex items-center gap-2">
      <div className="relative shrink-0" style={{ width: size, height: size }}>
        <svg
          width={size}
          height={size}
          viewBox={`0 0 ${size} ${size}`}
          className="-rotate-90"
        >
          <circle
            cx={size / 2}
            cy={size / 2}
            r={radius}
            fill="none"
            stroke="rgba(255, 255, 255, 0.1)"
            strokeWidth={strokeWidth}
          />
          {hasValue && (
            <circle
              cx={size / 2}
              cy={size / 2}
              r={radius}
              fill="none"
              stroke={colorHex}
              strokeWidth={strokeWidth}
              strokeLinecap="round"
              strokeDasharray={circumference}
              strokeDashoffset={offset}
              className="transition-[stroke-dashoffset] duration-300"
            />
          )}
        </svg>
        <span className="absolute inset-0 flex items-center justify-center text-[11px] font-semibold mono-telemetry text-[#f1f5f9]">
          {hasValue ? Math.round(pct) : '—'}
        </span>
      </div>
      <div className="leading-tight">
        <div className="text-[11px] text-[#64748b] font-normal">
          {label}
        </div>
        <div className="text-[11px] mono-telemetry font-medium text-[#f1f5f9]">
          {hasValue ? `${Math.round(pct)}%` : 'N/A'}
        </div>
      </div>
    </div>
  );
}

/* -------------------------------------------------------------------------- */
/*                              MiniShieldIcon                                */
/* -------------------------------------------------------------------------- */

interface MiniShieldIconProps {
  ship: ShipHealthDto | undefined | null;
}

export function MiniShieldIcon({ ship }: MiniShieldIconProps) {
  const faces = getShieldFaces(ship);
  const level = getShieldLevel(ship) ?? 0;
  // A side without a face of its own shows the overall level.
  const face = (key: ShieldFace['key']) =>
    faces.find((f) => f.key === key)?.pct ?? level;
  const fore = face('FORE');
  const aft = face('AFT');
  const port = face('PORT');
  const stbd = face('STBD');

  const arcOpacity = (pct: number) => Math.max(0.18, pct / 100);

  return (
    <svg
      width={28}
      height={28}
      viewBox="0 0 28 28"
      className="shrink-0"
      aria-label={`Shields F:${Math.round(fore)}% A:${Math.round(aft)}% P:${Math.round(port)}% S:${Math.round(stbd)}%`}
    >
      {/* Fore */}
      <path
        d="M 6.5 6.5 A 10.5 10.5 0 0 1 21.5 6.5"
        fill="none"
        stroke={shieldFaceStroke(fore)}
        strokeOpacity={arcOpacity(fore)}
        strokeWidth="2.8"
        strokeLinecap="round"
      />
      {/* Stbd */}
      <path
        d="M 21.5 6.5 A 10.5 10.5 0 0 1 21.5 21.5"
        fill="none"
        stroke={shieldFaceStroke(stbd)}
        strokeOpacity={arcOpacity(stbd)}
        strokeWidth="2.8"
        strokeLinecap="round"
      />
      {/* Aft */}
      <path
        d="M 21.5 21.5 A 10.5 10.5 0 0 1 6.5 21.5"
        fill="none"
        stroke={shieldFaceStroke(aft)}
        strokeOpacity={arcOpacity(aft)}
        strokeWidth="2.8"
        strokeLinecap="round"
      />
      {/* Port */}
      <path
        d="M 6.5 21.5 A 10.5 10.5 0 0 1 6.5 6.5"
        fill="none"
        stroke={shieldFaceStroke(port)}
        strokeOpacity={arcOpacity(port)}
        strokeWidth="2.8"
        strokeLinecap="round"
      />
      {/* Center ship chevron */}
      <polygon
        points="14,8.5 17.8,18 14,15.8 10.2,18"
        fill="rgba(226, 232, 240, 0.72)"
      />
    </svg>
  );
}

/* -------------------------------------------------------------------------- */
/*                               MiniBodyIcon                                 */
/* -------------------------------------------------------------------------- */

interface MiniBodyIconProps {
  actor: ActorHealthDto | null | undefined;
}

export function MiniBodyIcon({ actor }: MiniBodyIconProps) {
  const fillFor = (raw: string | undefined | null) => {
    const sev = classifyLimbSeverity(raw);
    if (sev === 'severe') return '#ef4444';
    if (sev === 'moderate') return '#f59e0b';
    if (sev === 'minor') return '#eab308';
    return 'rgba(148, 163, 184, 0.38)';
  };

  return (
    <svg
      width={20}
      height={28}
      viewBox="0 0 20 28"
      className="shrink-0"
      aria-label="Suit medical status"
    >
      {/* Head */}
      <circle cx="10" cy="4" r="2.6" fill={fillFor(actor?.head)} />
      {/* Torso */}
      <rect x="6.5" y="7.5" width="7" height="9" rx="1.8" fill={fillFor(actor?.torso)} />
      {/* Left Arm */}
      <rect x="3" y="8" width="2.6" height="8" rx="1.2" fill={fillFor(actor?.leftArm)} />
      {/* Right Arm */}
      <rect x="14.4" y="8" width="2.6" height="8" rx="1.2" fill={fillFor(actor?.rightArm)} />
      {/* Left Leg */}
      <rect x="6.6" y="17.5" width="2.9" height="9.2" rx="1.2" fill={fillFor(actor?.leftLeg)} />
      {/* Right Leg */}
      <rect x="10.5" y="17.5" width="2.9" height="9.2" rx="1.2" fill={fillFor(actor?.rightLeg)} />
    </svg>
  );
}

/* -------------------------------------------------------------------------- */
/*                              ShieldSchematic                               */
/* -------------------------------------------------------------------------- */

const SHIELD_LABELS: Partial<
  Record<
    ShieldFace['key'],
    { x: number; y: number; anchor: 'start' | 'middle' | 'end'; prefix: string }
  >
> = {
  ALL: { x: 80, y: 12, anchor: 'middle', prefix: '' },
  FORE: { x: 80, y: 12, anchor: 'middle', prefix: 'F ' },
  AFT: { x: 80, y: 155, anchor: 'middle', prefix: 'A ' },
  PORT: { x: 2, y: 83, anchor: 'start', prefix: '' },
  STBD: { x: 158, y: 83, anchor: 'end', prefix: '' },
};

interface ShieldSchematicProps {
  ship: ShipHealthDto;
}

function polarToCartesian(cx: number, cy: number, r: number, angleDeg: number) {
  const rad = ((angleDeg - 90) * Math.PI) / 180;
  return { x: cx + r * Math.cos(rad), y: cy + r * Math.sin(rad) };
}

function arcPath(
  cx: number,
  cy: number,
  r: number,
  startDeg: number,
  endDeg: number,
) {
  const start = polarToCartesian(cx, cy, r, endDeg);
  const end = polarToCartesian(cx, cy, r, startDeg);
  const largeArc = endDeg - startDeg <= 180 ? '0' : '1';
  return `M ${start.x.toFixed(2)} ${start.y.toFixed(2)} A ${r} ${r} 0 ${largeArc} 0 ${end.x.toFixed(2)} ${end.y.toFixed(2)}`;
}

export function ShieldSchematic({ ship }: ShieldSchematicProps) {
  const faces = getShieldFaces(ship);
  const top = faces.find((f) => f.key === 'TOP')?.pct ?? null;
  const bottom = faces.find((f) => f.key === 'BOT')?.pct ?? null;

  const hullPct = clampPercent(ship.hull);
  const armorPct = typeof ship.armor === 'number' ? clampPercent(ship.armor) : null;
  const avgPct = getShieldLevel(ship);

  const cx = 80;
  const cy = 80;
  const outerR = 60;
  const armorR = 42;
  const hullR = 32;

  // A bubble shield is one ring, a front/back shield two halves, otherwise four quadrants.
  const wide = faces.length === 2;
  const arcs = faces.flatMap((f) => {
    switch (f.key) {
      case 'ALL':
        return [{ ...f, start: -179.9, end: 179.9 }];
      case 'FORE':
        return [{ ...f, start: wide ? -84 : -38, end: wide ? 84 : 38 }];
      case 'AFT':
        return [{ ...f, start: wide ? 96 : 142, end: wide ? 264 : 218 }];
      case 'STBD':
        return [{ ...f, start: 52, end: 128 }];
      case 'PORT':
        return [{ ...f, start: 232, end: 308 }];
      default:
        return [];
    }
  });

  const armorCircum = 2 * Math.PI * armorR;
  const hullCircum = 2 * Math.PI * hullR;

  return (
    <div className="rounded-lg bg-[#0e1015] border border-white/[0.08] p-3 flex flex-col sm:flex-row items-center gap-3">
      {/* Radial SVG */}
      <div className="relative shrink-0">
        <svg width={160} height={160} viewBox="0 0 160 160">
          {/* Background guide rings */}
          <circle
            cx={cx}
            cy={cy}
            r={outerR}
            fill="rgba(25, 25, 27, 0.6)"
            stroke="rgba(255, 255, 255, 0.1)"
            strokeWidth="1"
            strokeDasharray="3 4"
          />
          <circle
            cx={cx}
            cy={cy}
            r={armorR}
            fill="none"
            stroke="rgba(255, 255, 255, 0.08)"
            strokeWidth="5"
          />
          <circle
            cx={cx}
            cy={cy}
            r={hullR}
            fill="none"
            stroke="rgba(255, 255, 255, 0.08)"
            strokeWidth="5"
          />

          {/* Shield arcs of the faces this ship has (background track + active arc) */}
          {arcs.map((q) => {
            const stroke = shieldFaceStroke(q.pct);
            const active = q.pct > 0;
            return (
              <g key={q.key}>
                <path
                  d={arcPath(cx, cy, outerR, q.start, q.end)}
                  fill="none"
                  stroke="rgba(255, 255, 255, 0.08)"
                  strokeWidth="8"
                  strokeLinecap="round"
                />
                {active && (
                  <path
                    d={arcPath(cx, cy, outerR, q.start, q.end)}
                    fill="none"
                    stroke={stroke}
                    strokeOpacity={Math.max(0.28, q.pct / 100)}
                    strokeWidth="8"
                    strokeLinecap="round"
                    className="transition-[stroke-dashoffset] duration-300"
                  />
                )}
              </g>
            );
          })}

          {/* Armor Inner Ring */}
          {armorPct !== null && <circle
            cx={cx}
            cy={cy}
            r={armorR}
            fill="none"
            stroke="#f59e0b"
            strokeWidth="4.5"
            strokeLinecap="round"
            strokeDasharray={armorCircum}
            strokeDashoffset={armorCircum - (armorPct / 100) * armorCircum}
            transform={`rotate(-90 ${cx} ${cy})`}
            className="transition-[stroke-dashoffset] duration-300"
          />}

          {/* Hull Core Ring */}
          <circle
            cx={cx}
            cy={cy}
            r={hullR}
            fill="none"
            stroke={integrityColor(hullPct)}
            strokeWidth="4.5"
            strokeLinecap="round"
            strokeDasharray={hullCircum}
            strokeDashoffset={hullCircum - (hullPct / 100) * hullCircum}
            transform={`rotate(-90 ${cx} ${cy})`}
            className="transition-[stroke-dashoffset] duration-300"
          />

          {/* Ship Silhouette */}
          <polygon
            points="80,60 91,92 85,96 80,88 75,96 69,92"
            fill="rgba(237, 237, 237, 0.85)"
            stroke="rgba(255, 255, 255, 0.25)"
            strokeWidth="0.8"
          />

          {/* Face Value Labels */}
          {arcs.map((q) => {
            const label = SHIELD_LABELS[q.key];
            return label ? (
              <text
                key={q.key}
                x={label.x}
                y={label.y}
                textAnchor={label.anchor}
                className="fill-[#f1f5f9] text-[10px] font-medium mono-telemetry"
              >
                {label.prefix}
                {Math.round(q.pct)}%
              </text>
            ) : null;
          })}
        </svg>
      </div>

      {/* Integrity Readouts & Dorsal/Ventral Faces */}
      <div className="flex-1 w-full space-y-2 text-[11px] mono-telemetry">
        <div className="space-y-1">
          <div className="flex justify-between">
            <span className="text-[#64748b]">Hull</span>
            <span
              className="font-medium"
              style={{ color: integrityColor(hullPct) }}
            >
              {Math.round(hullPct)}%
            </span>
          </div>
          <div className="h-1.5 rounded-full bg-[#171a22] overflow-hidden">
            <div
              className="h-full transition-[width] duration-300"
              style={{
                width: `${hullPct}%`,
                backgroundColor: integrityColor(hullPct),
              }}
            />
          </div>
        </div>

        <div className="space-y-1">
          <div className="flex justify-between">
            <span className="text-[#64748b]">Armor</span>
            <span
              className={`font-medium ${armorPct === null ? 'text-[#64748b]' : 'text-amber-300'}`}
            >
              {armorPct === null ? 'Not available' : `${Math.round(armorPct)}%`}
            </span>
          </div>
          <div className="h-1.5 rounded-full bg-[#171a22] overflow-hidden">
            <div
              className="h-full bg-amber-400 transition-[width] duration-300"
              style={{ width: `${armorPct ?? 0}%` }}
            />
          </div>
        </div>

        <div className="space-y-1">
          <div className="flex justify-between">
            <span className="text-[#64748b]">Shield avg</span>
            <span
              className="font-medium"
              style={{ color: avgPct === null ? '#64748b' : shieldFaceStroke(avgPct) }}
            >
              {avgPct === null ? 'No shields' : `${Math.round(avgPct)}%`}
            </span>
          </div>
          <div className="h-1.5 rounded-full bg-[#171a22] overflow-hidden">
            <div
              className="h-full transition-[width] duration-300"
              style={{
                width: `${avgPct ?? 0}%`,
                backgroundColor: shieldFaceStroke(avgPct ?? 0),
              }}
            />
          </div>
        </div>

        {(top !== null || bottom !== null) && (
          <div className="grid grid-cols-2 gap-1 pt-2 border-t border-white/[0.08]">
            <div className="rounded bg-[#171a22] border border-white/[0.08] px-2 py-1 text-center">
              <div className="text-[11px] text-[#64748b]">Top</div>
              <div
                className="font-medium"
                style={{ color: top !== null ? shieldFaceStroke(top) : '#64748b' }}
              >
                {top !== null ? `${Math.round(top)}%` : '—'}
              </div>
            </div>
            <div className="rounded bg-[#171a22] border border-white/[0.08] px-2 py-1 text-center">
              <div className="text-[11px] text-[#64748b]">Bot</div>
              <div
                className="font-medium"
                style={{
                  color: bottom !== null ? shieldFaceStroke(bottom) : '#64748b',
                }}
              >
                {bottom !== null ? `${Math.round(bottom)}%` : '—'}
              </div>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}

/* -------------------------------------------------------------------------- */
/*                          AttitudeHeadingWidget                             */
/* -------------------------------------------------------------------------- */

interface AttitudeHeadingWidgetProps {
  aim: Direction3Dto | null | undefined;
  speed: number | undefined | null;
  altitude: number | undefined | null;
  radarAltitude: number | undefined | null;
  isLanded: boolean | undefined;
  boostReserves: number | undefined | null;
}

export function AttitudeHeadingWidget({
  aim,
  speed,
  altitude,
  radarAltitude,
  isLanded,
  boostReserves,
}: AttitudeHeadingWidgetProps) {
  const hasAim = Boolean(aim);
  const heading = normalizeHeading(aim?.headingDeg);
  const pitch = typeof aim?.pitchDeg === 'number' && !Number.isNaN(aim.pitchDeg)
    ? Math.max(-90, Math.min(90, aim.pitchDeg))
    : 0;
  const roll = typeof aim?.rollDeg === 'number' && !Number.isNaN(aim.rollDeg)
    ? aim.rollDeg
    : 0;

  // Map pitch degrees to pixel offset inside horizon circle (max ±28px for ±45deg)
  const pitchOffsetPx = Math.max(-32, Math.min(32, (pitch / 45) * 26));

  return (
    <div className="rounded-lg bg-[#0e1015] border border-white/[0.08] p-3 flex items-center gap-3">
      {/* Artificial Horizon */}
      <div className="relative shrink-0 w-[92px] h-[92px]">
        <svg width={92} height={92} viewBox="0 0 92 92">
          <defs>
            <clipPath id="orb-horizon-clip">
              <circle cx="46" cy="46" r="40" />
            </clipPath>
          </defs>

          <circle
            cx="46"
            cy="46"
            r="41"
            fill="#0c0d10"
            stroke={hasAim ? 'rgba(56, 189, 248, 0.45)' : 'rgba(255, 255, 255, 0.16)'}
            strokeWidth="1.5"
          />

          <g clipPath="url(#orb-horizon-clip)">
            {hasAim ? (
              <g transform={`translate(46 46) rotate(${-roll}) translate(0 ${pitchOffsetPx})`}>
                {/* Sky */}
                <rect x="-80" y="-120" width="160" height="120" fill="rgba(56, 189, 248, 0.18)" />
                {/* Ground */}
                <rect x="-80" y="0" width="160" height="120" fill="#12141a" />
                {/* Horizon Line */}
                <line
                  x1="-70"
                  y1="0"
                  x2="70"
                  y2="0"
                  stroke="#38bdf8"
                  strokeWidth="1.5"
                />
                {/* Pitch ladder ticks */}
                {[-20, -10, 10, 20].map((deg) => {
                  const y = -(deg / 45) * 26;
                  return (
                    <line
                      key={deg}
                      x1="-12"
                      y1={y}
                      x2="12"
                      y2={y}
                      stroke="rgba(161, 161, 166, 0.55)"
                      strokeWidth="1"
                    />
                  );
                })}
              </g>
            ) : (
              <circle
                cx="46"
                cy="46"
                r="24"
                fill="none"
                stroke="rgba(255, 255, 255, 0.16)"
                strokeDasharray="3 3"
              />
            )}
          </g>

          {/* Fixed Aircraft Bore Sight */}
          <line x1="28" y1="46" x2="40" y2="46" stroke="#f59e0b" strokeWidth="1.8" strokeLinecap="round" />
          <line x1="52" y1="46" x2="64" y2="46" stroke="#f59e0b" strokeWidth="1.8" strokeLinecap="round" />
          <circle cx="46" cy="46" r="2" fill="#f59e0b" />

          {/* Heading Badge on Top Rim */}
          <rect x="22" y="1" width="48" height="13" rx="3" fill="#0c0d10" stroke="rgba(255, 255, 255, 0.16)" strokeWidth="0.7" />
          <text
            x="46"
            y="11"
            textAnchor="middle"
            className="fill-[#f1f5f9] text-[10px] font-medium mono-telemetry"
          >
            {heading !== null ? `${Math.round(heading).toString().padStart(3, '0')}°` : '---°'}
          </text>
        </svg>
      </div>

      {/* Kinematics Grid */}
      <div className="flex-1 min-w-0 grid grid-cols-2 gap-x-3 gap-y-2 text-[11px] mono-telemetry">
        <div>
          <div className="text-[11px] text-[#64748b]">Heading</div>
          <div className="text-[#f1f5f9] font-medium truncate">
            {formatHeading(aim?.headingDeg)}
          </div>
        </div>
        <div className="text-right">
          <div className="text-[11px] text-[#64748b]">State</div>
          <div
            className={`font-medium ${isLanded ? 'text-emerald-300' : 'text-[#f1f5f9]'}`}
          >
            {isLanded === true ? 'Landed' : isLanded === false ? 'In-flight' : '—'}
          </div>
        </div>
        <div>
          <div className="text-[11px] text-[#64748b]">Speed</div>
          <div className="text-[#f1f5f9] font-medium">{formatSpeed(speed)}</div>
        </div>
        <div className="text-right">
          <div className="text-[11px] text-[#64748b]">Pitch / Roll</div>
          <div className="text-[#94a3b8]">
            {hasAim ? `${Math.round(pitch)}° / ${Math.round(roll)}°` : '—'}
          </div>
        </div>
        <div>
          <div className="text-[11px] text-[#64748b]">ALT (MSL)</div>
          <div className="text-[#f1f5f9]">{formatAltitude(altitude)}</div>
        </div>
        <div className="text-right">
          <div className="text-[11px] text-[#64748b]">AGL (Radar)</div>
          <div
            className={
              typeof radarAltitude === 'number' && !isLanded && radarAltitude > 0 && radarAltitude < 100
                ? 'text-amber-300 font-medium'
                : 'text-[#f1f5f9]'
            }
          >
            {formatAltitude(radarAltitude)}
          </div>
        </div>
        {typeof boostReserves === 'number' && (
          <div className="col-span-2 pt-2 border-t border-white/[0.08] space-y-1">
            <div className="flex justify-between">
              <span className="text-[11px] text-[#64748b]">Boost capacitor</span>
              <span className="text-[#f1f5f9] font-medium">
                {Math.round(clampPercent(boostReserves))}%
              </span>
            </div>
            <div className="h-1.5 rounded-full bg-[#171a22] overflow-hidden">
              <div
                className="h-full bg-sky-400 transition-[width] duration-300"
                style={{ width: `${clampPercent(boostReserves)}%` }}
              />
            </div>
          </div>
        )}
      </div>
    </div>
  );
}

/* -------------------------------------------------------------------------- */
/*                             ActorBodyDiagram                               */
/* -------------------------------------------------------------------------- */

const UNKNOWN_LIMB_STYLE: ReturnType<typeof limbSvgStyle> = {
  fill: 'rgba(148, 163, 184, 0.12)',
  stroke: 'rgba(148, 163, 184, 0.5)',
  label: '—',
  textClass: 'text-[#64748b]',
};

interface ActorBodyDiagramProps {
  actor: ActorHealthDto;
}

export function ActorBodyDiagram({ actor }: ActorBodyDiagramProps) {
  const hp = clampPercent(actor.health);
  const o2 = clampPercent(actor.oxygen);

  const zones = [
    { key: 'HEAD', label: 'Head', raw: actor.head },
    { key: 'TORSO', label: 'Torso', raw: actor.torso },
    { key: 'L-ARM', label: 'L.Arm', raw: actor.leftArm },
    { key: 'R-ARM', label: 'R.Arm', raw: actor.rightArm },
    { key: 'L-LEG', label: 'L.Leg', raw: actor.leftLeg },
    { key: 'R-LEG', label: 'R.Leg', raw: actor.rightLeg },
  ].map((z) => {
    const sev = classifyLimbSeverity(z.raw);
    return { ...z, sev, style: z.raw ? limbSvgStyle(sev) : UNKNOWN_LIMB_STYLE };
  });
  const injuriesKnown = zones.some((z) => z.raw);

  const byKey = Object.fromEntries(zones.map((z) => [z.key, z]));

  return (
    <div className="rounded-lg bg-[#0e1015] border border-white/[0.08] p-3 flex items-center gap-3">
      {/* Anatomical Silhouette SVG */}
      <svg
        width={76}
        height={128}
        viewBox="0 0 76 128"
        className="shrink-0"
        aria-label="Actor limb injury diagram"
      >
        {/* Head */}
        <circle
          cx="38"
          cy="14"
          r="9"
          fill={byKey.HEAD.style.fill}
          stroke={byKey.HEAD.style.stroke}
          strokeWidth="1.5"
        >
          <title>Head: {actor.head || 'Not available'}</title>
        </circle>
        {/* Torso */}
        <rect
          x="26"
          y="27"
          width="24"
          height="38"
          rx="5"
          fill={byKey.TORSO.style.fill}
          stroke={byKey.TORSO.style.stroke}
          strokeWidth="1.5"
        >
          <title>Torso: {actor.torso || 'Not available'}</title>
        </rect>
        {/* Left Arm */}
        <rect
          x="12"
          y="29"
          width="10"
          height="36"
          rx="4"
          fill={byKey['L-ARM'].style.fill}
          stroke={byKey['L-ARM'].style.stroke}
          strokeWidth="1.5"
        >
          <title>Left Arm: {actor.leftArm || 'Not available'}</title>
        </rect>
        {/* Right Arm */}
        <rect
          x="54"
          y="29"
          width="10"
          height="36"
          rx="4"
          fill={byKey['R-ARM'].style.fill}
          stroke={byKey['R-ARM'].style.stroke}
          strokeWidth="1.5"
        >
          <title>Right Arm: {actor.rightArm || 'Not available'}</title>
        </rect>
        {/* Left Leg */}
        <rect
          x="26"
          y="69"
          width="10"
          height="49"
          rx="4"
          fill={byKey['L-LEG'].style.fill}
          stroke={byKey['L-LEG'].style.stroke}
          strokeWidth="1.5"
        >
          <title>Left Leg: {actor.leftLeg || 'Not available'}</title>
        </rect>
        {/* Right Leg */}
        <rect
          x="40"
          y="69"
          width="10"
          height="49"
          rx="4"
          fill={byKey['R-LEG'].style.fill}
          stroke={byKey['R-LEG'].style.stroke}
          strokeWidth="1.5"
        >
          <title>Right Leg: {actor.rightLeg || 'Not available'}</title>
        </rect>
      </svg>

      {/* Vitals & Zone Breakdown */}
      <div className="flex-1 min-w-0 space-y-2 text-[11px] mono-telemetry">
        <div className="space-y-1">
          <div className="flex justify-between">
            <span className="text-[#64748b]">HP</span>
            <span className="font-medium" style={{ color: integrityColor(hp) }}>
              {Math.round(hp)}%
            </span>
          </div>
          <div className="h-1.5 rounded-full bg-[#171a22] overflow-hidden">
            <div
              className="h-full transition-[width] duration-300"
              style={{ width: `${hp}%`, backgroundColor: integrityColor(hp) }}
            />
          </div>
        </div>

        <div className="space-y-1">
          <div className="flex justify-between">
            <span className="text-[#64748b]">O2</span>
            <span
              className="font-medium"
              style={{ color: integrityColor(o2, '#38bdf8') }}
            >
              {Math.round(o2)}%
            </span>
          </div>
          <div className="h-1.5 rounded-full bg-[#171a22] overflow-hidden">
            <div
              className="h-full transition-[width] duration-300"
              style={{
                width: `${o2}%`,
                backgroundColor: integrityColor(o2, '#38bdf8'),
              }}
            />
          </div>
        </div>

        {!injuriesKnown && (
          <div className="pt-2 border-t border-white/[0.08] text-[#64748b]">
            Injuries: not available
          </div>
        )}
        {injuriesKnown && (
        <div className="grid grid-cols-2 gap-1 pt-2 border-t border-white/[0.08]">
          {zones.map((z) => (
            <div
              key={z.key}
              title={`${z.label}: ${z.raw || 'Not available'}`}
              className="flex items-center justify-between rounded bg-[#171a22] border border-white/[0.08] px-2 py-0.5"
            >
              <span className="text-[#64748b]">{z.label}</span>
              <span className={`font-medium ${z.style.textClass}`}>
                {z.style.label}
              </span>
            </div>
          ))}
        </div>
        )}
      </div>
    </div>
  );
}
