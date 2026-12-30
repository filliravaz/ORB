import { memo } from 'react';
import {
  Box,
  ChevronDown,
  ChevronLeft,
  Eye,
  EyeOff,
  MapPin,
  Navigation,
  Search,
  Star,
  Users,
} from 'lucide-react';
import { getPilotShard, useFleetStore, type PilotState } from '../../store/fleetStore';
import { formatShardTooltip, getShardColor } from '../../store/shardColors';
import type { CelestialBodyData, PoiSummaryData } from '../../types/assets';
import { POI_TYPE_INFO } from '../../map/shared/poiTaxonomy';
import { bodyTypeLabel, type BodyNode, type MoonNode, type StarmapTree } from './starmapModel';
import { StarmapFilters } from './StarmapFilters';
import { activeFilterCount, groupByType, type PoiCounts, type PoiFilter } from './starmapPoi';
import type { RemoteHit } from './useStarmapSearch';
import {
  CONDENSED_FONT,
  ICON_BUTTON,
  PANEL,
  PANEL_DIVIDER,
  PANEL_HEADING,
  ROW_BASE,
  ROW_IDLE,
  ROW_SELECTED,
  TAG,
} from './starmapStyles';

export interface SystemOption {
  id: string;
  name: string;
}

export interface StarmapLeftPanelProps {
  systems: SystemOption[];
  activeSystemId: string;
  usingSynthetic: boolean;
  systemName: string | null;
  query: string;
  onQueryChange: (query: string) => void;
  onSelectSystem: (systemId: string) => void;
  onSelectDemo: () => void;
  tree: StarmapTree;
  /** Set while searching; `total` can exceed the `shown` rows. */
  matches: { shown: number; total: number } | null;
  counts: PoiCounts;
  filter: PoiFilter;
  onFilterChange: (filter: PoiFilter) => void;
  remoteHits: RemoteHit[];
  onSelectRemote: (hit: RemoteHit) => void;
  /** Bodies (and `DEEP_SPACE`) whose POIs are listed. */
  expanded: ReadonlySet<string>;
  onToggleExpand: (bodyId: string) => void;
  /** `${kind}:${id}` of the active selection, or null. */
  selectedKey: string | null;
  detailedPoiIds: ReadonlySet<string>;
  onFocusBody: (bodyId: string) => void;
  onFlyBody: (bodyId: string) => void;
  onFocusPoi: (poiId: string) => void;
  onFlyPoi: (poiId: string) => void;
  onOpenPoiDetailed: (poiId: string) => void;
  pilots: PilotState[];
  selectedPilotId: string | null;
  followingPilotId: string | null;
  sosCallsigns: ReadonlySet<string>;
  onSelectPilot: (pilotId: string, fly: boolean) => void;
  onToggleFollow: (pilotId: string) => void;
  onCollapse: () => void;
}

export function StarmapLeftPanel(props: StarmapLeftPanelProps) {
  const {
    systems,
    activeSystemId,
    usingSynthetic,
    systemName,
    query,
    onQueryChange,
    onSelectSystem,
    onSelectDemo,
    tree,
    matches,
    counts,
    filter,
    onFilterChange,
    remoteHits,
    onSelectRemote,
    expanded,
    onToggleExpand,
    selectedKey,
    detailedPoiIds,
    onFocusBody,
    onFlyBody,
    onFocusPoi,
    onFlyPoi,
    onOpenPoiDetailed,
    pilots,
    selectedPilotId,
    followingPilotId,
    sosCallsigns,
    onSelectPilot,
    onToggleFollow,
    onCollapse,
  } = props;

  const searching = query.trim().length > 0;
  const filtering = activeFilterCount(filter) > 0;
  const hasTree = tree.star !== null || tree.bodies.length > 0 || tree.orphanPois.length > 0;

  return (
    <aside className={`${PANEL} flex h-full w-[296px] flex-col overflow-hidden`}>
      <header className="flex items-center justify-between px-3 pt-2.5 pb-2">
        <span className={`${PANEL_HEADING} text-[#cbd5e1]`}>Starmap</span>
        <button
          type="button"
          onClick={onCollapse}
          title="Collapse panel"
          className={ICON_BUTTON}
        >
          <ChevronLeft className="h-3.5 w-3.5" />
        </button>
      </header>

      <div className="px-3 pb-2.5">
        <label className="flex items-center gap-2 rounded-sm border border-white/[0.12] bg-[#0e1015] px-2 py-1.5 focus-within:border-white/30">
          <Search className="h-3.5 w-3.5 shrink-0 text-[#64748b]" />
          <input
            type="search"
            value={query}
            onChange={(e) => onQueryChange(e.target.value)}
            placeholder="Search bodies and POIs"
            className="min-w-0 flex-1 bg-transparent text-xs text-[#f1f5f9] placeholder:text-[#475569] outline-none"
          />
        </label>
      </div>

      <SystemTabs
        systems={systems}
        activeSystemId={activeSystemId}
        usingSynthetic={usingSynthetic}
        systemName={systemName}
        onSelectSystem={onSelectSystem}
        onSelectDemo={onSelectDemo}
      />

      <StarmapFilters counts={counts} filter={filter} onChange={onFilterChange} />

      <div className="flex items-center justify-between px-3 pt-2 pb-1.5">
        <span className={PANEL_HEADING}>
          <span className="mono-telemetry text-[#e2e8f0]">
            {matches && !filtering ? matches.total : tree.positionCount}
          </span>{' '}
          {searching || filtering ? 'matches' : 'positions'}
        </span>
        <span className="text-[10px] uppercase tracking-[0.12em] text-[#64748b]">
          Double-click to fly
        </span>
      </div>

      <div className={`min-h-0 flex-1 overflow-y-auto px-1.5 pb-2 ${PANEL_DIVIDER}`}>
        {matches && matches.total > matches.shown && (
          <div className="px-2 pt-1.5 text-[10px] text-[#64748b]">
            Best {matches.shown} shown. Type more to narrow.
          </div>
        )}

        {hasTree ? (
          <BodyTree
            tree={tree}
            expanded={expanded}
            forceOpen={searching || filtering}
            selectedKey={selectedKey}
            detailedPoiIds={detailedPoiIds}
            onToggleExpand={onToggleExpand}
            onFocusBody={onFocusBody}
            onFlyBody={onFlyBody}
            onFocusPoi={onFocusPoi}
            onFlyPoi={onFlyPoi}
            onOpenPoiDetailed={onOpenPoiDetailed}
          />
        ) : (
          <div className="px-2 py-3 text-[11px] italic text-[#64748b]">
            {searching || filtering ? 'Nothing matches in this system.' : 'No celestial data loaded.'}
          </div>
        )}

        {remoteHits.length > 0 && <RemoteSection hits={remoteHits} onSelect={onSelectRemote} />}

        <PilotSection
          pilots={pilots}
          selectedPilotId={selectedPilotId}
          followingPilotId={followingPilotId}
          sosCallsigns={sosCallsigns}
          onSelectPilot={onSelectPilot}
          onToggleFollow={onToggleFollow}
        />
      </div>
    </aside>
  );
}

function SystemTabs({
  systems,
  activeSystemId,
  usingSynthetic,
  systemName,
  onSelectSystem,
  onSelectDemo,
}: Pick<
  StarmapLeftPanelProps,
  'systems' | 'activeSystemId' | 'usingSynthetic' | 'systemName' | 'onSelectSystem' | 'onSelectDemo'
>) {
  if (systems.length === 0) {
    return (
      <div className="flex items-center justify-between gap-2 border-y border-white/[0.07] px-3 py-2">
        <span className="truncate text-xs text-[#f1f5f9]">{systemName ?? 'No system loaded'}</span>
        {!usingSynthetic && (
          <button
            type="button"
            onClick={onSelectDemo}
            className="shrink-0 text-[11px] font-medium text-[#f1f5f9] hover:text-white cursor-pointer"
          >
            Load demo
          </button>
        )}
      </div>
    );
  }

  return (
    <div
      role="tablist"
      className="flex items-stretch gap-px border-y border-white/[0.07] bg-black/20"
    >
      {systems.map((sys) => {
        const active = !usingSynthetic && sys.id === activeSystemId;
        return (
          <button
            key={sys.id}
            type="button"
            role="tab"
            aria-selected={active}
            onClick={() => onSelectSystem(sys.id)}
            className={`${CONDENSED_FONT} relative flex-1 py-2 text-[12px] font-semibold uppercase tracking-[0.12em] transition-colors cursor-pointer ${
              active ? 'text-[#f8fafc]' : 'text-[#64748b] hover:text-[#cbd5e1]'
            }`}
          >
            {sys.name}
            {active && <span className="absolute inset-x-3 bottom-0 h-px bg-amber-400" />}
          </button>
        );
      })}
      <button
        type="button"
        role="tab"
        aria-selected={usingSynthetic}
        onClick={onSelectDemo}
        className={`${CONDENSED_FONT} relative flex-1 py-2 text-[12px] font-semibold uppercase tracking-[0.12em] transition-colors cursor-pointer ${
          usingSynthetic ? 'text-amber-200' : 'text-[#64748b] hover:text-[#cbd5e1]'
        }`}
      >
        Demo
        {usingSynthetic && <span className="absolute inset-x-3 bottom-0 h-px bg-amber-400" />}
      </button>
    </div>
  );
}

const RemoteSection = memo(function RemoteSection({
  hits,
  onSelect,
}: {
  hits: RemoteHit[];
  onSelect: (hit: RemoteHit) => void;
}) {
  return (
    <section className="mt-3">
      <div className={`${PANEL_HEADING} px-2 pb-1`}>Other systems</div>
      {hits.map((hit) => (
        <button
          key={`${hit.systemId}:${hit.id}`}
          type="button"
          onClick={() => onSelect(hit)}
          className={`${ROW_BASE} ${ROW_IDLE}`}
        >
          <MapPin className="h-3 w-3 shrink-0 text-[#64748b]" />
          <span className="truncate text-[11px]" title={hit.typeLabel}>
            {hit.name}
          </span>
          <span className={TAG}>{hit.systemName}</span>
        </button>
      ))}
    </section>
  );
});

export const DEEP_SPACE = 'deep-space';

interface BodyTreeProps {
  tree: StarmapTree;
  expanded: ReadonlySet<string>;
  forceOpen: boolean;
  selectedKey: string | null;
  detailedPoiIds: ReadonlySet<string>;
  onToggleExpand: (bodyId: string) => void;
  onFocusBody: (bodyId: string) => void;
  onFlyBody: (bodyId: string) => void;
  onFocusPoi: (poiId: string) => void;
  onFlyPoi: (poiId: string) => void;
  onOpenPoiDetailed: (poiId: string) => void;
}

/** Memoized so pilot telemetry ticks never re-render the hierarchy. */
const BodyTree = memo(function BodyTree({
  tree,
  expanded,
  forceOpen,
  selectedKey,
  detailedPoiIds,
  onToggleExpand,
  onFocusBody,
  onFlyBody,
  onFocusPoi,
  onFlyPoi,
  onOpenPoiDetailed,
}: BodyTreeProps) {
  const isOpen = (id: string) => forceOpen || expanded.has(id);

  const poiRow = (poi: PoiSummaryData, depth: number) => (
    <PoiRow
      key={poi.id}
      poi={poi}
      depth={depth}
      has3D={detailedPoiIds.has(poi.id)}
      selected={selectedKey === `poi:${poi.id}`}
      onFocus={onFocusPoi}
      onFly={onFlyPoi}
      onOpenDetailed={onOpenPoiDetailed}
    />
  );

  const poiGroups = (pois: PoiSummaryData[], depth: number) =>
    groupByType(pois).map(([type, list]) => (
      <div key={type} className="space-y-px">
        <div
          className="pt-1 text-[9px] uppercase tracking-[0.14em] text-[#64748b]"
          style={{ paddingLeft: `${10 + depth * 14}px` }}
        >
          {POI_TYPE_INFO[type].label} · {list.length}
        </div>
        {list.map((p) => poiRow(p, depth))}
      </div>
    ));

  const moonRow = (moon: MoonNode) => (
    <div key={moon.body.id}>
      <BodyRow
        body={moon.body}
        depth={1}
        poiCount={moon.pois.length}
        selected={selectedKey === `body:${moon.body.id}`}
        expandable={moon.pois.length > 0}
        expanded={isOpen(moon.body.id)}
        onToggle={() => onToggleExpand(moon.body.id)}
        onFocus={onFocusBody}
        onFly={onFlyBody}
      />
      {isOpen(moon.body.id) && poiGroups(moon.pois, 2)}
    </div>
  );

  return (
    <div className="space-y-px pt-1">
      {tree.star && (
        <BodyRow
          body={tree.star}
          depth={0}
          poiCount={0}
          selected={selectedKey === `body:${tree.star.id}`}
          expandable={false}
          expanded={false}
          onToggle={undefined}
          onFocus={onFocusBody}
          onFly={onFlyBody}
        />
      )}

      {tree.bodies.map((node: BodyNode) => {
        const open = isOpen(node.body.id);
        return (
          <div key={node.body.id}>
            <BodyRow
              body={node.body}
              depth={0}
              poiCount={node.poiCount}
              selected={selectedKey === `body:${node.body.id}`}
              expandable={node.pois.length > 0}
              expanded={open}
              onToggle={() => onToggleExpand(node.body.id)}
              onFocus={onFocusBody}
              onFly={onFlyBody}
            />
            <div className="space-y-px">
              {node.moons.map(moonRow)}
              {open && poiGroups(node.pois, 1)}
            </div>
          </div>
        );
      })}

      {tree.orphanPois.length > 0 && (
        <div className="pt-2">
          <button
            type="button"
            aria-expanded={isOpen(DEEP_SPACE)}
            onClick={() => onToggleExpand(DEEP_SPACE)}
            className="flex w-full cursor-pointer items-center gap-1 px-2 pb-1 text-[10px] uppercase tracking-[0.14em] text-[#64748b] hover:text-[#cbd5e1]"
          >
            <ChevronDown
              className={`h-3 w-3 transition-transform ${isOpen(DEEP_SPACE) ? '' : '-rotate-90'}`}
            />
            Deep space · {tree.orphanPois.length}
          </button>
          {isOpen(DEEP_SPACE) && poiGroups(tree.orphanPois, 0)}
        </div>
      )}
    </div>
  );
});

interface BodyRowProps {
  body: CelestialBodyData;
  depth: number;
  poiCount: number;
  selected: boolean;
  expandable: boolean;
  expanded: boolean;
  onToggle: (() => void) | undefined;
  onFocus: (id: string) => void;
  onFly: (id: string) => void;
}

function BodyRow({
  body,
  depth,
  poiCount,
  selected,
  expandable,
  expanded,
  onToggle,
  onFocus,
  onFly,
}: BodyRowProps) {
  const isStation = body.kind === 'station';
  const isStar = body.kind === 'star';
  const dotColor = isStar
    ? '#fbbf24'
    : isStation
      ? '#fb923c'
      : body.color || (depth > 0 ? '#94a3b8' : '#38bdf8');
  const nameClass = isStation ? 'text-orange-300' : 'text-[#f8fafc]';

  return (
    <div
      className={`${ROW_BASE} ${selected ? ROW_SELECTED : ROW_IDLE}`}
      style={{ paddingLeft: `${8 + depth * 14}px` }}
      onClick={() => onFocus(body.id)}
      onDoubleClick={() => onFly(body.id)}
      role="button"
      tabIndex={0}
      onKeyDown={(e) => {
        // Enter on the nested expand button must not also focus the body.
        if (e.key === 'Enter' && e.target === e.currentTarget) onFocus(body.id);
      }}
    >
      {expandable ? (
        <button
          type="button"
          aria-label={`${expanded ? 'Hide' : 'Show'} POIs on ${body.name}`}
          aria-expanded={expanded}
          onClick={(e) => {
            e.stopPropagation();
            onToggle?.();
          }}
          onDoubleClick={(e) => e.stopPropagation()}
          className="-ml-1 inline-flex h-4 w-4 shrink-0 items-center justify-center rounded text-[#64748b] hover:text-[#f8fafc]"
        >
          <ChevronDown
            className={`h-3 w-3 transition-transform ${expanded ? '' : '-rotate-90'}`}
          />
        </button>
      ) : (
        <span className="inline-block w-3 shrink-0" />
      )}
      <span
        className="h-2 w-2 shrink-0 rounded-full"
        style={{ backgroundColor: dotColor }}
      />
      <span className={`truncate ${depth === 0 ? 'font-medium' : ''} ${nameClass}`}>
        {body.name}
      </span>
      {poiCount > 0 && (
        <span
          title={`${poiCount} POI${poiCount === 1 ? '' : 's'}`}
          className="mono-telemetry shrink-0 rounded-sm border border-white/[0.12] bg-[#0e1015] px-1 text-[10px] text-[#94a3b8]"
        >
          {poiCount}
        </span>
      )}
      <span className={TAG}>{isStar ? 'Star' : bodyTypeLabel(body.kind)}</span>
    </div>
  );
}

interface PoiRowProps {
  poi: PoiSummaryData;
  depth: number;
  has3D: boolean;
  selected: boolean;
  onFocus: (id: string) => void;
  onFly: (id: string) => void;
  onOpenDetailed: (id: string) => void;
}

function PoiRow({ poi, depth, has3D, selected, onFocus, onFly, onOpenDetailed }: PoiRowProps) {
  return (
    <div
      className={`group flex items-center gap-1 rounded-sm border-l-2 py-0.5 pr-1 transition-colors ${
        selected ? ROW_SELECTED : ROW_IDLE
      }`}
      style={{ paddingLeft: `${8 + depth * 14}px` }}
    >
      <button
        type="button"
        onClick={() => onFocus(poi.id)}
        onDoubleClick={() => onFly(poi.id)}
        className="flex min-w-0 flex-1 cursor-pointer items-center gap-1.5 py-0.5 text-left"
      >
        <MapPin className="h-3 w-3 shrink-0 text-[#64748b]" />
        <span className="truncate text-[11px]">{poi.name}</span>
        {has3D && (
          <span className="ml-auto shrink-0 rounded-sm border border-white/[0.14] px-1 text-[9px] font-semibold text-[#94a3b8]">
            3D
          </span>
        )}
      </button>
      <button
        type="button"
        onClick={() => onOpenDetailed(poi.id)}
        title="Open in Detailed View"
        className="shrink-0 cursor-pointer rounded p-1 text-[#64748b] opacity-60 transition-opacity hover:bg-white/[0.06] hover:text-[#f1f5f9] group-hover:opacity-100"
      >
        <Box className="h-3 w-3" />
      </button>
    </div>
  );
}

interface PilotSectionProps {
  pilots: PilotState[];
  selectedPilotId: string | null;
  followingPilotId: string | null;
  sosCallsigns: ReadonlySet<string>;
  onSelectPilot: (pilotId: string, fly: boolean) => void;
  onToggleFollow: (pilotId: string) => void;
}

function PilotSection({
  pilots,
  selectedPilotId,
  followingPilotId,
  sosCallsigns,
  onSelectPilot,
  onToggleFollow,
}: PilotSectionProps) {
  const shards = useFleetStore((s) => s.shards);
  const excludedPilotIds = useFleetStore((s) => s.excludedPilotIds);
  const hiddenShardKeys = useFleetStore((s) => s.hiddenShardKeys);
  const toggleShardHidden = useFleetStore((s) => s.toggleShardHidden);

  const activeShards = shards
    .map((s) => ({
      ...s,
      opCount: s.pilotIds.filter((id) => !excludedPilotIds.includes(id)).length,
    }))
    .filter((s) => s.opCount > 0);

  return (
    <section className="mt-3 space-y-1.5 px-1">
      <div className="flex items-center justify-between px-1">
        <span className={`${PANEL_HEADING} inline-flex items-center gap-1.5`}>
          <Users className="h-3 w-3" />
          Online pilots
        </span>
        <span className="mono-telemetry text-[11px] text-[#cbd5e1]">{pilots.length}</span>
      </div>

      {activeShards.length > 0 && (
        <div className="flex flex-wrap gap-1 px-1">
          {activeShards.map((shard) => {
            const hidden = hiddenShardKeys.includes(shard.key);
            const color = getShardColor(shard.colorIndex);
            return (
              <button
                key={shard.key}
                type="button"
                aria-pressed={!hidden}
                title={`${formatShardTooltip(shard)} — click to ${hidden ? 'show' : 'hide'} in visualization`}
                onClick={() => toggleShardHidden(shard.key)}
                className={`inline-flex items-center gap-1 rounded-sm border px-1.5 py-0.5 text-[10px] mono-telemetry transition-colors cursor-pointer ${
                  hidden
                    ? 'border-white/[0.08] bg-[#0e1015] text-[#64748b] line-through opacity-70 hover:opacity-100'
                    : color.activeChip
                }`}
              >
                <span className={`h-1.5 w-1.5 rounded-full ${hidden ? 'bg-[#475569]' : color.dot}`} />
                <span>{shard.label}</span>
                {shard.isTarget && (
                  <Star className="h-2.5 w-2.5 fill-emerald-400 text-emerald-400" />
                )}
                {hidden ? <EyeOff className="h-2.5 w-2.5" /> : <Eye className="h-2.5 w-2.5 opacity-75" />}
              </button>
            );
          })}
        </div>
      )}

      {pilots.length === 0 ? (
        <div className="px-1 py-1 text-[11px] italic text-[#64748b]">
          No active pilot telemetry.
        </div>
      ) : (
        <div className="space-y-px">
          {pilots.map((pilot) => {
            const selected = selectedPilotId === pilot.pilotId;
            const following = followingPilotId === pilot.pilotId;
            const hasSos = sosCallsigns.has(pilot.callsign.trim().toLowerCase());
            const cs = pilot.status?.crimeStat ?? 0;
            const shard = getPilotShard(pilot.pilotId, shards);
            const shardColor = shard ? getShardColor(shard.colorIndex) : null;
            return (
              <div
                key={pilot.pilotId}
                className={`flex items-center gap-1 rounded-sm border-l-2 pr-1 ${
                  selected ? ROW_SELECTED : ROW_IDLE
                }`}
              >
                <button
                  type="button"
                  onClick={() => onSelectPilot(pilot.pilotId, false)}
                  onDoubleClick={() => onSelectPilot(pilot.pilotId, true)}
                  className="min-w-0 flex-1 cursor-pointer px-2 py-1 text-left"
                >
                  <div className="flex items-center gap-1.5">
                    <span
                      className={`h-1.5 w-1.5 shrink-0 rounded-full ${
                        hasSos || cs > 0 ? 'bg-red-500' : 'bg-sky-400'
                      }`}
                    />
                    <span className="truncate text-xs font-medium text-[#f8fafc]">
                      {pilot.callsign}
                    </span>
                    {shard && shardColor && (
                      <span
                        title={formatShardTooltip(shard)}
                        className={`inline-flex items-center gap-0.5 rounded-sm border px-1 text-[9.5px] font-medium mono-telemetry ${shardColor.badge}`}
                      >
                        <span className={`h-1 w-1 rounded-full ${shardColor.dot}`} />
                        {shard.label}
                      </span>
                    )}
                    {hasSos && (
                      <span className="rounded-sm bg-red-500/20 px-1 text-[10px] font-semibold text-red-300">
                        SOS
                      </span>
                    )}
                    {cs > 0 && (
                      <span className="mono-telemetry rounded-sm bg-red-500/15 px-1 text-[10px] font-medium text-red-300">
                        CS{cs}
                      </span>
                    )}
                  </div>
                  <div className="mono-telemetry truncate pl-3 text-[10px] text-[#64748b]">
                    {pilot.status?.shipName || 'EVA'} · {Math.round(pilot.position?.speed ?? 0)} m/s
                  </div>
                </button>
                <button
                  type="button"
                  title={following ? 'Stop following' : 'Follow pilot'}
                  onClick={() => onToggleFollow(pilot.pilotId)}
                  className={`shrink-0 cursor-pointer rounded border p-1 transition-colors ${
                    following
                      ? 'border-amber-400/40 bg-amber-500/20 text-amber-200'
                      : 'border-white/[0.08] bg-[#12141a] text-[#64748b] hover:text-[#f1f5f9]'
                  }`}
                >
                  <Navigation className="h-3 w-3" />
                </button>
              </div>
            );
          })}
        </div>
      )}
    </section>
  );
}
