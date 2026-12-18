import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  Box,
  ChevronLeft,
  ChevronRight,
  Compass,
  Crosshair,
  FileWarning,
  Globe,
  Layers,
  Loader2,
  MapPin,
  Navigation,
  Orbit,
  Radio,
  RotateCcw,
  ShieldAlert,
  Sparkles,
  Undo2,
  Users,
  X,
} from 'lucide-react';
import type { ProjectedLabel } from '../../map/simple/FleetStarmapLayer';
import {
  StarmapEngine,
  type StarmapHudStats,
  type StarmapLayerToggles,
  type StarmapSelection,
} from '../../map/simple/StarmapEngine';
import { getActiveSosCallsigns } from '../flat/telemetryHelpers';
import { SYNTHETIC_DEMO_SYSTEM } from '../../map/simple/syntheticSystem';
import { useFleetStore } from '../../store/fleetStore';
import { useViewStore, type GraphicsMode } from '../../store/viewStore';
import type {
  CelestialBodyData,
  PoiSummaryData,
  UniverseSystemData,
} from '../../types/assets';

function formatDistanceMeters(meters: number): string {
  if (!Number.isFinite(meters)) return '—';
  const abs = Math.abs(meters);
  if (abs >= 1e9) return `${(meters / 1e9).toFixed(2)} Gm`;
  if (abs >= 1e6) return `${(meters / 1e6).toFixed(2)} Mm`;
  if (abs >= 1e3) return `${(meters / 1e3).toFixed(1)} km`;
  return `${Math.round(meters)} m`;
}

function formatCoordKm(meters: number): string {
  if (!Number.isFinite(meters)) return '0';
  return `${(meters / 1000).toFixed(0)} km`;
}

function resolveSystemUrl(
  assetBaseUrl: string,
  systemId: string,
  catalogPath?: string,
): string {
  const base = assetBaseUrl.replace(/\/+$/, '');
  if (catalogPath && catalogPath.trim().length > 0) {
    const clean = catalogPath.trim();
    if (clean.startsWith('http://') || clean.startsWith('https://') || clean.startsWith('/')) {
      return clean;
    }
    return `${base}/${clean.replace(/^\/+/, '')}`;
  }
  return `${base}/universe/${systemId}.json`;
}

const LAYER_META: Array<{ key: keyof StarmapLayerToggles; label: string }> = [
  { key: 'orbits', label: 'Orbits' },
  { key: 'pois', label: 'POIs' },
  { key: 'labels', label: 'Labels' },
  { key: 'trails', label: 'Trails' },
  { key: 'zones', label: 'Zones' },
];

const GRAPHICS_MODES: Array<{ id: GraphicsMode; label: string }> = [
  { id: 'holo', label: 'Holo' },
  { id: 'low-res', label: 'Low-Res' },
  { id: 'standard', label: 'Standard' },
];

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

  const pilots = useFleetStore((s) => s.pilots);
  const alerts = useFleetStore((s) => s.alerts);
  const selectedPilotId = useFleetStore((s) => s.selectedPilotId);
  const selectPilot = useFleetStore((s) => s.selectPilot);

  const canvasHostRef = useRef<HTMLDivElement | null>(null);
  const labelOverlayRef = useRef<HTMLDivElement | null>(null);
  const labelPoolRef = useRef<HTMLDivElement[]>([]);
  const engineRef = useRef<StarmapEngine | null>(null);

  const [sidebarOpen, setSidebarOpen] = useState(true);
  const [usingSynthetic, setUsingSynthetic] = useState(false);
  const [fetchedSystem, setFetchedSystem] = useState<{
    key: string;
    data: UniverseSystemData | null;
    error: string | null;
  }>({ key: '', data: null, error: null });
  const [selection, setSelection] = useState<StarmapSelection | null>(null);
  const [followingPilotId, setFollowingPilotId] = useState<string | null>(null);
  const [layers, setLayers] = useState<StarmapLayerToggles>({
    orbits: true,
    pois: true,
    labels: true,
    trails: true,
    zones: true,
  });
  const [hudStats, setHudStats] = useState<StarmapHudStats>({
    fps: 60,
    cameraDistanceMeters: 0,
    targetLabel: 'System Origin',
    followingPilotId: null,
  });

  const activeFetchKey =
    !usingSynthetic && assetCatalog ? `${assetBaseUrl}::${activeSystemId}` : '';

  const systemData: UniverseSystemData | null = usingSynthetic
    ? SYNTHETIC_DEMO_SYSTEM
    : activeFetchKey && fetchedSystem.key === activeFetchKey
      ? fetchedSystem.data
      : null;

  const systemLoading =
    Boolean(activeFetchKey) && fetchedSystem.key !== activeFetchKey;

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

  // Imperative 60 FPS label pool updater (zero React re-renders)
  const renderProjectedLabels = useCallback((labels: ProjectedLabel[]) => {
    const container = labelOverlayRef.current;
    if (!container) return;

    const pool = labelPoolRef.current;
    while (pool.length < labels.length) {
      const el = document.createElement('div');
      el.style.position = 'absolute';
      el.style.left = '0';
      el.style.top = '0';
      el.style.willChange = 'transform';
      el.style.pointerEvents = 'none';
      el.className =
        'px-1.5 py-0.5 rounded bg-slate-950/75 border border-slate-700/60 backdrop-blur-xs whitespace-nowrap leading-tight shadow-sm';
      container.appendChild(el);
      pool.push(el);
    }

    for (let i = 0; i < pool.length; i++) {
      const el = pool[i];
      if (i >= labels.length) {
        el.style.display = 'none';
        continue;
      }

      const item = labels[i];
      el.style.display = 'block';
      el.style.transform = `translate3d(${Math.round(item.x + 10)}px, ${Math.round(item.y - 12)}px, 0)`;
      el.style.borderColor = item.selected
        ? 'rgba(245, 158, 11, 0.85)'
        : item.hasSos
          ? 'rgba(239, 68, 68, 0.85)'
          : item.kind === 'pilot'
            ? 'rgba(56, 189, 248, 0.55)'
            : 'rgba(100, 116, 139, 0.4)';

      el.replaceChildren();

      const titleRow = document.createElement('div');
      titleRow.style.fontSize = '10px';
      titleRow.style.fontWeight = '600';
      titleRow.style.color = item.color;
      titleRow.style.letterSpacing = '0.02em';

      if (item.hasSos || (item.crimeStat && item.crimeStat > 0)) {
        const badge = document.createElement('span');
        badge.style.color = '#ef4444';
        badge.style.fontWeight = '700';
        badge.style.marginRight = '4px';
        badge.textContent = item.hasSos ? 'SOS' : `CS${item.crimeStat}`;
        titleRow.appendChild(badge);
      }

      titleRow.appendChild(document.createTextNode(item.label));
      el.appendChild(titleRow);

      if (item.sublabel) {
        const subRow = document.createElement('div');
        subRow.style.fontSize = '9px';
        subRow.style.color = '#94a3b8';
        subRow.style.fontFamily = 'ui-monospace, monospace';
        subRow.textContent = item.sublabel;
        el.appendChild(subRow);
      }
    }
  }, []);

  // Mount Three.js StarmapEngine once
  useEffect(() => {
    const host = canvasHostRef.current;
    const overlayEl = labelOverlayRef.current;
    if (!host) return;

    const engine = new StarmapEngine(host, {
      onSelect: (sel) => {
        setSelection(sel);
        if (sel?.kind === 'pilot') {
          selectPilot(sel.id);
        }
      },
      onLabelsFrame: renderProjectedLabels,
      onHudStats: setHudStats,
      onFollowChange: setFollowingPilotId,
    });

    engineRef.current = engine;

    return () => {
      engine.dispose();
      engineRef.current = null;
      labelPoolRef.current = [];
      if (overlayEl) {
        overlayEl.replaceChildren();
      }
    };
  }, [renderProjectedLabels, selectPilot]);

  // Sync graphics mode, layer toggles & selection into engine
  useEffect(() => {
    engineRef.current?.setGraphicsMode(graphicsMode);
  }, [graphicsMode]);

  useEffect(() => {
    engineRef.current?.setLayerVisibility(layers);
  }, [layers]);

  useEffect(() => {
    engineRef.current?.setSelection(effectiveSelection);
  }, [effectiveSelection]);

  // Load universe system JSON when assetCatalog is mounted
  useEffect(() => {
    if (!activeFetchKey || !assetCatalog) return;

    const entry = assetCatalog.systems.find(
      (s) => s.id.toLowerCase() === activeSystemId.toLowerCase(),
    );
    const url = resolveSystemUrl(assetBaseUrl, activeSystemId, entry?.path);

    let cancelled = false;

    fetch(url, { cache: 'no-cache' })
      .then(async (res) => {
        if (!res.ok) {
          throw new Error(`HTTP ${res.status} loading ${url}`);
        }
        return (await res.json()) as UniverseSystemData;
      })
      .then((json) => {
        if (cancelled) return;
        setFetchedSystem({ key: activeFetchKey, data: json, error: null });
      })
      .catch((err: unknown) => {
        if (cancelled) return;
        setFetchedSystem({
          key: activeFetchKey,
          data: null,
          error:
            err instanceof Error
              ? err.message
              : 'Failed to load system manifest',
        });
      });

    return () => {
      cancelled = true;
    };
  }, [activeFetchKey, assetCatalog, assetBaseUrl, activeSystemId]);

  // Push loaded system into StarmapEngine
  useEffect(() => {
    engineRef.current?.setSystem(systemData, assetBaseUrl);
  }, [systemData, assetBaseUrl]);

  // Build hierarchical locations tree
  const locationTree = useMemo(() => {
    if (!systemData) {
      return {
        star: null as CelestialBodyData | null,
        topBodies: [] as CelestialBodyData[],
        childrenByParent: new Map<string, CelestialBodyData[]>(),
        poisByParent: new Map<string, PoiSummaryData[]>(),
        orphanPois: [] as PoiSummaryData[],
      };
    }

    const star = systemData.star ?? null;
    const bodyIds = new Set<string>();
    if (star) bodyIds.add(star.id);
    for (const b of systemData.bodies) bodyIds.add(b.id);

    const topBodies: CelestialBodyData[] = [];
    const childrenByParent = new Map<string, CelestialBodyData[]>();

    for (const b of systemData.bodies) {
      if (b.parentId && b.parentId !== star?.id && bodyIds.has(b.parentId)) {
        const list = childrenByParent.get(b.parentId) ?? [];
        list.push(b);
        childrenByParent.set(b.parentId, list);
      } else {
        topBodies.push(b);
      }
    }

    const poisByParent = new Map<string, PoiSummaryData[]>();
    const orphanPois: PoiSummaryData[] = [];
    for (const poi of systemData.pois ?? []) {
      if (poi.parentBodyId && bodyIds.has(poi.parentBodyId)) {
        const list = poisByParent.get(poi.parentBodyId) ?? [];
        list.push(poi);
        poisByParent.set(poi.parentBodyId, list);
      } else {
        orphanPois.push(poi);
      }
    }

    return { star, topBodies, childrenByParent, poisByParent, orphanPois };
  }, [systemData]);

  // Compute SOS callsign set for UI indicators
  const sosCallsigns = useMemo(
    () => getActiveSosCallsigns(alerts),
    [alerts],
  );

  const pilotList = useMemo(
    () =>
      Object.values(pilots).sort((a, b) =>
        a.callsign.localeCompare(b.callsign),
      ),
    [pilots],
  );

  // Selected entity details
  const selectedPilot =
    effectiveSelection?.kind === 'pilot'
      ? pilots[effectiveSelection.id] ?? null
      : null;

  const selectedPoi = useMemo(() => {
    if (effectiveSelection?.kind !== 'poi' || !systemData?.pois) return null;
    return systemData.pois.find((p) => p.id === effectiveSelection.id) ?? null;
  }, [effectiveSelection, systemData]);

  const selectedBody = useMemo(() => {
    if (effectiveSelection?.kind !== 'body' || !systemData) return null;
    if (systemData.star?.id === effectiveSelection.id) return systemData.star;
    return (
      systemData.bodies.find((b) => b.id === effectiveSelection.id) ?? null
    );
  }, [effectiveSelection, systemData]);

  const defaultDetailedPoiId = useMemo(() => {
    if (selectedPoi) return selectedPoi.id;
    if (systemData?.pois && systemData.pois.length > 0) {
      return systemData.pois[0].id;
    }
    if (assetCatalog?.pois && assetCatalog.pois.length > 0) {
      return assetCatalog.pois[0].id;
    }
    return null;
  }, [selectedPoi, systemData, assetCatalog]);

  const toggleLayer = (key: keyof StarmapLayerToggles) => {
    setLayers((prev) => ({ ...prev, [key]: !prev[key] }));
  };

  const handleSelectBody = (bodyId: string, fly: boolean) => {
    setSelection({ kind: 'body', id: bodyId });
    if (fly) {
      engineRef.current?.flyToBody(bodyId);
    } else {
      engineRef.current?.focusBody(bodyId);
    }
  };

  const handleSelectPoi = (poiId: string, fly: boolean) => {
    setSelection({ kind: 'poi', id: poiId });
    if (fly) {
      engineRef.current?.flyToPoi(poiId);
    } else {
      engineRef.current?.focusPoi(poiId);
    }
  };

  const handleSelectPilot = (pilotId: string, follow: boolean) => {
    const p = pilots[pilotId];
    setSelection({ kind: 'pilot', id: pilotId });
    selectPilot(pilotId);
    if (follow) {
      engineRef.current?.followPilot(pilotId);
    } else {
      engineRef.current?.focusPilot(pilotId, p?.callsign);
    }
  };

  const showMissingCatalogOverlay =
    !usingSynthetic && !assetCatalog && assetStatus !== 'loading';

  return (
    <main className="relative flex-1 overflow-hidden bg-[#040811] select-none">
      {/* Full-bleed WebGL Canvas Host */}
      <div ref={canvasHostRef} className="absolute inset-0" />

      {/* 60 FPS Imperative Projected Labels Layer */}
      <div
        ref={labelOverlayRef}
        className="pointer-events-none absolute inset-0 overflow-hidden z-10"
      />

      {/* System Loading Indicator */}
      {(assetStatus === 'loading' || systemLoading) && (
        <div className="pointer-events-none absolute inset-0 z-20 flex items-center justify-center">
          <div className="glass-panel-elevated rounded-xl px-5 py-3.5 flex items-center gap-3 text-sky-300">
            <Loader2 className="w-5 h-5 animate-spin" />
            <span className="text-xs uppercase tracking-[0.18em] mono-telemetry">
              Loading Starmap Telemetry…
            </span>
          </div>
        </div>
      )}

      {/* Missing Map-Assets Overlay with Synthetic Demo Option */}
      {showMissingCatalogOverlay && (
        <div className="absolute inset-0 z-30 flex items-center justify-center p-6 bg-slate-950/55 backdrop-blur-xs">
          <div className="w-full max-w-lg glass-panel-elevated rounded-xl p-6 space-y-5">
            <div className="flex items-start gap-3">
              <div className="p-2.5 rounded-lg bg-amber-500/15 border border-amber-400/35 text-amber-300">
                <FileWarning className="w-6 h-6" />
              </div>
              <div>
                <div className="text-[10px] font-bold uppercase tracking-[0.2em] text-amber-400">
                  Map Assets Not Mounted
                </div>
                <h2 className="text-base font-bold text-slate-100 mt-0.5">
                  No External Universe Catalog Detected
                </h2>
                <p className="text-xs text-slate-400 mt-1 leading-relaxed">
                  ORB looked for{' '}
                  <code className="mono-telemetry text-sky-300">
                    {assetBaseUrl}/catalog.json
                  </code>{' '}
                  and received 404. Mount your locally generated{' '}
                  <code className="mono-telemetry text-slate-200">
                    map-assets/
                  </code>{' '}
                  volume to load real star systems and planet textures.
                </p>
              </div>
            </div>

            <div className="rounded-lg bg-slate-950/75 border border-slate-800 p-3.5 text-[11px] mono-telemetry text-slate-300 space-y-1">
              <div className="text-slate-400">Expected volume layout:</div>
              <div className="text-sky-300">{assetBaseUrl}/catalog.json</div>
              <div className="text-slate-400">
                {assetBaseUrl}/universe/&lt;systemId&gt;.json
              </div>
            </div>

            <div className="flex flex-wrap items-center justify-between gap-3">
              <span className="text-[11px] text-slate-400">
                Want to test the 3D engine &amp; fleet markers right now?
              </span>
              <button
                type="button"
                onClick={() => {
                  setSelection(null);
                  setUsingSynthetic(true);
                }}
                className="inline-flex items-center gap-2 rounded-lg bg-sky-500/20 hover:bg-sky-500/30 border border-sky-400/50 px-4 py-2 text-xs font-semibold text-sky-200 transition-colors cursor-pointer"
              >
                <Sparkles className="w-4 h-4" />
                Load Synthetic Demo System
              </button>
            </div>
          </div>
        </div>
      )}

      {/* System Load Error Banner */}
      {systemError && !showMissingCatalogOverlay && (
        <div className="absolute top-4 left-1/2 -translate-x-1/2 z-30 glass-panel-elevated border-red-500/50 rounded-lg px-4 py-2.5 flex items-center gap-3 text-xs text-red-200">
          <AlertTriangle className="w-4 h-4 text-red-400 shrink-0" />
          <span>{systemError}</span>
          <button
            type="button"
            onClick={() => setUsingSynthetic(true)}
            className="ml-2 px-2.5 py-1 rounded bg-sky-500/20 hover:bg-sky-500/30 border border-sky-400/40 text-sky-200 font-semibold cursor-pointer"
          >
            Load Synthetic Demo
          </button>
        </div>
      )}

      {/* Left Collapsible Tactical Sidebar */}
      <aside
        className={`absolute top-3 left-3 bottom-16 z-20 flex transition-all duration-200 ${
          sidebarOpen ? 'w-72' : 'w-10'
        }`}
      >
        {!sidebarOpen ? (
          <button
            type="button"
            onClick={() => setSidebarOpen(true)}
            title="Expand Starmap Controls"
            className="h-10 w-10 glass-panel rounded-lg flex items-center justify-center text-sky-300 hover:bg-sky-500/15 transition-colors cursor-pointer"
          >
            <ChevronRight className="w-4 h-4" />
          </button>
        ) : (
          <div className="w-full glass-panel rounded-xl flex flex-col overflow-hidden">
            {/* Sidebar Header */}
            <div className="flex items-center justify-between px-3 py-2.5 border-b border-sky-400/15">
              <div className="flex items-center gap-2 min-w-0">
                <Compass className="w-4 h-4 text-sky-400 shrink-0" />
                <span className="text-[11px] font-bold uppercase tracking-[0.16em] text-slate-200 truncate">
                  Starmap Nav
                </span>
              </div>
              <button
                type="button"
                onClick={() => setSidebarOpen(false)}
                title="Collapse Sidebar"
                className="p-1 rounded hover:bg-slate-800/80 text-slate-400 hover:text-slate-200 cursor-pointer"
              >
                <ChevronLeft className="w-4 h-4" />
              </button>
            </div>

            <div className="flex-1 overflow-y-auto p-3 space-y-4">
              {/* System Selector */}
              <section className="space-y-1.5">
                <div className="flex items-center justify-between text-[10px] font-bold uppercase tracking-wider text-slate-400">
                  <span className="inline-flex items-center gap-1">
                    <Globe className="w-3 h-3 text-sky-400" />
                    System
                  </span>
                  {usingSynthetic && (
                    <span className="px-1.5 py-0.5 rounded bg-amber-500/15 text-amber-300 border border-amber-500/30 text-[9px]">
                      DEMO
                    </span>
                  )}
                </div>

                {assetCatalog && assetCatalog.systems.length > 0 ? (
                  <select
                    value={usingSynthetic ? '__synthetic__' : activeSystemId}
                    onChange={(e) => {
                      setSelection(null);
                      if (e.target.value === '__synthetic__') {
                        setUsingSynthetic(true);
                      } else {
                        setUsingSynthetic(false);
                        setActiveSystemId(e.target.value);
                      }
                    }}
                    className="w-full rounded-lg bg-slate-950/80 border border-sky-400/25 px-2.5 py-1.5 text-xs text-slate-100 focus:outline-none focus:border-sky-400"
                  >
                    {assetCatalog.systems.map((sys) => (
                      <option key={sys.id} value={sys.id}>
                        {sys.name}
                      </option>
                    ))}
                    <option value="__synthetic__">
                      Helios Prime (Synthetic Demo)
                    </option>
                  </select>
                ) : (
                  <div className="flex items-center justify-between gap-2 rounded-lg bg-slate-950/70 border border-slate-800 px-2.5 py-1.5 text-xs">
                    <span className="text-slate-200 truncate">
                      {systemData?.name ?? 'No System Loaded'}
                    </span>
                    {!usingSynthetic && (
                      <button
                        type="button"
                        onClick={() => {
                  setSelection(null);
                  setUsingSynthetic(true);
                }}
                        className="text-[10px] text-sky-300 hover:text-sky-200 font-semibold shrink-0 cursor-pointer"
                      >
                        Load Demo
                      </button>
                    )}
                  </div>
                )}
              </section>

              {/* Layer Toggles */}
              <section className="space-y-1.5">
                <div className="flex items-center gap-1 text-[10px] font-bold uppercase tracking-wider text-slate-400">
                  <Layers className="w-3 h-3 text-sky-400" />
                  Layers
                </div>
                <div className="flex flex-wrap gap-1.5">
                  {LAYER_META.map(({ key, label }) => {
                    const active = layers[key];
                    return (
                      <button
                        key={key}
                        type="button"
                        onClick={() => toggleLayer(key)}
                        className={`px-2 py-1 rounded text-[11px] font-medium border transition-colors cursor-pointer ${
                          active
                            ? 'bg-sky-500/20 border-sky-400/50 text-sky-200'
                            : 'bg-slate-950/60 border-slate-800 text-slate-400 hover:text-slate-200'
                        }`}
                      >
                        {label}
                      </button>
                    );
                  })}
                </div>
              </section>

              {/* Locations Tree */}
              <section className="space-y-1.5">
                <div className="flex items-center justify-between text-[10px] font-bold uppercase tracking-wider text-slate-400">
                  <span className="inline-flex items-center gap-1">
                    <Orbit className="w-3 h-3 text-sky-400" />
                    Locations
                  </span>
                  <span className="text-[9px] text-slate-500 font-normal">
                    2× click to fly
                  </span>
                </div>

                {!systemData ? (
                  <div className="text-[11px] text-slate-500 italic py-1">
                    No celestial data loaded.
                  </div>
                ) : (
                  <div className="space-y-0.5 text-xs">
                    {locationTree.star && (
                      <button
                        type="button"
                        onClick={() =>
                          handleSelectBody(locationTree.star!.id, false)
                        }
                        onDoubleClick={() =>
                          handleSelectBody(locationTree.star!.id, true)
                        }
                        className={`w-full flex items-center gap-2 px-2 py-1 rounded text-left transition-colors cursor-pointer ${
                          effectiveSelection?.kind === 'body' &&
                          effectiveSelection.id === locationTree.star.id
                            ? 'bg-amber-500/20 text-amber-200 border border-amber-400/40'
                            : 'hover:bg-slate-800/60 text-amber-300'
                        }`}
                      >
                        <span className="w-2 h-2 rounded-full bg-amber-400 shrink-0" />
                        <span className="truncate font-medium">
                          {locationTree.star.name}
                        </span>
                        <span className="ml-auto text-[9px] uppercase text-slate-500">
                          Star
                        </span>
                      </button>
                    )}

                    {locationTree.topBodies.map((body) => {
                      const children =
                        locationTree.childrenByParent.get(body.id) ?? [];
                      const bodyPois =
                        locationTree.poisByParent.get(body.id) ?? [];
                      const isSel =
                        effectiveSelection?.kind === 'body' &&
                        effectiveSelection.id === body.id;

                      return (
                        <div key={body.id} className="space-y-0.5">
                          <button
                            type="button"
                            onClick={() => handleSelectBody(body.id, false)}
                            onDoubleClick={() => handleSelectBody(body.id, true)}
                            className={`w-full flex items-center gap-2 px-2 py-1 rounded text-left transition-colors cursor-pointer ${
                              isSel
                                ? 'bg-sky-500/20 text-sky-200 border border-sky-400/40'
                                : 'hover:bg-slate-800/60 text-slate-200'
                            }`}
                          >
                            <span
                              className="w-2 h-2 rounded-full shrink-0"
                              style={{ backgroundColor: body.color || '#38bdf8' }}
                            />
                            <span className="truncate">{body.name}</span>
                            <span className="ml-auto text-[9px] uppercase text-slate-500">
                              {body.kind === 'asteroidBelt' ? 'Belt' : body.kind}
                            </span>
                          </button>

                          {/* Child Moons */}
                          {children.map((moon) => {
                            const moonPois =
                              locationTree.poisByParent.get(moon.id) ?? [];
                            const isMoonSel =
                              effectiveSelection?.kind === 'body' &&
                              effectiveSelection.id === moon.id;
                            return (
                              <div key={moon.id} className="pl-4 space-y-0.5">
                                <button
                                  type="button"
                                  onClick={() =>
                                    handleSelectBody(moon.id, false)
                                  }
                                  onDoubleClick={() =>
                                    handleSelectBody(moon.id, true)
                                  }
                                  className={`w-full flex items-center gap-2 px-2 py-1 rounded text-left transition-colors cursor-pointer ${
                                    isMoonSel
                                      ? 'bg-sky-500/20 text-sky-200 border border-sky-400/40'
                                      : 'hover:bg-slate-800/60 text-slate-300'
                                  }`}
                                >
                                  <span
                                    className="w-1.5 h-1.5 rounded-full shrink-0"
                                    style={{
                                      backgroundColor: moon.color || '#94a3b8',
                                    }}
                                  />
                                  <span className="truncate">{moon.name}</span>
                                  <span className="ml-auto text-[9px] uppercase text-slate-500">
                                    Moon
                                  </span>
                                </button>

                                {moonPois.map((poi) => (
                                  <PoiTreeRow
                                    key={poi.id}
                                    poi={poi}
                                    selected={
                                      effectiveSelection?.kind === 'poi' &&
                                      effectiveSelection.id === poi.id
                                    }
                                    onFocus={() =>
                                      handleSelectPoi(poi.id, false)
                                    }
                                    onFlyTo={() =>
                                      handleSelectPoi(poi.id, true)
                                    }
                                    onOpenDetailed={() =>
                                      openPoiInDetailedView(poi.id)
                                    }
                                  />
                                ))}
                              </div>
                            );
                          })}

                          {/* Child POIs directly on planet */}
                          {bodyPois.map((poi) => (
                            <div key={poi.id} className="pl-4">
                              <PoiTreeRow
                                poi={poi}
                                selected={
                                  effectiveSelection?.kind === 'poi' &&
                                  effectiveSelection.id === poi.id
                                }
                                onFocus={() => handleSelectPoi(poi.id, false)}
                                onFlyTo={() => handleSelectPoi(poi.id, true)}
                                onOpenDetailed={() =>
                                  openPoiInDetailedView(poi.id)
                                }
                              />
                            </div>
                          ))}
                        </div>
                      );
                    })}

                    {/* Standalone / Deep-Space POIs */}
                    {locationTree.orphanPois.map((poi) => (
                      <PoiTreeRow
                        key={poi.id}
                        poi={poi}
                        selected={
                          effectiveSelection?.kind === 'poi' &&
                          effectiveSelection.id === poi.id
                        }
                        onFocus={() => handleSelectPoi(poi.id, false)}
                        onFlyTo={() => handleSelectPoi(poi.id, true)}
                        onOpenDetailed={() => openPoiInDetailedView(poi.id)}
                      />
                    ))}
                  </div>
                )}
              </section>

              {/* Compact Online Pilots List */}
              <section className="space-y-1.5">
                <div className="flex items-center justify-between text-[10px] font-bold uppercase tracking-wider text-slate-400">
                  <span className="inline-flex items-center gap-1">
                    <Users className="w-3 h-3 text-emerald-400" />
                    Online Pilots
                  </span>
                  <span className="mono-telemetry text-emerald-300">
                    {pilotList.length}
                  </span>
                </div>

                {pilotList.length === 0 ? (
                  <div className="text-[11px] text-slate-500 italic py-1">
                    No active pilot telemetry.
                  </div>
                ) : (
                  <div className="space-y-1">
                    {pilotList.map((pilot) => {
                      const isSel =
                        effectiveSelection?.kind === 'pilot' &&
                        effectiveSelection.id === pilot.pilotId;
                      const isFollowing = followingPilotId === pilot.pilotId;
                      const hasSos = sosCallsigns.has(
                        pilot.callsign.trim().toLowerCase(),
                      );
                      const cs = pilot.status?.crimeStat ?? 0;

                      return (
                        <div
                          key={pilot.pilotId}
                          className={`flex items-center gap-1.5 rounded-lg px-2 py-1.5 border transition-colors ${
                            isSel
                              ? 'bg-sky-500/15 border-sky-400/45'
                              : 'bg-slate-950/50 border-slate-800/80 hover:border-slate-700'
                          }`}
                        >
                          <button
                            type="button"
                            onClick={() =>
                              handleSelectPilot(pilot.pilotId, false)
                            }
                            onDoubleClick={() =>
                              handleSelectPilot(pilot.pilotId, true)
                            }
                            className="flex-1 min-w-0 text-left cursor-pointer"
                          >
                            <div className="flex items-center gap-1.5">
                              <span
                                className={`w-1.5 h-1.5 rounded-full shrink-0 ${
                                  hasSos || cs > 0
                                    ? 'bg-red-500'
                                    : 'bg-sky-400'
                                }`}
                              />
                              <span className="text-xs font-semibold text-slate-100 truncate">
                                {pilot.callsign}
                              </span>
                              {hasSos && (
                                <span className="px-1 rounded bg-red-500/25 text-red-300 text-[9px] font-bold">
                                  SOS
                                </span>
                              )}
                              {cs > 0 && (
                                <span className="px-1 rounded bg-red-500/20 text-red-300 text-[9px] font-bold mono-telemetry">
                                  CS{cs}
                                </span>
                              )}
                            </div>
                            <div className="text-[10px] text-slate-400 mono-telemetry truncate pl-3">
                              {pilot.status?.shipName || 'EVA'} ·{' '}
                              {Math.round(pilot.position?.speed ?? 0)} m/s
                            </div>
                          </button>

                          <button
                            type="button"
                            title={
                              isFollowing ? 'Stop Following' : 'Follow Pilot'
                            }
                            onClick={() =>
                              engineRef.current?.followPilot(
                                isFollowing ? null : pilot.pilotId,
                              )
                            }
                            className={`p-1 rounded border transition-colors cursor-pointer ${
                              isFollowing
                                ? 'bg-amber-500/25 border-amber-400/60 text-amber-300'
                                : 'bg-slate-900/70 border-slate-700/70 text-slate-400 hover:text-sky-300'
                            }`}
                          >
                            <Navigation className="w-3 h-3" />
                          </button>
                        </div>
                      );
                    })}
                  </div>
                )}
              </section>
            </div>
          </div>
        )}
      </aside>

      {/* Right Floating Selected Pilot / POI / Body Telemetry Card */}
      {(selectedPilot || selectedPoi || selectedBody) && (
        <div className="absolute top-3 right-3 z-20 w-76 glass-panel-elevated rounded-xl p-3.5 space-y-3">
          {selectedPilot && (
            <>
              <div className="flex items-start justify-between gap-2">
                <div className="min-w-0">
                  <div className="text-[10px] font-bold uppercase tracking-[0.16em] text-sky-400 flex items-center gap-1.5">
                    <Radio className="w-3 h-3" />
                    Selected Pilot
                  </div>
                  <h3 className="text-sm font-bold text-slate-100 truncate mt-0.5">
                    {selectedPilot.callsign}
                  </h3>
                  <div className="text-[11px] text-slate-400 truncate">
                    {selectedPilot.status?.shipName || 'On Foot / EVA'}
                    {selectedPilot.status?.shipClass
                      ? ` · ${selectedPilot.status.shipClass}`
                      : ''}
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => {
                    setSelection(null);
                    selectPilot(null);
                  }}
                  className="p-1 rounded hover:bg-slate-800 text-slate-400 hover:text-slate-200 cursor-pointer"
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              </div>

              {(sosCallsigns.has(selectedPilot.callsign.trim().toLowerCase()) ||
                (selectedPilot.status?.crimeStat ?? 0) > 0) && (
                <div className="flex items-center gap-2 rounded-lg bg-red-500/15 border border-red-500/40 px-2.5 py-1.5 text-[11px] text-red-200">
                  <ShieldAlert className="w-3.5 h-3.5 text-red-400 shrink-0" />
                  <span>
                    {sosCallsigns.has(selectedPilot.callsign.trim().toLowerCase())
                      ? 'ACTIVE SOS DISTRESS SIGNAL'
                      : `CrimeStat Level ${selectedPilot.status?.crimeStat}`}
                  </span>
                </div>
              )}

              <div className="grid grid-cols-2 gap-2 text-[11px] mono-telemetry">
                <div className="rounded bg-slate-950/70 border border-slate-800 p-2">
                  <div className="text-[9px] uppercase text-slate-500 font-sans">
                    Speed
                  </div>
                  <div className="text-sky-200 font-semibold">
                    {Math.round(selectedPilot.position?.speed ?? 0)} m/s
                  </div>
                </div>
                <div className="rounded bg-slate-950/70 border border-slate-800 p-2">
                  <div className="text-[9px] uppercase text-slate-500 font-sans">
                    Altitude
                  </div>
                  <div className="text-sky-200 font-semibold">
                    {formatDistanceMeters(selectedPilot.position?.altitude ?? 0)}
                  </div>
                </div>
                <div className="rounded bg-slate-950/70 border border-slate-800 p-2">
                  <div className="text-[9px] uppercase text-slate-500 font-sans">
                    Hull / Shield
                  </div>
                  <div className="text-emerald-300 font-semibold">
                    {selectedPilot.status?.shipHealth
                      ? `${Math.round(selectedPilot.status.shipHealth.hull)}% / ${Math.round(selectedPilot.status.shipHealth.shieldLevel)}%`
                      : '—'}
                  </div>
                </div>
                <div className="rounded bg-slate-950/70 border border-slate-800 p-2">
                  <div className="text-[9px] uppercase text-slate-500 font-sans">
                    Ref Frame
                  </div>
                  <div className="text-slate-200 truncate">
                    {selectedPilot.position?.referenceFrame || 'System'}
                  </div>
                </div>
              </div>

              <div className="flex items-center gap-2 pt-0.5">
                <button
                  type="button"
                  onClick={() =>
                    engineRef.current?.followPilot(
                      followingPilotId === selectedPilot.pilotId
                        ? null
                        : selectedPilot.pilotId,
                    )
                  }
                  className={`flex-1 inline-flex items-center justify-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-semibold border transition-colors cursor-pointer ${
                    followingPilotId === selectedPilot.pilotId
                      ? 'bg-amber-500/25 border-amber-400/60 text-amber-200'
                      : 'bg-sky-500/20 hover:bg-sky-500/30 border-sky-400/45 text-sky-200'
                  }`}
                >
                  <Navigation className="w-3.5 h-3.5" />
                  {followingPilotId === selectedPilot.pilotId
                    ? 'Following'
                    : 'Follow Pilot'}
                </button>

                {defaultDetailedPoiId && (
                  <button
                    type="button"
                    onClick={() => openPoiInDetailedView(defaultDetailedPoiId)}
                    className="inline-flex items-center justify-center gap-1.5 rounded-lg bg-slate-900/80 hover:bg-slate-800 border border-slate-700 px-2.5 py-1.5 text-xs font-medium text-slate-200 transition-colors cursor-pointer"
                    title="Open Detailed 3D View"
                  >
                    <Box className="w-3.5 h-3.5 text-sky-400" />
                    Detailed
                  </button>
                )}
              </div>
            </>
          )}

          {selectedPoi && (
            <>
              <div className="flex items-start justify-between gap-2">
                <div className="min-w-0">
                  <div className="text-[10px] font-bold uppercase tracking-[0.16em] text-emerald-400 flex items-center gap-1.5">
                    <MapPin className="w-3 h-3" />
                    Point of Interest
                  </div>
                  <h3 className="text-sm font-bold text-slate-100 truncate mt-0.5">
                    {selectedPoi.name}
                  </h3>
                  <div className="text-[11px] text-slate-400 uppercase tracking-wider">
                    {selectedPoi.category}
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => setSelection(null)}
                  className="p-1 rounded hover:bg-slate-800 text-slate-400 hover:text-slate-200 cursor-pointer"
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              </div>

              <div className="rounded bg-slate-950/70 border border-slate-800 p-2 text-[11px] mono-telemetry text-slate-300 space-y-0.5">
                <div>X: {formatCoordKm(selectedPoi.position.x)}</div>
                <div>Y: {formatCoordKm(selectedPoi.position.y)}</div>
                <div>Z: {formatCoordKm(selectedPoi.position.z)}</div>
              </div>

              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => engineRef.current?.flyToPoi(selectedPoi.id)}
                  className="inline-flex items-center justify-center gap-1.5 rounded-lg bg-slate-900/80 hover:bg-slate-800 border border-slate-700 px-3 py-1.5 text-xs font-medium text-slate-200 transition-colors cursor-pointer"
                >
                  <Crosshair className="w-3.5 h-3.5 text-sky-400" />
                  Fly To
                </button>
                <button
                  type="button"
                  onClick={() => openPoiInDetailedView(selectedPoi.id)}
                  className="flex-1 inline-flex items-center justify-center gap-1.5 rounded-lg bg-sky-500/20 hover:bg-sky-500/30 border border-sky-400/45 px-3 py-1.5 text-xs font-semibold text-sky-200 transition-colors cursor-pointer"
                >
                  <Box className="w-3.5 h-3.5" />
                  Open in Detailed View
                </button>
              </div>
            </>
          )}

          {selectedBody && (
            <>
              <div className="flex items-start justify-between gap-2">
                <div className="min-w-0">
                  <div className="text-[10px] font-bold uppercase tracking-[0.16em] text-sky-400 flex items-center gap-1.5">
                    <Globe className="w-3 h-3" />
                    Celestial Body
                  </div>
                  <h3 className="text-sm font-bold text-slate-100 truncate mt-0.5">
                    {selectedBody.name}
                  </h3>
                  <div className="text-[11px] text-slate-400 uppercase tracking-wider">
                    {selectedBody.kind}
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => setSelection(null)}
                  className="p-1 rounded hover:bg-slate-800 text-slate-400 hover:text-slate-200 cursor-pointer"
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              </div>

              <div className="grid grid-cols-2 gap-2 text-[11px] mono-telemetry">
                <div className="rounded bg-slate-950/70 border border-slate-800 p-2">
                  <div className="text-[9px] uppercase text-slate-500 font-sans">
                    Radius
                  </div>
                  <div className="text-sky-200 font-semibold">
                    {formatDistanceMeters(selectedBody.radiusMeters)}
                  </div>
                </div>
                <div className="rounded bg-slate-950/70 border border-slate-800 p-2">
                  <div className="text-[9px] uppercase text-slate-500 font-sans">
                    Orbit
                  </div>
                  <div className="text-sky-200 font-semibold">
                    {selectedBody.orbitRadiusMeters
                      ? formatDistanceMeters(selectedBody.orbitRadiusMeters)
                      : 'Origin'}
                  </div>
                </div>
              </div>

              <button
                type="button"
                onClick={() => engineRef.current?.flyToBody(selectedBody.id)}
                className="w-full inline-flex items-center justify-center gap-1.5 rounded-lg bg-sky-500/20 hover:bg-sky-500/30 border border-sky-400/45 px-3 py-1.5 text-xs font-semibold text-sky-200 transition-colors cursor-pointer"
              >
                <Crosshair className="w-3.5 h-3.5" />
                Fly To {selectedBody.name}
              </button>
            </>
          )}
        </div>
      )}

      {/* Bottom Camera & Graphics Control Bar */}
      <footer className="absolute bottom-3 left-3 right-3 z-20 flex flex-wrap items-center justify-between gap-2 pointer-events-none">
        {/* Hotkey Camera Buttons */}
        <div className="pointer-events-auto glass-panel rounded-lg px-2 py-1.5 flex items-center gap-1.5">
          <button
            type="button"
            onClick={() => engineRef.current?.focusOverview()}
            className="inline-flex items-center gap-1.5 px-2 py-1 rounded hover:bg-sky-500/15 text-[11px] text-slate-200 transition-colors cursor-pointer"
          >
            <kbd className="px-1 py-0.5 rounded bg-slate-900 border border-slate-700 text-[10px] mono-telemetry text-sky-300">
              1
            </kbd>
            System
          </button>
          <button
            type="button"
            onClick={() => engineRef.current?.focusSelection()}
            className="inline-flex items-center gap-1.5 px-2 py-1 rounded hover:bg-sky-500/15 text-[11px] text-slate-200 transition-colors cursor-pointer"
          >
            <kbd className="px-1 py-0.5 rounded bg-slate-900 border border-slate-700 text-[10px] mono-telemetry text-sky-300">
              3
            </kbd>
            Selection
          </button>
          <button
            type="button"
            onClick={() => engineRef.current?.focusPrevious()}
            className="inline-flex items-center gap-1.5 px-2 py-1 rounded hover:bg-sky-500/15 text-[11px] text-slate-200 transition-colors cursor-pointer"
          >
            <kbd className="px-1 py-0.5 rounded bg-slate-900 border border-slate-700 text-[10px] mono-telemetry text-sky-300">
              4
            </kbd>
            <Undo2 className="w-3 h-3 text-slate-400" />
            Back
          </button>
          <button
            type="button"
            onClick={() => engineRef.current?.resetCamera()}
            className="inline-flex items-center gap-1.5 px-2 py-1 rounded hover:bg-sky-500/15 text-[11px] text-slate-200 transition-colors cursor-pointer"
          >
            <kbd className="px-1 py-0.5 rounded bg-slate-900 border border-slate-700 text-[10px] mono-telemetry text-sky-300">
              5
            </kbd>
            <RotateCcw className="w-3 h-3 text-slate-400" />
            Reset
          </button>
        </div>

        {/* Graphics Mode Switcher */}
        <div className="pointer-events-auto glass-panel rounded-lg p-1 flex items-center gap-1">
          {GRAPHICS_MODES.map((m) => {
            const active = graphicsMode === m.id;
            return (
              <button
                key={m.id}
                type="button"
                onClick={() => setGraphicsMode(m.id)}
                className={`px-2.5 py-1 rounded text-[11px] font-semibold transition-colors cursor-pointer ${
                  active
                    ? 'bg-sky-500/25 text-sky-200 border border-sky-400/50'
                    : 'text-slate-400 hover:text-slate-200 border border-transparent'
                }`}
              >
                {m.label}
              </button>
            );
          })}
        </div>

        {/* Live FPS & Camera Target Readout */}
        <div className="pointer-events-auto glass-panel rounded-lg px-3 py-1.5 flex items-center gap-3 text-[11px] mono-telemetry">
          <div className="flex items-center gap-1.5 text-slate-300">
            <span className="text-slate-500 uppercase text-[10px] font-sans">
              Target
            </span>
            <span className="text-sky-200 max-w-40 truncate">
              {hudStats.targetLabel}
            </span>
          </div>
          <span className="text-slate-700">|</span>
          <div className="text-slate-300">
            {formatDistanceMeters(hudStats.cameraDistanceMeters)}
          </div>
          <span className="text-slate-700">|</span>
          <div
            className={
              hudStats.fps >= 45
                ? 'text-emerald-400'
                : hudStats.fps >= 25
                  ? 'text-amber-400'
                  : 'text-red-400'
            }
          >
            {hudStats.fps} FPS
          </div>
        </div>
      </footer>
    </main>
  );
}

interface PoiTreeRowProps {
  poi: PoiSummaryData;
  selected: boolean;
  onFocus: () => void;
  onFlyTo: () => void;
  onOpenDetailed: () => void;
}

function PoiTreeRow({
  poi,
  selected,
  onFocus,
  onFlyTo,
  onOpenDetailed,
}: PoiTreeRowProps) {
  return (
    <div
      className={`group flex items-center gap-1 rounded px-1.5 py-1 transition-colors ${
        selected
          ? 'bg-emerald-500/20 border border-emerald-400/40 text-emerald-200'
          : 'hover:bg-slate-800/60 text-slate-300'
      }`}
    >
      <button
        type="button"
        onClick={onFocus}
        onDoubleClick={onFlyTo}
        className="flex-1 min-w-0 flex items-center gap-1.5 text-left cursor-pointer"
      >
        <MapPin className="w-3 h-3 text-emerald-400 shrink-0" />
        <span className="truncate text-[11px]">{poi.name}</span>
      </button>
      <button
        type="button"
        onClick={onOpenDetailed}
        title="Open in Detailed View"
        className="opacity-75 group-hover:opacity-100 p-1 rounded hover:bg-sky-500/25 text-sky-300 transition-opacity cursor-pointer"
      >
        <Box className="w-3 h-3" />
      </button>
    </div>
  );
}

export default SimpleView;
