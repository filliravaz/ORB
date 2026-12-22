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
  Undo2,
  Users,
  X,
} from 'lucide-react';
import type { ProjectedLabel } from '../../map/simple/FleetStarmapLayer';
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
  { key: 'surfacePois', label: 'Outposts' },
  { key: 'labels', label: 'Labels' },
  { key: 'trails', label: 'Trails' },
  { key: 'zones', label: 'Zones' },
];

const GRAPHICS_MODES: Array<{ id: GraphicsMode; label: string }> = [
  { id: 'holo', label: 'Holo' },
  { id: 'low-res', label: 'Low-Res' },
  { id: 'standard', label: 'Standard' },
];

interface LabelPoolEntry {
  el: HTMLDivElement;
  titleRow: HTMLDivElement;
  badgeEl: HTMLSpanElement;
  titleText: Text;
  subRow: HTMLDivElement;
  lastKey: string;
}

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
  const labelPoolRef = useRef<LabelPoolEntry[]>([]);
  const engineRef = useRef<StarmapEngine | null>(null);

  const [sidebarOpen, setSidebarOpen] = useState(() =>
    typeof window === 'undefined'
      ? true
      : window.matchMedia('(min-width: 1024px)').matches,
  );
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
    surfacePois: true,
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
        'px-2 py-0.5 rounded-md bg-[#0e1015]/88 backdrop-blur-xs border border-white/[0.12] whitespace-nowrap leading-tight shadow-md';

      const titleRow = document.createElement('div');
      titleRow.style.fontSize = '10px';
      titleRow.style.fontWeight = '600';
      titleRow.style.letterSpacing = '0.02em';

      const badgeEl = document.createElement('span');
      badgeEl.style.color = '#ef4444';
      badgeEl.style.fontWeight = '700';
      badgeEl.style.marginRight = '4px';
      badgeEl.style.display = 'none';

      const titleText = document.createTextNode('');
      titleRow.appendChild(badgeEl);
      titleRow.appendChild(titleText);
      el.appendChild(titleRow);

      const subRow = document.createElement('div');
      subRow.style.fontSize = '10px';
      subRow.style.color = '#94a3b8';
      subRow.style.fontFamily = 'ui-monospace, monospace';
      subRow.style.display = 'none';
      el.appendChild(subRow);

      container.appendChild(el);
      pool.push({ el, titleRow, badgeEl, titleText, subRow, lastKey: '' });
    }

    for (let i = 0; i < pool.length; i++) {
      const entry = pool[i];
      if (i >= labels.length) {
        if (entry.el.style.display !== 'none') {
          entry.el.style.display = 'none';
        }
        continue;
      }

      const item = labels[i];
      if (entry.el.style.display !== 'block') {
        entry.el.style.display = 'block';
      }
      entry.el.style.transform = `translate3d(${Math.round(item.x + 10)}px, ${Math.round(item.y - 12)}px, 0)`;

      const badgeText = item.hasSos
        ? 'SOS'
        : item.crimeStat && item.crimeStat > 0
          ? `CS${item.crimeStat}`
          : '';
      const sublabel = item.sublabel ?? '';
      const key = `${item.id}|${item.kind}|${item.label}|${sublabel}|${item.color}|${item.selected ? 1 : 0}|${badgeText}`;
      if (entry.lastKey !== key) {
        entry.lastKey = key;
        entry.el.style.borderColor = item.selected
          ? 'rgba(245, 158, 11, 0.85)'
          : item.hasSos
            ? 'rgba(239, 68, 68, 0.85)'
            : item.kind === 'pilot'
              ? 'rgba(56, 189, 248, 0.55)'
              : 'rgba(100, 116, 139, 0.4)';
        entry.titleRow.style.color = item.color;
        if (badgeText) {
          entry.badgeEl.style.display = '';
          entry.badgeEl.textContent = badgeText;
        } else {
          entry.badgeEl.style.display = 'none';
        }
        entry.titleText.data = item.label;
        if (sublabel) {
          entry.subRow.style.display = 'block';
          entry.subRow.textContent = sublabel;
        } else {
          entry.subRow.style.display = 'none';
        }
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

  useEffect(() => {
    engineRef.current?.setCatalogPois(assetCatalog?.pois);
  }, [assetCatalog]);

  // Load universe system JSON when assetCatalog is mounted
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
          error:
            err instanceof Error
              ? err.message
              : 'Failed to load system manifest',
        });
      });

    return () => {
      controller.abort();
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
    <main className="relative flex-1 overflow-hidden bg-[var(--orb-bg)] select-none">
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
          <div className="hud-panel rounded-xl px-5 py-3.5 flex items-center gap-3 text-[#f1f5f9]">
            <Loader2 className="w-4 h-4 animate-spin text-[#94a3b8]" />
            <span className="text-xs mono-telemetry text-[#94a3b8]">
              Loading starmap telemetry…
            </span>
          </div>
        </div>
      )}

      {/* Missing Map-Assets Overlay with Synthetic Demo Option */}
      {showMissingCatalogOverlay && (
        <div className="absolute inset-0 z-30 flex items-center justify-center p-6 bg-[#0c0d10]/70 backdrop-blur-xs">
          <div className="w-full max-w-lg hud-panel rounded-xl p-6 space-y-5">
            <div className="flex items-start gap-3">
              <div className="p-2.5 rounded-lg bg-amber-500/10 border border-amber-500/25 text-amber-400">
                <FileWarning className="w-5 h-5" />
              </div>
              <div>
                <div className="text-[11px] font-medium text-amber-400">
                  Map assets not mounted
                </div>
                <h2 className="text-base font-semibold text-[#f1f5f9] mt-0.5">
                  No external universe catalog detected
                </h2>
                <p className="text-xs text-[#94a3b8] mt-1 leading-relaxed">
                  ORB looked for{' '}
                  <code className="mono-telemetry text-[#f1f5f9]">
                    {assetBaseUrl}/catalog.json
                  </code>{' '}
                  and received 404. Mount your locally generated{' '}
                  <code className="mono-telemetry text-[#f1f5f9]">
                    map-assets/
                  </code>{' '}
                  volume to load real star systems and planet textures.
                </p>
              </div>
            </div>

            <div className="rounded-lg bg-[#0e1015] border border-white/[0.08] p-3.5 text-[11px] mono-telemetry text-[#94a3b8] space-y-1">
              <div className="text-[#64748b]">Expected volume layout:</div>
              <div className="text-[#f1f5f9]">{assetBaseUrl}/catalog.json</div>
              <div className="text-[#64748b]">
                {assetBaseUrl}/universe/&lt;systemId&gt;.json
              </div>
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
                className="inline-flex items-center gap-2 rounded-lg bg-[#171a22] hover:bg-white/[0.10] border border-white/[0.16] px-4 py-2 text-xs font-medium text-[#f1f5f9] transition-colors cursor-pointer"
              >
                <Orbit className="w-4 h-4 text-[#94a3b8]" />
                Load synthetic demo system
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Work In Progress Badge */}
      <div className="pointer-events-none absolute top-3 left-1/2 -translate-x-1/2 z-20">
        <div className="inline-flex items-center gap-2 rounded-lg bg-amber-500/25 backdrop-blur-md border border-amber-400/70 px-4 py-1.5 text-xs font-semibold tracking-wide uppercase text-amber-100 shadow-[0_6px_20px_rgba(245,158,11,0.25)]">
          <AlertTriangle className="w-4 h-4 text-amber-300 shrink-0" strokeWidth={2} />
          <span>Work In Progress</span>
        </div>
      </div>

      {/* System Load Error Banner */}
      {systemError && !showMissingCatalogOverlay && (
        <div className="absolute top-4 left-1/2 -translate-x-1/2 z-30 hud-panel border-red-500/35 rounded-lg px-4 py-2.5 flex items-center gap-3 text-xs text-red-200">
          <AlertTriangle className="w-4 h-4 text-red-400 shrink-0" />
          <span>{systemError}</span>
          <button
            type="button"
            onClick={() => setUsingSynthetic(true)}
            className="ml-2 px-2.5 py-1 rounded bg-[#171a22] hover:bg-white/[0.10] border border-white/[0.16] text-[#f1f5f9] font-medium cursor-pointer"
          >
            Load synthetic demo
          </button>
        </div>
      )}

      {/* Left Collapsible Tactical Sidebar */}
      <aside
        className={`absolute top-3 left-3 bottom-16 z-20 flex transition-colors duration-200 ${
          sidebarOpen ? 'w-72' : 'w-10'
        }`}
      >
        {!sidebarOpen ? (
          <button
            type="button"
            onClick={() => setSidebarOpen(true)}
            title="Expand Starmap Controls"
            className="h-10 w-10 hud-panel rounded-lg flex items-center justify-center text-[#94a3b8] hover:bg-[#171a22] hover:text-[#f1f5f9] transition-colors cursor-pointer"
          >
            <ChevronRight className="w-4 h-4" />
          </button>
        ) : (
          <div className="w-full hud-panel rounded-xl flex flex-col overflow-hidden">
            {/* Sidebar Header */}
            <div className="flex items-center justify-between px-3 py-2.5 border-b border-white/[0.08]">
              <div className="flex items-center gap-2 min-w-0">
                <Compass className="w-4 h-4 text-[#94a3b8] shrink-0" />
                <span className="text-xs font-medium text-[#f1f5f9] truncate">
                  Starmap nav
                </span>
              </div>
              <button
                type="button"
                onClick={() => setSidebarOpen(false)}
                title="Collapse Sidebar"
                className="p-1 rounded hover:bg-[#171a22] text-[#64748b] hover:text-[#f1f5f9] cursor-pointer"
              >
                <ChevronLeft className="w-4 h-4" />
              </button>
            </div>

            <div className="flex-1 overflow-y-auto p-3 space-y-4">
              {/* System Selector */}
              <section className="space-y-1.5">
                <div className="flex items-center justify-between text-[11px] font-medium text-[#64748b]">
                  <span className="inline-flex items-center gap-1.5">
                    <Globe className="w-3 h-3 text-[#64748b]" />
                    System
                  </span>
                  {usingSynthetic && (
                    <span className="px-1.5 py-0.5 rounded bg-amber-500/10 text-amber-400 border border-amber-500/25 text-[11px]">
                      Demo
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
                    className="w-full rounded-lg bg-[#0e1015] border border-white/[0.16] px-2.5 py-1.5 text-xs text-[#f1f5f9] focus:border-white/30"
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
                  <div className="flex items-center justify-between gap-2 rounded-lg bg-[#0e1015] border border-white/[0.08] px-2.5 py-1.5 text-xs">
                    <span className="text-[#f1f5f9] truncate">
                      {systemData?.name ?? 'No System Loaded'}
                    </span>
                    {!usingSynthetic && (
                      <button
                        type="button"
                        onClick={() => {
                  setSelection(null);
                  setUsingSynthetic(true);
                }}
                        className="text-[11px] text-[#f1f5f9] hover:text-white font-medium shrink-0 cursor-pointer"
                      >
                        Load demo
                      </button>
                    )}
                  </div>
                )}
              </section>

              {/* Layer Toggles */}
              <section className="space-y-1.5">
                <div className="flex items-center gap-1.5 text-[11px] font-medium text-[#64748b]">
                  <Layers className="w-3 h-3 text-[#64748b]" />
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
                            ? 'bg-[#171a22] border-white/[0.16] text-[#f1f5f9]'
                            : 'bg-[#0e1015] border-white/[0.08] text-[#64748b] hover:text-[#f1f5f9]'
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
                <div className="flex items-center justify-between text-[11px] font-medium text-[#64748b]">
                  <span className="inline-flex items-center gap-1.5">
                    <Orbit className="w-3 h-3 text-[#64748b]" />
                    Locations
                  </span>
                  <span className="text-[11px] text-[#64748b] font-normal">
                    2× click to fly
                  </span>
                </div>

                {!systemData ? (
                  <div className="text-[11px] text-[#64748b] italic py-1">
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
                        className={`w-full flex items-center gap-2 px-2 py-1 rounded text-left transition-colors cursor-pointer border ${
                          effectiveSelection?.kind === 'body' &&
                          effectiveSelection.id === locationTree.star.id
                            ? 'bg-[#171a22] text-[#f1f5f9] border-white/[0.16]'
                            : 'border-transparent hover:bg-white/[0.05] text-[#f1f5f9]'
                        }`}
                      >
                        <span className="w-2 h-2 rounded-full bg-amber-400 shrink-0" />
                        <span className="truncate font-medium">
                          {locationTree.star.name}
                        </span>
                        <span className="ml-auto text-[11px] text-[#64748b]">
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
                            className={`w-full flex items-center gap-2 px-2 py-1 rounded text-left transition-colors cursor-pointer border ${
                              isSel
                                ? 'bg-[#171a22] text-[#f1f5f9] border-white/[0.16]'
                                : 'border-transparent hover:bg-white/[0.05] text-[#f1f5f9]'
                            }`}
                          >
                            <span
                              className="w-2 h-2 rounded-full shrink-0"
                              style={{ backgroundColor: body.color || '#38bdf8' }}
                            />
                            <span className="truncate">{body.name}</span>
                            <span className="ml-auto text-[11px] text-[#64748b]">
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
                                  className={`w-full flex items-center gap-2 px-2 py-1 rounded text-left transition-colors cursor-pointer border ${
                                    isMoonSel
                                      ? 'bg-[#171a22] text-[#f1f5f9] border-white/[0.16]'
                                      : 'border-transparent hover:bg-white/[0.05] text-[#94a3b8] hover:text-[#f1f5f9]'
                                  }`}
                                >
                                  <span
                                    className="w-1.5 h-1.5 rounded-full shrink-0"
                                    style={{
                                      backgroundColor: moon.color || '#94a3b8',
                                    }}
                                  />
                                  <span className="truncate">{moon.name}</span>
                                  <span className="ml-auto text-[11px] text-[#64748b]">
                                    Moon
                                  </span>
                                </button>

                                {moonPois.map((poi) => (
                                  <PoiTreeRow
                                    key={poi.id}
                                    poi={poi}
                                    hasDetailedModel={Boolean(
                                      matchCatalogPoi(poi, assetCatalog?.pois),
                                    )}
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
                                hasDetailedModel={Boolean(
                                  matchCatalogPoi(poi, assetCatalog?.pois),
                                )}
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
                        hasDetailedModel={Boolean(
                          matchCatalogPoi(poi, assetCatalog?.pois),
                        )}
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
                <div className="flex items-center justify-between text-[11px] font-medium text-[#64748b]">
                  <span className="inline-flex items-center gap-1.5">
                    <Users className="w-3 h-3 text-[#64748b]" />
                    Online pilots
                  </span>
                  <span className="mono-telemetry text-[#94a3b8]">
                    {pilotList.length}
                  </span>
                </div>

                {pilotList.length === 0 ? (
                  <div className="text-[11px] text-[#64748b] italic py-1">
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
                              ? 'bg-[#171a22] border-white/[0.16]'
                              : 'bg-[#0e1015] border-white/[0.08] hover:border-white/[0.16]'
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
                              <span className="text-xs font-medium text-[#f1f5f9] truncate">
                                {pilot.callsign}
                              </span>
                              {hasSos && (
                                <span className="px-1 rounded bg-red-500/20 text-red-300 text-[11px] font-medium">
                                  SOS
                                </span>
                              )}
                              {cs > 0 && (
                                <span className="px-1 rounded bg-red-500/15 text-red-300 text-[11px] font-medium mono-telemetry">
                                  CS{cs}
                                </span>
                              )}
                            </div>
                            <div className="text-[11px] text-[#64748b] mono-telemetry truncate pl-3">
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
                                ? 'bg-amber-500/20 border-amber-400/40 text-amber-200'
                                : 'bg-[#12141a] border-white/[0.08] text-[#64748b] hover:text-[#f1f5f9]'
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
        <div className="absolute top-3 right-3 z-20 w-76 hud-panel rounded-xl p-3.5 space-y-3">
          {selectedPilot && (
            <>
              <div className="flex items-start justify-between gap-2">
                <div className="min-w-0">
                  <div className="text-[11px] font-medium text-[#94a3b8] flex items-center gap-1.5">
                    <Radio className="w-3 h-3 text-[#64748b]" />
                    Selected pilot
                  </div>
                  <h3 className="text-sm font-semibold text-[#f1f5f9] truncate mt-0.5">
                    {selectedPilot.callsign}
                  </h3>
                  <div className="text-[11px] text-[#64748b] truncate">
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
                  className="p-1 rounded hover:bg-[#171a22] text-[#64748b] hover:text-[#f1f5f9] cursor-pointer"
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              </div>

              {(sosCallsigns.has(selectedPilot.callsign.trim().toLowerCase()) ||
                (selectedPilot.status?.crimeStat ?? 0) > 0) && (
                <div className="flex items-center gap-2 rounded-lg bg-red-500/15 border border-red-500/35 px-2.5 py-1.5 text-[11px] text-red-200">
                  <ShieldAlert className="w-3.5 h-3.5 text-red-400 shrink-0" />
                  <span>
                    {sosCallsigns.has(selectedPilot.callsign.trim().toLowerCase())
                      ? 'Active SOS distress signal'
                      : `CrimeStat level ${selectedPilot.status?.crimeStat}`}
                  </span>
                </div>
              )}

              <div className="grid grid-cols-2 gap-2 text-[11px] mono-telemetry">
                <div className="rounded bg-[#0e1015] border border-white/[0.08] p-2">
                  <div className="text-[11px] text-[#64748b] font-sans">
                    Speed
                  </div>
                  <div className="text-[#f1f5f9] font-medium">
                    {Math.round(selectedPilot.position?.speed ?? 0)} m/s
                  </div>
                </div>
                <div className="rounded bg-[#0e1015] border border-white/[0.08] p-2">
                  <div className="text-[11px] text-[#64748b] font-sans">
                    Altitude
                  </div>
                  <div className="text-[#f1f5f9] font-medium">
                    {formatDistanceMeters(selectedPilot.position?.altitude ?? 0)}
                  </div>
                </div>
                <div className="rounded bg-[#0e1015] border border-white/[0.08] p-2">
                  <div className="text-[11px] text-[#64748b] font-sans">
                    Hull / shield
                  </div>
                  <div className="text-[#f1f5f9] font-medium">
                    {selectedPilot.status?.shipHealth
                      ? `${Math.round(selectedPilot.status.shipHealth.hull)}% / ${Math.round(selectedPilot.status.shipHealth.shieldLevel)}%`
                      : '—'}
                  </div>
                </div>
                <div className="rounded bg-[#0e1015] border border-white/[0.08] p-2">
                  <div className="text-[11px] text-[#64748b] font-sans">
                    Ref frame
                  </div>
                  <div className="text-[#f1f5f9] truncate">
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
                  className={`flex-1 inline-flex items-center justify-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-medium border transition-colors cursor-pointer ${
                    followingPilotId === selectedPilot.pilotId
                      ? 'bg-amber-500/20 border-amber-400/40 text-amber-200'
                      : 'bg-[#171a22] hover:bg-white/[0.10] border-white/[0.16] text-[#f1f5f9]'
                  }`}
                >
                  <Navigation className="w-3.5 h-3.5" />
                  {followingPilotId === selectedPilot.pilotId
                    ? 'Following'
                    : 'Follow pilot'}
                </button>

                {defaultDetailedPoiId && (
                  <button
                    type="button"
                    onClick={() => openPoiInDetailedView(defaultDetailedPoiId)}
                    className="inline-flex items-center justify-center gap-1.5 rounded-lg bg-[#12141a] hover:bg-[#171a22] border border-white/[0.08] px-2.5 py-1.5 text-xs font-medium text-[#94a3b8] hover:text-[#f1f5f9] transition-colors cursor-pointer"
                    title="Open Detailed 3D View"
                  >
                    <Box className="w-3.5 h-3.5 text-[#64748b]" />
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
                  <div className="text-[11px] font-medium text-[#94a3b8] flex items-center gap-1.5">
                    <MapPin className="w-3 h-3 text-[#64748b]" />
                    Point of interest
                  </div>
                  <h3 className="text-sm font-semibold text-[#f1f5f9] truncate mt-0.5">
                    {selectedPoi.name}
                  </h3>
                  <div className="text-[11px] text-[#64748b] flex items-center gap-1.5">
                    <span>{selectedPoi.category}</span>
                    {matchCatalogPoi(selectedPoi, assetCatalog?.pois) && (
                      <span className="px-1 py-0.5 rounded bg-[#171a22] border border-white/[0.16] text-[#94a3b8] text-[11px] font-medium">
                        3D
                      </span>
                    )}
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => setSelection(null)}
                  className="p-1 rounded hover:bg-[#171a22] text-[#64748b] hover:text-[#f1f5f9] cursor-pointer"
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              </div>

              <div className="rounded bg-[#0e1015] border border-white/[0.08] p-2 text-[11px] mono-telemetry text-[#94a3b8] space-y-0.5">
                <div>X: {formatCoordKm(selectedPoi.position.x)}</div>
                <div>Y: {formatCoordKm(selectedPoi.position.y)}</div>
                <div>Z: {formatCoordKm(selectedPoi.position.z)}</div>
              </div>

              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => engineRef.current?.flyToPoi(selectedPoi.id)}
                  className="inline-flex items-center justify-center gap-1.5 rounded-lg bg-[#12141a] hover:bg-[#171a22] border border-white/[0.08] px-3 py-1.5 text-xs font-medium text-[#94a3b8] hover:text-[#f1f5f9] transition-colors cursor-pointer"
                >
                  <Crosshair className="w-3.5 h-3.5 text-[#64748b]" />
                  Fly to
                </button>
                <button
                  type="button"
                  onClick={() => openPoiInDetailedView(selectedPoi.id)}
                  className="flex-1 inline-flex items-center justify-center gap-1.5 rounded-lg bg-[#171a22] hover:bg-white/[0.10] border border-white/[0.16] px-3 py-1.5 text-xs font-medium text-[#f1f5f9] transition-colors cursor-pointer"
                >
                  <Box className="w-3.5 h-3.5 text-[#94a3b8]" />
                  Open in detailed view
                </button>
              </div>
            </>
          )}

          {selectedBody && (
            <>
              <div className="flex items-start justify-between gap-2">
                <div className="min-w-0">
                  <div className="text-[11px] font-medium text-[#94a3b8] flex items-center gap-1.5">
                    <Globe className="w-3 h-3 text-[#64748b]" />
                    Celestial body
                  </div>
                  <h3 className="text-sm font-semibold text-[#f1f5f9] truncate mt-0.5">
                    {selectedBody.name}
                  </h3>
                  <div className="text-[11px] text-[#64748b]">
                    {selectedBody.kind}
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => setSelection(null)}
                  className="p-1 rounded hover:bg-[#171a22] text-[#64748b] hover:text-[#f1f5f9] cursor-pointer"
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              </div>

              <div className="grid grid-cols-2 gap-2 text-[11px] mono-telemetry">
                <div className="rounded bg-[#0e1015] border border-white/[0.08] p-2">
                  <div className="text-[11px] text-[#64748b] font-sans">
                    Radius
                  </div>
                  <div className="text-[#f1f5f9] font-medium">
                    {formatDistanceMeters(selectedBody.radiusMeters)}
                  </div>
                </div>
                <div className="rounded bg-[#0e1015] border border-white/[0.08] p-2">
                  <div className="text-[11px] text-[#64748b] font-sans">
                    Orbit
                  </div>
                  <div className="text-[#f1f5f9] font-medium">
                    {selectedBody.orbitRadiusMeters
                      ? formatDistanceMeters(selectedBody.orbitRadiusMeters)
                      : 'Origin'}
                  </div>
                </div>
              </div>

              <button
                type="button"
                onClick={() => engineRef.current?.flyToBody(selectedBody.id)}
                className="w-full inline-flex items-center justify-center gap-1.5 rounded-lg bg-[#171a22] hover:bg-white/[0.10] border border-white/[0.16] px-3 py-1.5 text-xs font-medium text-[#f1f5f9] transition-colors cursor-pointer"
              >
                <Crosshair className="w-3.5 h-3.5 text-[#94a3b8]" />
                Fly to {selectedBody.name}
              </button>
            </>
          )}
        </div>
      )}

      {/* Bottom Camera & Graphics Control Bar */}
      <footer className="absolute bottom-3 left-3 right-3 z-20 flex flex-wrap items-center justify-between gap-2 pointer-events-none">
        {/* Hotkey Camera Buttons */}
        <div className="pointer-events-auto hud-panel rounded-lg px-2 py-1.5 flex items-center gap-1.5">
          <button
            type="button"
            onClick={() => engineRef.current?.focusOverview()}
            className="inline-flex items-center gap-1.5 px-2 py-1 rounded hover:bg-[#171a22] text-[11px] text-[#94a3b8] hover:text-[#f1f5f9] transition-colors cursor-pointer"
          >
            <kbd className="px-1 py-0.5 rounded bg-[#0e1015] border border-white/[0.16] text-[11px] mono-telemetry text-[#f1f5f9]">
              1
            </kbd>
            System
          </button>
          <button
            type="button"
            onClick={() => engineRef.current?.focusSelection()}
            className="inline-flex items-center gap-1.5 px-2 py-1 rounded hover:bg-[#171a22] text-[11px] text-[#94a3b8] hover:text-[#f1f5f9] transition-colors cursor-pointer"
          >
            <kbd className="px-1 py-0.5 rounded bg-[#0e1015] border border-white/[0.16] text-[11px] mono-telemetry text-[#f1f5f9]">
              3
            </kbd>
            Selection
          </button>
          <button
            type="button"
            onClick={() => engineRef.current?.focusPrevious()}
            className="inline-flex items-center gap-1.5 px-2 py-1 rounded hover:bg-[#171a22] text-[11px] text-[#94a3b8] hover:text-[#f1f5f9] transition-colors cursor-pointer"
          >
            <kbd className="px-1 py-0.5 rounded bg-[#0e1015] border border-white/[0.16] text-[11px] mono-telemetry text-[#f1f5f9]">
              4
            </kbd>
            <Undo2 className="w-3 h-3 text-[#64748b]" />
            Back
          </button>
          <button
            type="button"
            onClick={() => engineRef.current?.resetCamera()}
            className="inline-flex items-center gap-1.5 px-2 py-1 rounded hover:bg-[#171a22] text-[11px] text-[#94a3b8] hover:text-[#f1f5f9] transition-colors cursor-pointer"
          >
            <kbd className="px-1 py-0.5 rounded bg-[#0e1015] border border-white/[0.16] text-[11px] mono-telemetry text-[#f1f5f9]">
              5
            </kbd>
            <RotateCcw className="w-3 h-3 text-[#64748b]" />
            Reset
          </button>
        </div>

        {/* Graphics Mode Switcher */}
        <div className="pointer-events-auto hud-panel rounded-lg p-1 flex items-center gap-1">
          {GRAPHICS_MODES.map((m) => {
            const active = graphicsMode === m.id;
            return (
              <button
                key={m.id}
                type="button"
                onClick={() => setGraphicsMode(m.id)}
                className={`px-2.5 py-1 rounded text-[11px] font-medium transition-colors cursor-pointer ${
                  active
                    ? 'bg-[#171a22] text-[#f1f5f9] border border-white/[0.16]'
                    : 'text-[#64748b] hover:text-[#f1f5f9] border border-transparent'
                }`}
              >
                {m.label}
              </button>
            );
          })}
        </div>

        {/* Live FPS & Camera Target Readout */}
        <div className="pointer-events-auto hud-panel rounded-lg px-3 py-1.5 flex items-center gap-3 text-[11px] mono-telemetry">
          <div className="flex items-center gap-1.5 text-[#94a3b8]">
            <span className="text-[#64748b] text-[11px] font-sans">
              Target
            </span>
            <span className="text-[#f1f5f9] max-w-40 truncate">
              {hudStats.targetLabel}
            </span>
          </div>
          <span className="text-white/[0.16]">|</span>
          <div className="text-[#94a3b8]">
            {formatDistanceMeters(hudStats.cameraDistanceMeters)}
          </div>
          <span className="text-white/[0.16]">|</span>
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
  hasDetailedModel?: boolean;
  selected: boolean;
  onFocus: () => void;
  onFlyTo: () => void;
  onOpenDetailed: () => void;
}

function PoiTreeRow({
  poi,
  hasDetailedModel,
  selected,
  onFocus,
  onFlyTo,
  onOpenDetailed,
}: PoiTreeRowProps) {
  return (
    <div
      className={`group flex items-center gap-1 rounded px-1.5 py-1 transition-colors border ${
        selected
          ? 'bg-[#171a22] border-white/[0.16] text-[#f1f5f9]'
          : 'border-transparent hover:bg-white/[0.05] text-[#94a3b8] hover:text-[#f1f5f9]'
      }`}
    >
      <button
        type="button"
        onClick={onFocus}
        onDoubleClick={onFlyTo}
        className="flex-1 min-w-0 flex items-center gap-1.5 text-left cursor-pointer"
      >
        <MapPin className="w-3 h-3 text-[#64748b] shrink-0" />
        <span className="truncate text-[11px]">{poi.name}</span>
        {hasDetailedModel && (
          <span className="ml-auto px-1 rounded bg-[#171a22] border border-white/[0.16] text-[#94a3b8] text-[11px] font-medium shrink-0">
            3D
          </span>
        )}
      </button>
      <button
        type="button"
        onClick={onOpenDetailed}
        title="Open in Detailed View"
        className="opacity-75 group-hover:opacity-100 p-1 rounded hover:bg-[#171a22] text-[#64748b] hover:text-[#f1f5f9] transition-opacity cursor-pointer"
      >
        <Box className="w-3 h-3" />
      </button>
    </div>
  );
}

export default SimpleView;
