import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { AlertTriangle, ChevronRight, FileWarning, Loader2, Orbit } from 'lucide-react';
import { matchCatalogPoi } from '../../map/simple/groundedPoiHelpers';
import {
  StarmapEngine,
  type StarmapHudStats,
  type StarmapLayerToggles,
  type StarmapSelection,
} from '../../map/simple/StarmapEngine';
import { sharedAssetRequestManager } from '../../map/shared/AssetRequestManager';
import { getActiveSosCallsigns } from '../flat/telemetryHelpers';
import { SYNTHETIC_DEMO_SYSTEM } from '../../map/simple/syntheticSystem';
import { getVisiblePilots, useFleetStore } from '../../store/fleetStore';
import { useViewStore } from '../../store/viewStore';
import type { UniverseSystemData } from '../../types/assets';
import {
  buildStarmapTree,
  filterStarmapTree,
  resolveSystemUrl,
} from './starmapModel';
import { countPois, filterPoiIds, NO_FILTER, type PoiFilter } from './starmapPoi';
import { useLocalSearch, useRemoteSearch, type RemoteHit } from './useStarmapSearch';
import { StarmapBottomBar, type StarmapCameraAction } from './StarmapBottomBar';
import { StarmapInspector } from './StarmapInspector';
import { StarmapLabelLayer } from './StarmapLabelLayer';
import { DEEP_SPACE, StarmapLeftPanel } from './StarmapLeftPanel';
import { CONDENSED_FONT, KEY_CAP, PANEL } from './starmapStyles';
import { isTextEntryTarget } from '../../map/shared/orbitKeyboard';

const DEFAULT_LAYERS: StarmapLayerToggles = {
  orbits: true,
  pois: true,
  surfacePois: true,
  labels: true,
  trails: true,
  zones: true,
};

const LEFT_OPEN_PX = 312;
const LEFT_COLLAPSED_PX = 56;
const RIGHT_PX = 296;

export function SimpleView() {
  const {
    activeSystemId,
    assetCatalog,
    assetBaseUrl,
    assetStatus,
    graphicsMode,
    setActiveSystemId,
    setGraphicsMode,
    openPoiInDetailedView,
  } = useViewStore();

  const rawPilots = useFleetStore((s) => s.pilots);
  const shards = useFleetStore((s) => s.shards);
  const excludedPilotIds = useFleetStore((s) => s.excludedPilotIds);
  const hiddenShardKeys = useFleetStore((s) => s.hiddenShardKeys);
  const pilots = useMemo(
    () =>
      getVisiblePilots({
        pilots: rawPilots,
        shards,
        excludedPilotIds,
        hiddenShardKeys,
      }),
    [rawPilots, shards, excludedPilotIds, hiddenShardKeys],
  );
  const alerts = useFleetStore((s) => s.alerts);
  const selectedPilotId = useFleetStore((s) => s.selectedPilotId);
  const selectPilot = useFleetStore((s) => s.selectPilot);

  const canvasHostRef = useRef<HTMLDivElement | null>(null);
  const labelOverlayRef = useRef<HTMLDivElement | null>(null);
  const labelLayerRef = useRef<StarmapLabelLayer | null>(null);
  const engineRef = useRef<StarmapEngine | null>(null);
  const hudListenerRef = useRef<((stats: StarmapHudStats) => void) | null>(null);

  const [sidebarOpen, setSidebarOpen] = useState(() =>
    typeof window === 'undefined' ? true : window.matchMedia('(min-width: 1024px)').matches,
  );
  const [uiHidden, setUiHidden] = useState(false);
  const [usingSynthetic, setUsingSynthetic] = useState(false);
  const [fetchedSystem, setFetchedSystem] = useState<{
    key: string;
    data: UniverseSystemData | null;
    error: string | null;
  }>({ key: '', data: null, error: null });
  const [selection, setSelection] = useState<StarmapSelection | null>(null);
  const [followingPilotId, setFollowingPilotId] = useState<string | null>(null);
  const [layers, setLayers] = useState<StarmapLayerToggles>(DEFAULT_LAYERS);
  const [query, setQuery] = useState('');
  const [expanded, setExpanded] = useState<ReadonlySet<string>>(() => new Set());
  const [revealedPoiId, setRevealedPoiId] = useState<string | null>(null);
  // Keyed by system so filters never carry over to one that lacks those types.
  const [filterState, setFilterState] = useState<{ key: string; filter: PoiFilter }>({
    key: '',
    filter: NO_FILTER,
  });
  /** POI picked in another system, selected once that system has loaded. */
  const pendingPoiRef = useRef<{ systemId: string; poiId: string } | null>(null);

  const activeFetchKey =
    !usingSynthetic && assetCatalog ? `${assetBaseUrl}::${activeSystemId}` : '';

  const systemData: UniverseSystemData | null = usingSynthetic
    ? SYNTHETIC_DEMO_SYSTEM
    : activeFetchKey && fetchedSystem.key === activeFetchKey
      ? fetchedSystem.data
      : null;

  const systemLoading = Boolean(activeFetchKey) && fetchedSystem.key !== activeFetchKey;

  const systemError =
    !usingSynthetic && activeFetchKey && fetchedSystem.key === activeFetchKey
      ? fetchedSystem.error
      : null;

  const effectiveSelection = useMemo<StarmapSelection | null>(() => {
    if (selection) return selection;
    if (selectedPilotId && pilots[selectedPilotId]) {
      return { kind: 'pilot', id: selectedPilotId };
    }
    return null;
  }, [selection, selectedPilotId, pilots]);

  const selectedKey = effectiveSelection ? `${effectiveSelection.kind}:${effectiveSelection.id}` : null;

  // Mount the Three.js engine once; label DOM and HUD stats are fed through refs.
  useEffect(() => {
    const host = canvasHostRef.current;
    const overlayEl = labelOverlayRef.current;
    if (!host || !overlayEl) return;

    const labelLayer = new StarmapLabelLayer(overlayEl);
    labelLayerRef.current = labelLayer;

    const engine = new StarmapEngine(host, {
      onSelect: (sel) => {
        setSelection(sel);
        if (sel?.kind === 'pilot') {
          selectPilot(sel.id);
        }
      },
      onLabelsFrame: (labels) => labelLayerRef.current?.render(labels),
      onHudStats: (stats) => hudListenerRef.current?.(stats),
      onFollowChange: setFollowingPilotId,
    });
    engineRef.current = engine;

    return () => {
      engine.dispose();
      engineRef.current = null;
      labelLayer.dispose();
      labelLayerRef.current = null;
    };
  }, [selectPilot]);

  useEffect(() => {
    engineRef.current?.setGraphicsMode(graphicsMode);
  }, [graphicsMode]);

  useEffect(() => {
    engineRef.current?.setLayerVisibility(layers);
  }, [layers]);

  useEffect(() => {
    engineRef.current?.setSelection(effectiveSelection);
  }, [effectiveSelection]);

  useEffect(() => {
    engineRef.current?.setCatalogPois(assetCatalog?.pois);
  }, [assetCatalog]);

  // Load the universe system JSON for the active catalog entry.
  useEffect(() => {
    if (!activeFetchKey || !assetCatalog) return;

    const entry = assetCatalog.systems.find(
      (s) => s.id.toLowerCase() === activeSystemId.toLowerCase(),
    );
    const url = resolveSystemUrl(assetBaseUrl, activeSystemId, entry?.path);

    const controller = new AbortController();

    sharedAssetRequestManager
      .fetchJson<UniverseSystemData>(url, {
        cache: 'no-cache',
        priority: 'high',
        signal: controller.signal,
      })
      .then((json) => {
        if (controller.signal.aborted) return;
        setFetchedSystem({ key: activeFetchKey, data: json, error: null });
      })
      .catch((err: unknown) => {
        if (controller.signal.aborted) return;
        setFetchedSystem({
          key: activeFetchKey,
          data: null,
          error: err instanceof Error ? err.message : 'Failed to load system manifest',
        });
      });

    return () => {
      controller.abort();
    };
  }, [activeFetchKey, assetCatalog, assetBaseUrl, activeSystemId]);

  useEffect(() => {
    const knownSystems = assetCatalog?.systems.flatMap((s) => [s.id, s.name]);
    engineRef.current?.setSystem(systemData, assetBaseUrl, knownSystems);
  }, [systemData, assetBaseUrl, assetCatalog]);

  // Declared after the setSystem effect, so the engine already holds the new system.
  useEffect(() => {
    const pending = pendingPoiRef.current;
    if (!pending) return;
    const stillWanted = !usingSynthetic && activeSystemId === pending.systemId && !systemError;
    if (stillWanted && !systemData) return;
    pendingPoiRef.current = null;
    if (stillWanted && systemData?.pois?.some((p) => p.id === pending.poiId)) {
      setSelection({ kind: 'poi', id: pending.poiId });
      engineRef.current?.flyToPoi(pending.poiId);
    }
  }, [systemData, systemError, activeSystemId, usingSynthetic]);

  // Hierarchy and label tiers are derived once per loaded system.
  const tree = useMemo(() => buildStarmapTree(systemData), [systemData]);

  useEffect(() => {
    labelLayerRef.current?.setTree(tree);
  }, [tree]);

  const detailedPoiIds = useMemo(() => {
    const ids = new Set<string>();
    for (const poi of systemData?.pois ?? []) {
      if (matchCatalogPoi(poi, assetCatalog?.pois)) ids.add(poi.id);
    }
    return ids;
  }, [systemData, assetCatalog]);

  const systemKey = usingSynthetic ? 'demo' : activeFetchKey;
  const filter = filterState.key === systemKey ? filterState.filter : NO_FILTER;
  const changeFilter = useCallback(
    (next: PoiFilter) => setFilterState({ key: systemKey, filter: next }),
    [systemKey],
  );
  const filteredPoiIds = useMemo(
    () => filterPoiIds(systemData?.pois ?? [], filter, detailedPoiIds),
    [systemData, filter, detailedPoiIds],
  );
  const poiCounts = useMemo(
    () => countPois(systemData?.pois ?? [], detailedPoiIds),
    [systemData, detailedPoiIds],
  );

  // The engine drops the filter in setSystem, so this also re-applies it after a load.
  useEffect(() => {
    engineRef.current?.setPoiFilter(filteredPoiIds);
  }, [filteredPoiIds, systemData, assetBaseUrl]);

  const search = useLocalSearch(systemData, query);
  const remoteHits = useRemoteSearch(
    usingSynthetic ? null : assetCatalog,
    assetBaseUrl,
    activeSystemId,
    query,
  );

  const visibleTree = useMemo(() => {
    if (!search && !filteredPoiIds) return tree;
    const poiIds = !search
      ? filteredPoiIds!
      : filteredPoiIds
        ? new Set([...search.poiIds].filter((id) => filteredPoiIds.has(id)))
        : search.poiIds;
    // Filters are about POIs: while one is on, bodies only show as ancestors.
    const bodyIds = search && !filteredPoiIds ? search.bodyIds : new Set<string>();
    return filterStarmapTree(tree, bodyIds, poiIds);
  }, [tree, search, filteredPoiIds]);

  const sosCallsigns = useMemo(() => getActiveSosCallsigns(alerts), [alerts]);

  const pilotList = useMemo(
    () => Object.values(pilots).sort((a, b) => a.callsign.localeCompare(b.callsign)),
    [pilots],
  );

  const selectedPilot =
    effectiveSelection?.kind === 'pilot' ? (pilots[effectiveSelection.id] ?? null) : null;

  const selectedPoi = useMemo(() => {
    if (effectiveSelection?.kind !== 'poi' || !systemData?.pois) return null;
    return systemData.pois.find((p) => p.id === effectiveSelection.id) ?? null;
  }, [effectiveSelection, systemData]);

  const selectedBody = useMemo(() => {
    if (effectiveSelection?.kind !== 'body' || !systemData) return null;
    if (systemData.star?.id === effectiveSelection.id) return systemData.star;
    return systemData.bodies.find((b) => b.id === effectiveSelection.id) ?? null;
  }, [effectiveSelection, systemData]);

  // Open the list that holds a newly selected POI (e.g. one picked on the map).
  if (selectedPoi && selectedPoi.id !== revealedPoiId) {
    const parentId = selectedPoi.parentBodyId;
    const onBody = systemData?.bodies.some((b) => b.id === parentId);
    setRevealedPoiId(selectedPoi.id);
    setExpanded((prev) => new Set(prev).add(onBody ? parentId! : DEEP_SPACE));
  }

  const selectedPoiParentName = selectedPoi?.parentBodyId
    ? ([...(systemData?.bodies ?? []), ...(systemData?.star ? [systemData.star] : [])].find(
        (b) => b.id === selectedPoi.parentBodyId,
      )?.name ?? null)
    : null;

  const defaultDetailedPoiId = useMemo(() => {
    if (selectedPoi) return selectedPoi.id;
    if (systemData?.pois && systemData.pois.length > 0) return systemData.pois[0].id;
    if (assetCatalog?.pois && assetCatalog.pois.length > 0) return assetCatalog.pois[0].id;
    return null;
  }, [selectedPoi, systemData, assetCatalog]);

  const systemOptions = useMemo(
    () => (assetCatalog?.systems ?? []).map((s) => ({ id: s.id, name: s.name })),
    [assetCatalog],
  );

  // Stable callbacks: the tree and pilot list are memoized on these identities.
  const toggleLayer = useCallback((key: keyof StarmapLayerToggles) => {
    setLayers((prev) => ({ ...prev, [key]: !prev[key] }));
  }, []);

  const toggleExpand = useCallback((bodyId: string) => {
    setExpanded((prev) => {
      const next = new Set(prev);
      if (next.has(bodyId)) next.delete(bodyId);
      else next.add(bodyId);
      return next;
    });
  }, []);

  const focusBody = useCallback((bodyId: string) => {
    setSelection({ kind: 'body', id: bodyId });
    engineRef.current?.focusBody(bodyId);
  }, []);

  const flyBody = useCallback((bodyId: string) => {
    setSelection({ kind: 'body', id: bodyId });
    engineRef.current?.flyToBody(bodyId);
  }, []);

  const focusPoi = useCallback((poiId: string) => {
    setSelection({ kind: 'poi', id: poiId });
    engineRef.current?.focusPoi(poiId);
  }, []);

  const flyPoi = useCallback((poiId: string) => {
    setSelection({ kind: 'poi', id: poiId });
    engineRef.current?.flyToPoi(poiId);
  }, []);

  const selectRemote = useCallback(
    (hit: RemoteHit) => {
      const entry = assetCatalog?.systems.find(
        (s) => s.id.toLowerCase() === hit.systemId.toLowerCase(),
      );
      const systemId = entry?.id ?? hit.systemId;
      pendingPoiRef.current = { systemId, poiId: hit.id };
      setSelection(null);
      selectPilot(null);
      setUsingSynthetic(false);
      setActiveSystemId(systemId);
    },
    [assetCatalog, selectPilot, setActiveSystemId],
  );

  const selectPilotRow = useCallback(
    (pilotId: string, fly: boolean) => {
      const p = useFleetStore.getState().pilots[pilotId];
      setSelection({ kind: 'pilot', id: pilotId });
      selectPilot(pilotId);
      if (fly) {
        engineRef.current?.followPilot(pilotId);
      } else {
        engineRef.current?.focusPilot(pilotId, p?.callsign);
      }
    },
    [selectPilot],
  );

  const toggleFollow = useCallback(
    (pilotId: string) => {
      engineRef.current?.followPilot(followingPilotId === pilotId ? null : pilotId);
    },
    [followingPilotId],
  );

  const clearSelection = useCallback(() => {
    setSelection(null);
    selectPilot(null);
  }, [selectPilot]);

  const runCameraAction = useCallback((action: StarmapCameraAction) => {
    const engine = engineRef.current;
    if (!engine) return;
    switch (action) {
      case 'overview':
        engine.focusOverview();
        break;
      case 'selection':
        engine.focusSelection();
        break;
      case 'previous':
        engine.focusPrevious();
        break;
      case 'reset':
        engine.resetCamera();
        break;
    }
  }, []);

  const hideUi = useCallback(() => setUiHidden(true), []);

  // H toggles the whole HUD. Engine handles 1/3/4/5 itself.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      if (e.key !== 'h' && e.key !== 'H') return;
      if (isTextEntryTarget(e.target)) return;
      setUiHidden((v) => !v);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  const showMissingCatalogOverlay = !usingSynthetic && !assetCatalog && assetStatus !== 'loading';

  const leftWidth = sidebarOpen ? LEFT_OPEN_PX : LEFT_COLLAPSED_PX;

  return (
    <main className="relative flex-1 overflow-hidden bg-[var(--orb-bg)] select-none">
      {/* Full-bleed WebGL canvas */}
      <div ref={canvasHostRef} className="absolute inset-0" />

      {/* Imperative projected labels (declutter + DOM writes handled by StarmapLabelLayer) */}
      <div
        ref={labelOverlayRef}
        className="pointer-events-none absolute inset-0 z-10 overflow-hidden"
      />

      {(assetStatus === 'loading' || systemLoading) && (
        <div className="pointer-events-none absolute inset-0 z-20 flex items-center justify-center">
          <div className={`${PANEL} flex items-center gap-3 rounded-lg px-5 py-3.5 text-[#f1f5f9]`}>
            <Loader2 className="h-4 w-4 animate-spin text-[#94a3b8]" />
            <span className="mono-telemetry text-xs text-[#94a3b8]">Loading starmap telemetry…</span>
          </div>
        </div>
      )}

      {showMissingCatalogOverlay && (
        <div className="absolute inset-0 z-30 flex items-center justify-center bg-[#0c0d10]/70 p-6 backdrop-blur-xs">
          <div className={`${PANEL} w-full max-w-lg space-y-5 rounded-xl p-6`}>
            <div className="flex items-start gap-3">
              <div className="rounded-lg border border-amber-500/25 bg-amber-500/10 p-2.5 text-amber-400">
                <FileWarning className="h-5 w-5" />
              </div>
              <div>
                <div className="text-[11px] font-medium text-amber-400">Map assets not mounted</div>
                <h2 className="mt-0.5 text-base font-semibold text-[#f1f5f9]">
                  No external universe catalog detected
                </h2>
                <p className="mt-1 text-xs leading-relaxed text-[#94a3b8]">
                  ORB looked for{' '}
                  <code className="mono-telemetry text-[#f1f5f9]">{assetBaseUrl}/catalog.json</code>{' '}
                  and received 404. Mount your locally generated{' '}
                  <code className="mono-telemetry text-[#f1f5f9]">map-assets/</code> volume to load
                  real star systems and planet textures.
                </p>
              </div>
            </div>

            <div className="mono-telemetry space-y-1 rounded-lg border border-white/[0.08] bg-[#0e1015] p-3.5 text-[11px] text-[#94a3b8]">
              <div className="text-[#64748b]">Expected volume layout:</div>
              <div className="text-[#f1f5f9]">{assetBaseUrl}/catalog.json</div>
              <div className="text-[#64748b]">{assetBaseUrl}/universe/&lt;systemId&gt;.json</div>
            </div>

            <div className="flex flex-wrap items-center justify-between gap-3">
              <span className="text-[11px] text-[#64748b]">
                Want to test the 3D engine &amp; fleet markers right now?
              </span>
              <button
                type="button"
                onClick={() => {
                  setSelection(null);
                  setUsingSynthetic(true);
                }}
                className="inline-flex cursor-pointer items-center gap-2 rounded-lg border border-white/[0.16] bg-[#171a22] px-4 py-2 text-xs font-medium text-[#f1f5f9] transition-colors hover:bg-white/[0.10]"
              >
                <Orbit className="h-4 w-4 text-[#94a3b8]" />
                Load synthetic demo system
              </button>
            </div>
          </div>
        </div>
      )}

      {systemError && !showMissingCatalogOverlay && (
        <div className={`${PANEL} absolute top-4 left-1/2 z-30 flex -translate-x-1/2 items-center gap-3 rounded-lg border-red-500/35 px-4 py-2.5 text-xs text-red-200`}>
          <AlertTriangle className="h-4 w-4 shrink-0 text-red-400" />
          <span>{systemError}</span>
          <button
            type="button"
            onClick={() => setUsingSynthetic(true)}
            className="ml-2 cursor-pointer rounded border border-white/[0.16] bg-[#171a22] px-2.5 py-1 font-medium text-[#f1f5f9] hover:bg-white/[0.10]"
          >
            Load synthetic demo
          </button>
        </div>
      )}

      {!uiHidden && (
        <>
          <div className="pointer-events-none absolute top-3 left-1/2 z-20 -translate-x-1/2">
            <div
              className={`${CONDENSED_FONT} inline-flex items-center gap-2 rounded-sm border border-amber-400/60 bg-amber-500/20 px-3 py-1 text-[11px] font-semibold tracking-[0.14em] text-amber-100 uppercase backdrop-blur-md`}
            >
              <AlertTriangle className="h-3.5 w-3.5 shrink-0 text-amber-300" strokeWidth={2} />
              <span>Work in progress</span>
            </div>
          </div>

          <div
            className="pointer-events-none absolute top-3 bottom-3 left-3 z-20 flex"
            style={{ width: leftWidth }}
          >
            {sidebarOpen ? (
              <div className="pointer-events-auto h-full w-full">
                <StarmapLeftPanel
                  systems={systemOptions}
                  activeSystemId={activeSystemId}
                  usingSynthetic={usingSynthetic}
                  systemName={systemData?.name ?? null}
                  query={query}
                  onQueryChange={setQuery}
                  onSelectSystem={(id) => {
                    pendingPoiRef.current = null;
                    setSelection(null);
                    setUsingSynthetic(false);
                    setActiveSystemId(id);
                  }}
                  onSelectDemo={() => {
                    pendingPoiRef.current = null;
                    setSelection(null);
                    setUsingSynthetic(true);
                  }}
                  tree={visibleTree}
                  matches={search}
                  counts={poiCounts}
                  filter={filter}
                  onFilterChange={changeFilter}
                  remoteHits={remoteHits}
                  onSelectRemote={selectRemote}
                  expanded={expanded}
                  onToggleExpand={toggleExpand}
                  selectedKey={selectedKey}
                  detailedPoiIds={detailedPoiIds}
                  onFocusBody={focusBody}
                  onFlyBody={flyBody}
                  onFocusPoi={focusPoi}
                  onFlyPoi={flyPoi}
                  onOpenPoiDetailed={openPoiInDetailedView}
                  pilots={pilotList}
                  selectedPilotId={effectiveSelection?.kind === 'pilot' ? effectiveSelection.id : null}
                  followingPilotId={followingPilotId}
                  sosCallsigns={sosCallsigns}
                  onSelectPilot={selectPilotRow}
                  onToggleFollow={toggleFollow}
                  onCollapse={() => setSidebarOpen(false)}
                />
              </div>
            ) : (
              <button
                type="button"
                onClick={() => setSidebarOpen(true)}
                title="Expand starmap panel"
                className={`${PANEL} pointer-events-auto flex h-10 w-10 cursor-pointer items-center justify-center rounded-md text-[#94a3b8] transition-colors hover:bg-[#171a22] hover:text-[#f1f5f9]`}
              >
                <ChevronRight className="h-4 w-4" />
              </button>
            )}
          </div>

          <div
            className="pointer-events-none absolute top-3 bottom-3 right-3 z-20 flex"
            style={{ width: RIGHT_PX }}
          >
            <div className="pointer-events-auto h-full w-full">
              <StarmapInspector
                pilot={selectedPilot}
                poi={selectedPoi}
                poiHas3D={selectedPoi ? detailedPoiIds.has(selectedPoi.id) : false}
                body={selectedBody}
                poiParentName={selectedPoiParentName}
                catalog={usingSynthetic ? null : assetCatalog}
                defaultDetailedPoiId={defaultDetailedPoiId}
                isSos={
                  selectedPilot
                    ? sosCallsigns.has(selectedPilot.callsign.trim().toLowerCase())
                    : false
                }
                layers={layers}
                onToggleLayer={toggleLayer}
                followingPilotId={followingPilotId}
                onToggleFollow={toggleFollow}
                onClearSelection={clearSelection}
                onFlyBody={flyBody}
                onFlyPoi={flyPoi}
                onOpenPoiDetailed={openPoiInDetailedView}
              />
            </div>
          </div>

          <div
            className="pointer-events-none absolute bottom-3 z-20"
            style={{ left: leftWidth + 12, right: RIGHT_PX + 12 }}
          >
            <StarmapBottomBar
              onAction={runCameraAction}
              onHideUi={hideUi}
              graphicsMode={graphicsMode}
              onGraphicsMode={setGraphicsMode}
              hudListenerRef={hudListenerRef}
            />
          </div>
        </>
      )}

      {uiHidden && (
        <button
          type="button"
          onClick={() => setUiHidden(false)}
          className={`${PANEL} absolute right-3 bottom-3 z-20 inline-flex cursor-pointer items-center gap-2 rounded-md px-2.5 py-1.5 text-[11px] text-[#94a3b8] transition-colors hover:text-[#f1f5f9]`}
        >
          <kbd className={KEY_CAP}>H</kbd>
          <span className={`${CONDENSED_FONT} font-semibold tracking-[0.1em] uppercase`}>Show UI</span>
        </button>
      )}
    </main>
  );
}

export default SimpleView;
