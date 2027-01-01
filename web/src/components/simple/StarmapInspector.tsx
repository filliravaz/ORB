import type { ReactNode } from 'react';
import { Box, Crosshair, MapPin, Navigation, Radio, ShieldAlert, X } from 'lucide-react';
import type { StarmapLayerToggles } from '../../map/simple/StarmapEngine';
import type { PilotState } from '../../store/fleetStore';
import { getShieldLevel } from '../flat/telemetryHelpers';
import { POI_TYPE_INFO, poiTypeOf } from '../../map/shared/poiTaxonomy';
import type { CelestialBodyData, PoiSummaryData } from '../../types/assets';
import { poiFacts, type PoiCatalogInfo } from './starmapPoi';
import { SurfaceSolarReadout } from './SurfaceSolarReadout';
import {
  bodyTypeLabel,
  formatCoordKm,
  formatDistanceMeters,
} from './starmapModel';
import {
  ICON_BUTTON,
  PANEL,
  PANEL_DIVIDER,
  PANEL_HEADING,
  STAT_LABEL,
  STAT_TILE,
  STAT_VALUE,
} from './starmapStyles';

const LAYER_TOGGLES: Array<{ key: keyof StarmapLayerToggles; label: string }> = [
  { key: 'orbits', label: 'Orbits' },
  { key: 'labels', label: 'Labels' },
  { key: 'pois', label: 'POIs' },
  { key: 'surfacePois', label: 'Outposts' },
  { key: 'trails', label: 'Trails' },
  { key: 'zones', label: 'Zones' },
];

export interface StarmapInspectorProps {
  pilot: PilotState | null;
  poi: PoiSummaryData | null;
  poiHas3D: boolean;
  poiParentName: string | null;
  /** Source of the pack provenance; null for the demo system. */
  catalog: PoiCatalogInfo | null;
  body: CelestialBodyData | null;
  /** Used by the pilot card's "Detailed" button. */
  defaultDetailedPoiId: string | null;
  isSos: boolean;
  layers: StarmapLayerToggles;
  onToggleLayer: (key: keyof StarmapLayerToggles) => void;
  followingPilotId: string | null;
  onToggleFollow: (pilotId: string) => void;
  onClearSelection: () => void;
  onFlyBody: (bodyId: string) => void;
  onFlyPoi: (poiId: string) => void;
  onOpenPoiDetailed: (poiId: string) => void;
}

export function StarmapInspector(props: StarmapInspectorProps) {
  const {
    pilot,
    poi,
    poiHas3D,
    poiParentName,
    catalog,
    body,
    defaultDetailedPoiId,
    isSos,
    layers,
    onToggleLayer,
    followingPilotId,
    onToggleFollow,
    onClearSelection,
    onFlyBody,
    onFlyPoi,
    onOpenPoiDetailed,
  } = props;

  const hasSelection = Boolean(pilot || poi || body);

  return (
    <aside className={`${PANEL} flex max-h-full w-[280px] flex-col overflow-hidden`}>
      <div className="flex min-h-0 flex-1 flex-col overflow-y-auto">
        <div className="px-3 pt-2.5 pb-2">
          <span className={PANEL_HEADING}>Selection</span>
        </div>

        <div className="px-3 pb-3">
          {!hasSelection && (
            <div className="rounded-sm border border-dashed border-white/[0.1] px-3 py-4 text-center text-[11px] text-[#64748b]">
              Select a body, POI or pilot to see its details.
            </div>
          )}

          {body && (
            <BodyCard body={body} onFly={() => onFlyBody(body.id)} onClear={onClearSelection} />
          )}

          {poi && (
            <PoiCard
              poi={poi}
              has3D={poiHas3D}
              parentName={poiParentName}
              catalog={catalog}
              onFly={() => onFlyPoi(poi.id)}
              onOpenDetailed={() => onOpenPoiDetailed(poi.id)}
              onClear={onClearSelection}
            />
          )}

          {pilot && (
            <PilotCard
              pilot={pilot}
              isSos={isSos}
              following={followingPilotId === pilot.pilotId}
              onToggleFollow={() => onToggleFollow(pilot.pilotId)}
              detailedPoiId={defaultDetailedPoiId}
              onOpenDetailed={onOpenPoiDetailed}
              onClear={onClearSelection}
            />
          )}
        </div>

        <div className={`${PANEL_DIVIDER} px-3 pt-2.5 pb-3`}>
          <div className="mb-2">
            <span className={PANEL_HEADING}>Layers</span>
          </div>
          <div className="space-y-px">
            {LAYER_TOGGLES.map(({ key, label }) => {
              const on = layers[key];
              return (
                <button
                  key={key}
                  type="button"
                  role="switch"
                  aria-checked={on}
                  onClick={() => onToggleLayer(key)}
                  className="group flex w-full cursor-pointer items-center justify-between rounded-sm px-2 py-1.5 text-left text-xs transition-colors hover:bg-white/[0.04]"
                >
                  <span className={on ? 'text-[#f1f5f9]' : 'text-[#64748b] group-hover:text-[#cbd5e1]'}>
                    {label}
                  </span>
                  <span
                    className={`relative inline-flex h-3.5 w-7 shrink-0 items-center rounded-full border transition-colors ${
                      on ? 'border-amber-400/60 bg-amber-400/20' : 'border-white/[0.14] bg-[#0e1015]'
                    }`}
                  >
                    <span
                      className={`h-2.5 w-2.5 rounded-full transition-all ${
                        on ? 'translate-x-3.5 bg-amber-300' : 'translate-x-0.5 bg-[#475569]'
                      }`}
                    />
                  </span>
                </button>
              );
            })}
          </div>
        </div>
      </div>
    </aside>
  );
}

function CardHeader({
  icon,
  kicker,
  title,
  subtitle,
  onClear,
}: {
  icon: ReactNode;
  kicker: string;
  title: string;
  subtitle?: string;
  onClear: () => void;
}) {
  return (
    <div className="mb-2.5 flex items-start justify-between gap-2">
      <div className="min-w-0">
        <div className="flex items-center gap-1.5 text-[10px] uppercase tracking-[0.14em] text-[#64748b]">
          {icon}
          {kicker}
        </div>
        <h3 className="mt-0.5 truncate text-[15px] font-semibold text-[#f8fafc]">{title}</h3>
        {subtitle && <div className="truncate text-[11px] text-[#64748b]">{subtitle}</div>}
      </div>
      <button type="button" onClick={onClear} title="Clear selection" className={ICON_BUTTON}>
        <X className="h-3.5 w-3.5" />
      </button>
    </div>
  );
}

function Stat({ label, value }: { label: string; value: string }) {
  return (
    <div className={STAT_TILE}>
      <div className={STAT_LABEL}>{label}</div>
      <div className={STAT_VALUE}>{value}</div>
    </div>
  );
}

function BodyCard({
  body,
  onFly,
  onClear,
}: {
  body: CelestialBodyData;
  onFly: () => void;
  onClear: () => void;
}) {
  const orbit = body.orbitRadiusMeters ? formatDistanceMeters(body.orbitRadiusMeters) : 'Origin';
  return (
    <>
      <CardHeader
        icon={<span className="h-1.5 w-1.5 rounded-full" style={{ background: body.color || '#38bdf8' }} />}
        kicker={bodyTypeLabel(body.kind)}
        title={body.name}
        onClear={onClear}
      />
      <div className="grid grid-cols-2 gap-1.5">
        <Stat label="Type" value={bodyTypeLabel(body.kind)} />
        <Stat label="Radius" value={formatDistanceMeters(body.radiusMeters)} />
        <Stat label="Orbit" value={orbit} />
        <Stat
          label="Position"
          value={`${formatCoordKm(body.position.x)} / ${formatCoordKm(body.position.z)}`}
        />
      </div>
      <button
        type="button"
        onClick={onFly}
        className="mt-2.5 inline-flex w-full cursor-pointer items-center justify-center gap-1.5 rounded-sm border border-white/[0.16] bg-[#171a22] px-3 py-1.5 text-xs font-medium text-[#f1f5f9] transition-colors hover:bg-white/[0.10]"
      >
        <Crosshair className="h-3.5 w-3.5 text-[#94a3b8]" />
        Fly to {body.name}
      </button>
    </>
  );
}

function PoiCard({
  poi,
  has3D,
  parentName,
  catalog,
  onFly,
  onOpenDetailed,
  onClear,
}: {
  poi: PoiSummaryData;
  has3D: boolean;
  parentName: string | null;
  catalog: PoiCatalogInfo | null;
  onFly: () => void;
  onOpenDetailed: () => void;
  onClear: () => void;
}) {
  const typeLabel = POI_TYPE_INFO[poiTypeOf(poi)].label;
  const { details, provenance, unconfirmed } = poiFacts(poi, parentName, catalog);
  return (
    <>
      <CardHeader
        icon={<MapPin className="h-3 w-3" />}
        kicker="Point of interest"
        title={poi.name}
        subtitle={has3D ? `${typeLabel} · 3D model` : typeLabel}
        onClear={onClear}
      />
      {unconfirmed && (
        <div className="mb-2 inline-block rounded-sm border border-amber-400/40 bg-amber-500/15 px-1.5 text-[10px] uppercase tracking-[0.12em] text-amber-200">
          Unconfirmed
        </div>
      )}
      <FactList rows={details} />
      <div className={`${STAT_TILE} mono-telemetry space-y-0.5 text-[11px] text-[#94a3b8]`}>
        <div>X: {formatCoordKm(poi.position.x)}</div>
        <div>Y: {formatCoordKm(poi.position.y)}</div>
        <div>Z: {formatCoordKm(poi.position.z)}</div>
      </div>
      <SurfaceSolarReadout poi={poi} />
      <FactList rows={provenance} />
      <div className="mt-2.5 flex items-center gap-2">
        <button
          type="button"
          onClick={onFly}
          className="inline-flex flex-1 cursor-pointer items-center justify-center gap-1.5 rounded-sm border border-white/[0.1] bg-[#12141a] px-2.5 py-1.5 text-xs font-medium text-[#94a3b8] transition-colors hover:text-[#f1f5f9]"
        >
          <Crosshair className="h-3.5 w-3.5 text-[#64748b]" />
          Fly to
        </button>
        <button
          type="button"
          onClick={onOpenDetailed}
          className="inline-flex flex-1 cursor-pointer items-center justify-center gap-1.5 rounded-sm border border-white/[0.16] bg-[#171a22] px-2.5 py-1.5 text-xs font-medium text-[#f1f5f9] transition-colors hover:bg-white/[0.10]"
        >
          <Box className="h-3.5 w-3.5 text-[#94a3b8]" />
          Detailed view
        </button>
      </div>
    </>
  );
}

function FactList({ rows }: { rows: [string, string][] }) {
  if (rows.length === 0) return null;
  return (
    <dl className={`${STAT_TILE} my-1.5 space-y-0.5`}>
      {rows.map(([label, value]) => (
        <div key={label} className="flex items-baseline justify-between gap-2">
          <dt className={STAT_LABEL}>{label}</dt>
          <dd className={STAT_VALUE} title={value}>
            {value}
          </dd>
        </div>
      ))}
    </dl>
  );
}

function PilotCard({
  pilot,
  isSos,
  following,
  onToggleFollow,
  detailedPoiId,
  onOpenDetailed,
  onClear,
}: {
  pilot: PilotState;
  isSos: boolean;
  following: boolean;
  onToggleFollow: () => void;
  detailedPoiId: string | null;
  onOpenDetailed: (poiId: string) => void;
  onClear: () => void;
}) {
  const cs = pilot.status?.crimeStat ?? 0;
  const shieldLevel = getShieldLevel(pilot.status?.shipHealth);
  const alert = isSos || cs > 0;
  return (
    <>
      <CardHeader
        icon={<Radio className="h-3 w-3" />}
        kicker="Selected pilot"
        title={pilot.callsign}
        subtitle={`${pilot.status?.shipName || 'On foot / EVA'}${
          pilot.status?.shipClass ? ` · ${pilot.status.shipClass}` : ''
        }`}
        onClear={onClear}
      />

      {alert && (
        <div className="mb-2 flex items-center gap-2 rounded-sm border border-red-500/35 bg-red-500/15 px-2.5 py-1.5 text-[11px] text-red-200">
          <ShieldAlert className="h-3.5 w-3.5 shrink-0 text-red-400" />
          <span>{isSos ? 'Active SOS distress signal' : `CrimeStat level ${cs}`}</span>
        </div>
      )}

      <div className="grid grid-cols-2 gap-1.5">
        <Stat label="Speed" value={`${Math.round(pilot.position?.speed ?? 0)} m/s`} />
        <Stat label="Altitude" value={formatDistanceMeters(pilot.position?.altitude ?? 0)} />
        <Stat
          label="Hull / shield"
          value={
            pilot.status?.shipHealth
              ? `${Math.round(pilot.status.shipHealth.hull)}% / ${shieldLevel === null ? '—' : `${Math.round(shieldLevel)}%`}`
              : '—'
          }
        />
        <Stat label="Ref frame" value={pilot.position?.referenceFrame || 'System'} />
      </div>

      <div className="mt-2.5 flex items-center gap-2">
        <button
          type="button"
          onClick={onToggleFollow}
          className={`inline-flex flex-1 cursor-pointer items-center justify-center gap-1.5 rounded-sm border px-2.5 py-1.5 text-xs font-medium transition-colors ${
            following
              ? 'border-amber-400/40 bg-amber-500/20 text-amber-200'
              : 'border-white/[0.16] bg-[#171a22] text-[#f1f5f9] hover:bg-white/[0.10]'
          }`}
        >
          <Navigation className="h-3.5 w-3.5" />
          {following ? 'Following' : 'Follow pilot'}
        </button>
        {detailedPoiId && (
          <button
            type="button"
            onClick={() => onOpenDetailed(detailedPoiId)}
            title="Open Detailed 3D View"
            className="inline-flex cursor-pointer items-center justify-center gap-1.5 rounded-sm border border-white/[0.1] bg-[#12141a] px-2.5 py-1.5 text-xs font-medium text-[#94a3b8] transition-colors hover:text-[#f1f5f9]"
          >
            <Box className="h-3.5 w-3.5 text-[#64748b]" />
            Detailed
          </button>
        )}
      </div>
    </>
  );
}
