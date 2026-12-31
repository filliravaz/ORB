import {
  AlertTriangle,
  ArrowLeft,
  Box,
  ChevronRight,
  Compass,
  Crosshair,
  Eye,
  FolderOpen,
  Layers,
  Loader2,
  Radar,
  Scan,
  SlidersHorizontal,
  Users,
} from 'lucide-react';
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ChangeEvent,
} from 'react';
import type { HeightSliceState } from '../../map/detailed/HeightSliceController';
import {
  buildLocalFileMap,
  discoverLocalCatalog,
} from '../../map/detailed/PoiAssetLoader';
import {
  DEFAULT_RENDERER_SETTINGS,
  PoiTacticalEngine,
  type CameraPresetMode,
  type RendererSettings,
} from '../../map/detailed/PoiTacticalEngine';
import {
  classifyPilotStatus,
  getInjuredLimbs,
} from '../../map/detailed/SquadOverlayLayer';
import {
  OVERLAY_COLORS,
  OVERLAY_KINDS,
  type OverlayKind,
  type OverlaySummary,
} from '../../map/detailed/TacticalOverlayLayer';
import { SYNTHETIC_POI_ID } from '../../map/detailed/syntheticPoi';
import type { TacticalLook } from '../../map/detailed/TacticalMaterials';
import { isZeroCoords } from '../../map/shared/playerMarkers';
import { getVisiblePilots, useFleetStore } from '../../store/fleetStore';
import { getActiveSosCallsigns } from '../flat/telemetryHelpers';
import { useViewStore } from '../../store/viewStore';
import { NightVisionButton } from '../NightVisionButton';
import { SurveyModeControl } from './SurveyModeControl';
import type {
  CatalogPoiEntry,
  MapAssetCatalog,
  PoiManifest,
} from '../../types/assets';

const INITIAL_SLICE_STATE: HeightSliceState = {
  enabled: false,
  sliceHeight: 14,
  minY: -13,
  maxY: 14,
  activePresetId: 'all',
  presets: [
    { id: 'all', label: 'All', elevation: null },
    { id: 'upper', label: 'Upper Deck (+6m)', elevation: 10.2 },
    { id: 'ground', label: 'Ground / Pad (0m)', elevation: 4.5 },
    { id: 'lower', label: 'Lower Bunker (-6m)', elevation: -1.5 },
    { id: 'sub', label: 'Sub-Level (-12m)', elevation: -7.5 },
  ],
};

const EMPTY_OVERLAY_SUMMARY: OverlaySummary = {
  counts: { lifts: 0, kill: 0, restricted: 0, armistice: 0, trespass: 0 },
  visible: { lifts: true, kill: true, restricted: true, armistice: true, trespass: false },
  insideKill: [],
};

const OVERLAY_LABELS: Record<OverlayKind, string> = {
  lifts: 'Lifts',
  kill: 'Kill zones',
  restricted: 'Restricted',
  armistice: 'Armistice',
  trespass: 'Trespass',
};

export function DetailedView() {
  const canvasHostRef = useRef<HTMLDivElement | null>(null);
  const labelHostRef = useRef<HTMLDivElement | null>(null);
  const engineRef = useRef<PoiTacticalEngine | null>(null);
  const folderInputRef = useRef<HTMLInputElement | null>(null);

  const activePoiId = useViewStore((s) => s.activePoiId);
  const assetCatalog = useViewStore((s) => s.assetCatalog);
  const assetBaseUrl = useViewStore((s) => s.assetBaseUrl);
  const setActiveView = useViewStore((s) => s.setActiveView);

  const rawPilotsRecord = useFleetStore((s) => s.pilots);
  const shards = useFleetStore((s) => s.shards);
  const excludedPilotIds = useFleetStore((s) => s.excludedPilotIds);
  const hiddenShardKeys = useFleetStore((s) => s.hiddenShardKeys);
  const pilotsRecord = useMemo(
    () =>
      getVisiblePilots({
        pilots: rawPilotsRecord,
        shards,
        excludedPilotIds,
        hiddenShardKeys,
      }),
    [rawPilotsRecord, shards, excludedPilotIds, hiddenShardKeys],
  );
  const alerts = useFleetStore((s) => s.alerts);
  const selectedPilotId = useFleetStore((s) => s.selectedPilotId);
  const selectPilot = useFleetStore((s) => s.selectPilot);

  const [look, setLook] = useState<TacticalLook>('textured');
  const [xray, setXray] = useState(false);
  const [overlay, setOverlay] = useState<OverlaySummary>(EMPTY_OVERLAY_SUMMARY);
  const [cameraMode, setCameraMode] = useState<CameraPresetMode>('3d');
  const [sliceState, setSliceState] =
    useState<HeightSliceState>(INITIAL_SLICE_STATE);
  const [loadedManifest, setLoadedManifest] = useState<PoiManifest | null>(null);
  const [poiSource, setPoiSource] = useState<'http' | 'local' | 'synthetic'>(
    'synthetic',
  );
  const [selectedOptionId, setSelectedOptionId] =
    useState<string>(SYNTHETIC_POI_ID);
  /** What to load; `selectedOptionId` is what the engine reports as shown. */
  const [requestedPoiId, setRequestedPoiId] = useState(activePoiId);
  const [loading, setLoading] = useState(false);
  const [loadProgress, setLoadProgress] = useState<{
    loaded: number;
    total: number;
  } | null>(null);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [inspectorOpen, setInspectorOpen] = useState(() =>
    typeof window === 'undefined'
      ? true
      : window.matchMedia('(min-width: 1024px)').matches,
  );
  const [rendererMenuOpen, setRendererMenuOpen] = useState(false);
  const [rendererSettings, setRendererSettings] = useState<RendererSettings>(
    DEFAULT_RENDERER_SETTINGS,
  );

  // Zero-Host Local Folder state
  const [localFileMap, setLocalFileMap] = useState<Map<string, File> | null>(
    null,
  );
  const [localCatalog, setLocalCatalog] = useState<MapAssetCatalog | null>(
    null,
  );

  // Build available POI choices (local folder POIs + HTTP catalog POIs)
  const availablePois = useMemo<CatalogPoiEntry[]>(() => {
    if (localCatalog && localCatalog.pois.length > 0) {
      return localCatalog.pois;
    }
    return assetCatalog?.pois ?? [];
  }, [localCatalog, assetCatalog]);

  // Mount Three.js engine once
  useEffect(() => {
    const canvasHost = canvasHostRef.current;
    if (!canvasHost) return;

    const engine = new PoiTacticalEngine(canvasHost, labelHostRef.current, {
      onOverlayState: (summary) => setOverlay(summary),
      onPoiLoaded: ({ manifest, source, sliceState: nextSlice }) => {
        setLoadedManifest(manifest);
        setPoiSource(source);
        setSliceState(nextSlice);
        setSelectedOptionId(manifest.id);
      },
      onSliceChange: (nextSlice) => setSliceState(nextSlice),
      onCameraModeChange: (mode) => setCameraMode(mode),
      onLoadingChange: (isLoading) => setLoading(isLoading),
      onLoadProgress: (progress) => setLoadProgress(progress),
      onError: (msg) => setErrorMessage(msg),
    });
    engineRef.current = engine;

    const resizeObserver = new ResizeObserver(() => {
      engine.resize();
    });
    resizeObserver.observe(canvasHost);

    return () => {
      resizeObserver.disconnect();
      engine.dispose();
      engineRef.current = null;
    };
  }, []);

  // Load the requested POI, from the local folder when one is open
  useEffect(() => {
    const engine = engineRef.current;
    if (!engine) return;

    if (requestedPoiId && requestedPoiId !== SYNTHETIC_POI_ID) {
      if (localFileMap && localCatalog) {
        const localMatch = localCatalog.pois.find((p) => p.id === requestedPoiId);
        if (localMatch) {
          void engine.loadPoiFromLocal(
            localMatch.id,
            localFileMap,
            localMatch.path,
          );
          return;
        }
      }

      const httpMatch = assetCatalog?.pois.find((p) => p.id === requestedPoiId);
      if (httpMatch) {
        void engine.loadPoiFromHttp(
          httpMatch.id,
          assetBaseUrl,
          httpMatch.path,
        );
        return;
      }
    }

    // Default immediately to Synthetic Tactical Bunker when no external POI is active
    engine.loadSyntheticBunker();
  }, [requestedPoiId, assetCatalog, assetBaseUrl, localFileMap, localCatalog]);

  const handlePoiSelect = useCallback((poiId: string) => {
    setSelectedOptionId(poiId);
    setRequestedPoiId(poiId);
  }, []);

  const handleLocalFolderChange = useCallback(
    async (e: ChangeEvent<HTMLInputElement>) => {
      const files = e.target.files;
      if (!files || files.length === 0) return;

      setErrorMessage(null);
      const fileMap = buildLocalFileMap(files);
      // Reset input so re-selecting the same folder triggers onChange
      e.target.value = '';
      const discovered = await discoverLocalCatalog(fileMap);

      if (!discovered || discovered.pois.length === 0) {
        setErrorMessage(
          'No POI manifests (catalog.json or pois/*/manifest.json) found in selected folder.',
        );
        return;
      }

      setLocalFileMap(fileMap);
      setLocalCatalog(discovered);

      handlePoiSelect(discovered.pois[0].id);
    },
    [handlePoiSelect],
  );

  const handleLookChange = useCallback((nextLook: TacticalLook) => {
    setLook(nextLook);
    engineRef.current?.setLook(nextLook);
  }, []);

  const handleToggleXray = useCallback(() => {
    setXray((prev) => {
      const next = !prev;
      engineRef.current?.setXray(next);
      return next;
    });
  }, []);

  const handleToggleOverlay = useCallback(
    (kind: OverlayKind) => {
      engineRef.current?.setOverlayVisible(kind, !overlay.visible[kind]);
    },
    [overlay.visible],
  );

  const handleToggleSlice = useCallback(() => {
    engineRef.current?.setSliceEnabled(!sliceState.enabled);
  }, [sliceState.enabled]);

  const handleSliceSlider = useCallback((e: ChangeEvent<HTMLInputElement>) => {
    const val = Number(e.target.value);
    engineRef.current?.setSliceHeight(val);
  }, []);

  const handleFloorPreset = useCallback((presetId: string) => {
    engineRef.current?.applyFloorPreset(presetId);
  }, []);

  const handleUpdateRenderer = useCallback(
    (partial: Partial<RendererSettings>) => {
      setRendererSettings((prev) => {
        const next = { ...prev, ...partial };
        engineRef.current?.setRendererSettings(next);
        return next;
      });
    },
    [],
  );

  const handleResetRenderer = useCallback(() => {
    setRendererSettings({ ...DEFAULT_RENDERER_SETTINGS });
    engineRef.current?.setRendererSettings(DEFAULT_RENDERER_SETTINGS);
  }, []);

  const handleCameraMode = useCallback((mode: CameraPresetMode) => {
    setCameraMode(mode);
    engineRef.current?.setCameraMode(mode);
  }, []);

  const handleFollowPilot = useCallback(
    (pilotId: string) => {
      selectPilot(pilotId);
      engineRef.current?.focusPilot(pilotId, true);
    },
    [selectPilot],
  );

  const sosCallsigns = useMemo(() => getActiveSosCallsigns(alerts), [alerts]);

  const sortedPilots = useMemo(() => {
    const list = Object.values(pilotsRecord);
    const rank = { critical: 0, injured: 1, healthy: 2 } as const;
    return list.sort((a, b) => {
      const aSos = sosCallsigns.has(a.callsign.trim().toLowerCase()) ? -1 : 0;
      const bSos = sosCallsigns.has(b.callsign.trim().toLowerCase()) ? -1 : 0;
      if (aSos !== bSos) return aSos - bSos;
      const ra = rank[classifyPilotStatus(a)];
      const rb = rank[classifyPilotStatus(b)];
      if (ra !== rb) return ra - rb;
      return a.callsign.localeCompare(b.callsign);
    });
  }, [pilotsRecord, sosCallsigns]);

  const originZ = loadedManifest?.origin?.z ?? 0;

  return (
    <main className="relative h-full w-full overflow-hidden bg-[var(--orb-bg)] select-none">
      {/* Full-bleed WebGL Canvas Host */}
      <div ref={canvasHostRef} className="absolute inset-0 h-full w-full" />

      {/* 2D Projected Tactical Pilot Tags Layer */}
      <div
        ref={labelHostRef}
        className="pointer-events-none absolute inset-0 overflow-hidden"
      />

      {/* Hidden Directory Input for Zero-Host Local Folder Mode */}
      <input
        ref={folderInputRef}
        type="file"
        multiple
        className="hidden"
        onChange={handleLocalFolderChange}
        {...({ webkitdirectory: '', directory: '' } as Record<string, string>)}
      />

      {/* Work In Progress Badge */}
      <div className="pointer-events-none absolute top-3 left-1/2 -translate-x-1/2 z-20">
        <div className="inline-flex items-center gap-2 rounded-lg bg-amber-500/25 backdrop-blur-md border border-amber-400/70 px-4 py-1.5 text-xs font-semibold tracking-wide uppercase text-amber-100 shadow-[0_6px_20px_rgba(245,158,11,0.25)]">
          <AlertTriangle className="w-4 h-4 text-amber-300 shrink-0" strokeWidth={2} />
          <span>Work In Progress</span>
        </div>
      </div>

      {/* KILL ZONE WARNING CHIP */}
      {overlay.insideKill.length > 0 && (
        <div className="pointer-events-none absolute top-14 left-1/2 -translate-x-1/2 z-20">
          <div
            role="alert"
            className="inline-flex items-center gap-2 rounded-lg bg-red-500/25 backdrop-blur-md border border-red-400/70 px-4 py-1.5 text-xs font-semibold tracking-wide uppercase text-red-100 shadow-[0_6px_20px_rgba(239,68,68,0.25)]"
          >
            <AlertTriangle className="w-4 h-4 text-red-300 shrink-0" strokeWidth={2} />
            <span>
              In kill zone:{' '}
              {overlay.insideKill
                .map((id) => pilotsRecord[id]?.callsign ?? id)
                .join(', ')}
            </span>
          </div>
        </div>
      )}

      {/* TOP-LEFT POI HEADER */}
      <div className="pointer-events-none absolute top-3 left-3 z-20 flex max-w-[calc(100%-24px)] flex-col gap-2">
        <div className="hud-panel pointer-events-auto flex flex-wrap items-center gap-2 rounded-lg px-2.5 py-2">
          <button
            type="button"
            onClick={() => setActiveView('simple')}
            className="flex items-center gap-1.5 rounded border border-white/[0.16] bg-[#171a22] px-2.5 py-1.5 text-xs font-medium text-[#f1f5f9] transition-colors hover:bg-white/[0.10]"
          >
            <ArrowLeft className="h-3.5 w-3.5 text-[#94a3b8]" />
            <span>Back to starmap</span>
          </button>

          <div className="h-5 w-px bg-white/[0.08]" />

          {/* Active POI Selector */}
          <div className="flex items-center gap-1.5">
            <Radar className="h-3.5 w-3.5 text-[#64748b]" />
            <select
              aria-label="Active POI"
              value={selectedOptionId}
              onChange={(e) => handlePoiSelect(e.target.value)}
              className="rounded border border-white/[0.16] bg-[#0e1015] px-2 py-1 text-xs font-medium text-[#f1f5f9] focus:border-white/30"
            >
              <option value={SYNTHETIC_POI_ID}>
                Outpost Echo-7 (Synthetic Bunker)
              </option>
              {availablePois.map((poi) => (
                <option key={poi.id} value={poi.id}>
                  {poi.name}
                </option>
              ))}
            </select>
          </div>

          <button
            type="button"
            onClick={() => handlePoiSelect(SYNTHETIC_POI_ID)}
            className={`flex items-center gap-1.5 rounded border px-2.5 py-1.5 text-xs font-medium transition-colors ${
              poiSource === 'synthetic'
                ? 'border-white/[0.16] bg-[#171a22] text-[#f1f5f9]'
                : 'border-white/[0.08] bg-[#0e1015] text-[#94a3b8] hover:border-white/[0.16] hover:text-[#f1f5f9]'
            }`}
            title="Load procedural multi-floor tactical bunker for immediate testing"
          >
            <Box className="h-3.5 w-3.5 text-[#64748b]" />
            <span>Synthetic bunker</span>
          </button>

          <button
            type="button"
            onClick={() => folderInputRef.current?.click()}
            className={`flex items-center gap-1.5 rounded border px-2.5 py-1.5 text-xs font-medium transition-colors ${
              localCatalog
                ? 'border-emerald-500/35 bg-emerald-500/10 text-emerald-300'
                : 'border-white/[0.08] bg-[#0e1015] text-[#94a3b8] hover:border-white/[0.16] hover:text-[#f1f5f9]'
            }`}
            title="Mount a local map-assets/ folder directly from disk (Zero-Host mode)"
          >
            <FolderOpen className="h-3.5 w-3.5 text-[#64748b]" />
            <span>
              {localCatalog
                ? `Local mounted (${localCatalog.pois.length})`
                : 'Mount local folder'}
            </span>
          </button>
        </div>

        {/* Status / Metadata Strip */}
        <div className="pointer-events-auto flex flex-wrap items-center gap-2">
          {loadedManifest && (
            <div className="hud-panel flex items-center gap-2 rounded-md px-2.5 py-1 text-[11px] text-[#94a3b8]">
              <span
                className={`rounded px-1.5 py-px text-[11px] font-medium ${
                  poiSource === 'local'
                    ? 'bg-emerald-500/15 text-emerald-300'
                    : poiSource === 'http'
                      ? 'bg-[#171a22] text-[#f1f5f9]'
                      : 'bg-amber-500/15 text-amber-300'
                }`}
              >
                {poiSource === 'local'
                  ? 'Local'
                  : poiSource === 'http'
                    ? 'Self-hosted'
                    : 'Synthetic'}
              </span>
              <span className="font-medium text-[#f1f5f9]">
                {loadedManifest.name}
              </span>
              <span className="mono-telemetry text-[#64748b]">
                R {Math.round(loadedManifest.boundingRadiusMeters)}m
              </span>
            </div>
          )}

          {loading && (
            <div className="hud-panel flex items-center gap-1.5 rounded-md px-2.5 py-1 text-[11px] text-[#94a3b8]">
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
              <span>
                {loadProgress && loadProgress.total > 0
                  ? `Streaming geometry ${loadProgress.loaded}/${loadProgress.total}`
                  : 'Loading POI geometry...'}
              </span>
            </div>
          )}

          {errorMessage && (
            <div className="flex items-center gap-1.5 rounded-md border border-red-500/35 bg-red-950/80 px-2.5 py-1 text-[11px] text-red-200 backdrop-blur-md">
              <AlertTriangle className="h-3.5 w-3.5 shrink-0 text-red-400" />
              <span>{errorMessage}</span>
            </div>
          )}
        </div>
      </div>

      {/* RIGHT FLOATING SQUAD & PLAYER INSPECTOR */}
      <div className="pointer-events-none absolute top-3 right-3 z-20 flex flex-col items-end">
        <div className="hud-panel pointer-events-auto flex w-72 flex-col overflow-hidden rounded-lg">
          <button
            type="button"
            onClick={() => setInspectorOpen((v) => !v)}
            className="flex items-center justify-between border-b border-white/[0.08] px-3 py-2 text-left transition-colors hover:bg-[#171a22]"
          >
            <div className="flex items-center gap-2">
              <Users className="h-3.5 w-3.5 text-[#64748b]" />
              <span className="text-xs font-medium text-[#f1f5f9]">
                Squad inspector
              </span>
              <span className="mono-telemetry rounded bg-[#171a22] px-1.5 py-px text-[11px] font-medium text-[#94a3b8]">
                {sortedPilots.length}
              </span>
            </div>
            <ChevronRight
              className={`h-3.5 w-3.5 text-[#64748b] transition-transform ${
                inspectorOpen ? 'rotate-90' : ''
              }`}
            />
          </button>

          {inspectorOpen && (
            <div className="max-h-[52vh] overflow-y-auto p-2">
              {sortedPilots.length === 0 ? (
                <div className="rounded border border-white/[0.08] bg-[#0e1015] px-3 py-4 text-center text-[11px] text-[#64748b]">
                  No active squad telemetry. Connect pilots or start replay to
                  track positions in 3D POI space.
                </div>
              ) : (
                <div className="flex flex-col gap-1.5">
                  {sortedPilots.map((pilot) => {
                    const status = classifyPilotStatus(pilot);
                    const isSos = sosCallsigns.has(pilot.callsign.trim().toLowerCase());
                    const isSelected = selectedPilotId === pilot.pilotId;
                    const hp = pilot.status?.actorHealth?.health;
                    const hpPct =
                      typeof hp === 'number'
                        ? Math.max(0, Math.min(100, Math.round(hp)))
                        : null;
                    const injuredLimbs = getInjuredLimbs(
                      pilot.status?.actorHealth ?? null,
                    );
                    const localElev =
                      pilot.position?.coords && !isZeroCoords(pilot.position.coords)
                        ? pilot.position.coords.z - originZ
                        : null;
                    const heading = pilot.position?.aimDirection?.headingDeg;

                    const statusDotClass =
                      status === 'critical'
                        ? 'bg-red-500'
                        : status === 'injured'
                          ? 'bg-amber-400'
                          : 'bg-emerald-400';

                    const hpBarClass =
                      status === 'critical'
                        ? 'bg-red-500'
                        : status === 'injured'
                          ? 'bg-amber-400'
                          : 'bg-emerald-400';

                    return (
                      <button
                        key={pilot.pilotId}
                        type="button"
                        onClick={() => handleFollowPilot(pilot.pilotId)}
                        className={`flex flex-col gap-1.5 rounded-md border p-2 text-left transition-colors ${
                          isSelected
                            ? 'border-white/[0.16] bg-[#171a22]'
                            : 'border-white/[0.08] bg-[#0e1015] hover:border-white/[0.16] hover:bg-[#12141a]'
                        }`}
                      >
                        <div className="flex items-center justify-between gap-2">
                          <div className="flex min-w-0 items-center gap-1.5">
                            <span
                              className={`h-2 w-2 shrink-0 rounded-full ${statusDotClass}`}
                            />
                            <span className="truncate text-xs font-medium text-[#f1f5f9]">
                              {pilot.callsign}
                            </span>
                            {isSos && (
                              <span className="rounded border border-red-400/40 bg-red-500/20 px-1 py-px text-[11px] font-medium text-red-200">
                                SOS
                              </span>
                            )}
                          </div>
                          <span className="flex items-center gap-1 text-[11px] text-[#64748b]">
                            <Crosshair className="h-3 w-3" />
                            <span>Follow</span>
                          </span>
                        </div>

                        {/* HP Bar */}
                        <div className="flex items-center gap-2">
                          <div className="h-1.5 flex-1 overflow-hidden rounded-full bg-white/[0.08]">
                            <div
                              className={`h-full rounded-full transition-colors ${hpBarClass}`}
                              style={{ width: `${hpPct ?? 0}%` }}
                            />
                          </div>
                          <span className="mono-telemetry w-9 text-right text-[11px] text-[#94a3b8]">
                            {hpPct !== null ? `${hpPct}%` : '--%'}
                          </span>
                        </div>

                        {/* Elevation & Aim Heading */}
                        <div className="mono-telemetry flex items-center justify-between text-[11px] text-[#64748b]">
                          <span>
                            ELV{' '}
                            <strong className="font-medium text-[#f1f5f9]">
                              {localElev !== null
                                ? `${localElev >= 0 ? '+' : ''}${localElev.toFixed(1)}m`
                                : '--'}
                            </strong>
                          </span>
                          <span className="flex items-center gap-1">
                            <Compass className="h-3 w-3 text-[#64748b]" />
                            <strong className="font-medium text-[#f1f5f9]">
                              {typeof heading === 'number'
                                ? `${Math.round(((heading % 360) + 360) % 360)
                                    .toString()
                                    .padStart(3, '0')}°`
                                : '---°'}
                            </strong>
                          </span>
                        </div>

                        {/* Limb Injuries */}
                        {injuredLimbs.length > 0 && (
                          <div className="flex flex-wrap gap-1 pt-0.5">
                            {injuredLimbs.map((limb) => (
                              <span
                                key={limb}
                                className="rounded border border-amber-500/30 bg-amber-500/10 px-1.5 py-px text-[11px] font-medium text-amber-300"
                              >
                                {limb} inj
                              </span>
                            ))}
                          </div>
                        )}
                      </button>
                    );
                  })}
                </div>
              )}
            </div>
          )}
        </div>
      </div>

      {/* BOTTOM CONTEXTUAL TACTICAL PLACE BAR */}
      <div className="pointer-events-none absolute right-3 bottom-3 left-3 z-20 flex justify-center">
        <div className="hud-panel pointer-events-auto flex max-w-full flex-wrap items-center gap-3 rounded-xl px-3.5 py-2.5">
          {/* LOOK SELECTOR */}
          <div className="flex items-center gap-1.5">
            <span className="text-[11px] font-medium text-[#64748b]">
              Look
            </span>
            <div className="flex rounded-md border border-white/[0.08] bg-[#0e1015] p-0.5">
              {(
                [
                  { id: 'holo', label: 'Holo' },
                  { id: 'clay', label: 'Clay' },
                  { id: 'textured', label: 'Textured' },
                ] as const
              ).map((item) => (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => handleLookChange(item.id)}
                  className={`rounded px-2.5 py-1 text-xs font-medium transition-colors border ${
                    look === item.id && !xray
                      ? 'bg-[#171a22] text-[#f1f5f9] border-white/[0.16]'
                      : 'border-transparent text-[#64748b] hover:text-[#f1f5f9]'
                  }`}
                >
                  {item.label}
                </button>
              ))}
            </div>
          </div>

          <div className="h-6 w-px bg-white/[0.08]" />

          {/* X-RAY TOGGLE */}
          <button
            type="button"
            onClick={handleToggleXray}
            className={`flex items-center gap-1.5 rounded-md border px-2.5 py-1.5 text-xs font-medium transition-colors ${
              xray
                ? 'border-white/[0.16] bg-[#171a22] text-[#f1f5f9]'
                : 'border-white/[0.08] bg-[#0e1015] text-[#94a3b8] hover:border-white/[0.16] hover:text-[#f1f5f9]'
            }`}
          >
            <Scan className="h-3.5 w-3.5 text-[#64748b]" />
            <span>X-Ray</span>
          </button>

          <NightVisionButton />
          <SurveyModeControl disabled={!rendererSettings.groundVisible} />

          {/* LIFT / ZONE OVERLAY TOGGLES (hidden when the POI has none) */}
          {OVERLAY_KINDS.some((kind) => overlay.counts[kind] > 0) && (
            <>
              <div className="h-6 w-px bg-white/[0.08]" />
              <div className="flex flex-wrap items-center gap-1.5">
                {OVERLAY_KINDS.filter((kind) => overlay.counts[kind] > 0).map(
                  (kind) => {
                    const on = overlay.visible[kind];
                    return (
                      <button
                        key={kind}
                        type="button"
                        aria-pressed={on}
                        onClick={() => handleToggleOverlay(kind)}
                        className={`flex items-center gap-1.5 rounded-md border px-2 py-1.5 text-xs font-medium transition-colors ${
                          on
                            ? 'border-white/[0.16] bg-[#171a22] text-[#f1f5f9]'
                            : 'border-white/[0.08] bg-[#0e1015] text-[#94a3b8] hover:border-white/[0.16] hover:text-[#f1f5f9]'
                        }`}
                      >
                        <span
                          className="h-2 w-2 rounded-full"
                          style={{ backgroundColor: OVERLAY_COLORS[kind] }}
                        />
                        <span>{OVERLAY_LABELS[kind]}</span>
                      </button>
                    );
                  },
                )}
              </div>
              {(overlay.counts.armistice > 0 ||
                overlay.counts.restricted > 0 ||
                overlay.counts.kill > 0) && (
                <div className="flex items-center gap-2 text-[11px] text-[#94a3b8]">
                  {(['armistice', 'restricted', 'kill'] as const)
                    .filter((kind) => overlay.counts[kind] > 0)
                    .map((kind) => (
                      <span key={kind} className="flex items-center gap-1">
                        <span
                          className="h-2 w-2 rounded-sm"
                          style={{ backgroundColor: OVERLAY_COLORS[kind] }}
                        />
                        {kind === 'kill' ? 'Kill' : OVERLAY_LABELS[kind]}
                      </span>
                    ))}
                </div>
              )}
            </>
          )}

          {/* RENDERER SETTINGS POPOVER */}
          <div className="relative">
            <button
              type="button"
              onClick={() => setRendererMenuOpen((v) => !v)}
              className={`flex items-center gap-1.5 rounded-md border px-2.5 py-1.5 text-xs font-medium transition-colors ${
                rendererMenuOpen
                  ? 'border-white/[0.16] bg-[#171a22] text-[#f1f5f9]'
                  : 'border-white/[0.08] bg-[#0e1015] text-[#94a3b8] hover:border-white/[0.16] hover:text-[#f1f5f9]'
              }`}
            >
              <SlidersHorizontal className="h-3.5 w-3.5 text-[#64748b]" />
              <span>Render</span>
            </button>

            {rendererMenuOpen && (
              <div className="hud-panel absolute bottom-full left-0 mb-2 w-64 rounded-xl border border-white/[0.08] p-3">
                <div className="mb-2.5 flex items-center justify-between">
                  <span className="text-[11px] font-medium text-[#f1f5f9]">
                    Renderer settings
                  </span>
                  <button
                    type="button"
                    onClick={handleResetRenderer}
                    className="text-[11px] font-medium text-[#64748b] hover:text-[#f1f5f9]"
                  >
                    Reset
                  </button>
                </div>

                <div className="space-y-2.5 text-xs">
                  <label className="flex cursor-pointer items-center justify-between text-[#94a3b8]">
                    <span>Atmospheric fog</span>
                    <input
                      type="checkbox"
                      checked={rendererSettings.fogEnabled}
                      onChange={(e) =>
                        handleUpdateRenderer({ fogEnabled: e.target.checked })
                      }
                      className="h-3.5 w-3.5 accent-neutral-300"
                    />
                  </label>

                  <label className="block space-y-1">
                    <div className="flex justify-between text-[11px] text-[#64748b]">
                      <span>Fog density</span>
                      <span className="mono-telemetry text-[#f1f5f9]">
                        {rendererSettings.fogDensity.toFixed(4)}
                      </span>
                    </div>
                    <input
                      type="range"
                      min={0.0005}
                      max={0.008}
                      step={0.0005}
                      disabled={!rendererSettings.fogEnabled}
                      value={rendererSettings.fogDensity}
                      onChange={(e) =>
                        handleUpdateRenderer({
                          fogDensity: Number(e.target.value),
                        })
                      }
                      className="h-1.5 w-full cursor-pointer accent-neutral-300 disabled:opacity-40"
                    />
                  </label>

                  <label className="block space-y-1">
                    <div className="flex justify-between text-[11px] text-[#64748b]">
                      <span>Exposure</span>
                      <span className="mono-telemetry text-[#f1f5f9]">
                        {rendererSettings.exposure.toFixed(2)}
                      </span>
                    </div>
                    <input
                      type="range"
                      min={0.4}
                      max={2.2}
                      step={0.05}
                      value={rendererSettings.exposure}
                      onChange={(e) =>
                        handleUpdateRenderer({
                          exposure: Number(e.target.value),
                        })
                      }
                      className="h-1.5 w-full cursor-pointer accent-neutral-300"
                    />
                  </label>

                  <label className="flex cursor-pointer items-center justify-between text-[#94a3b8]">
                    <span>Ground</span>
                    <input
                      type="checkbox"
                      checked={rendererSettings.groundVisible}
                      onChange={(e) =>
                        handleUpdateRenderer({ groundVisible: e.target.checked })
                      }
                      className="h-3.5 w-3.5 accent-neutral-300"
                    />
                  </label>

                  <label className="flex cursor-pointer items-center justify-between text-[#94a3b8]">
                    <span>Floor grid</span>
                    <input
                      type="checkbox"
                      checked={rendererSettings.gridVisible}
                      onChange={(e) =>
                        handleUpdateRenderer({ gridVisible: e.target.checked })
                      }
                      className="h-3.5 w-3.5 accent-neutral-300"
                    />
                  </label>
                </div>
              </div>
            )}
          </div>

          <div className="h-6 w-px bg-white/[0.08]" />

          {/* HEIGHT SLICE CONTROLS */}
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={handleToggleSlice}
              className={`flex items-center gap-1.5 rounded-md border px-2.5 py-1.5 text-xs font-medium transition-colors ${
                sliceState.enabled
                  ? 'border-white/[0.16] bg-[#171a22] text-[#f1f5f9]'
                  : 'border-white/[0.08] bg-[#0e1015] text-[#94a3b8] hover:border-white/[0.16] hover:text-[#f1f5f9]'
              }`}
            >
              <Layers className="h-3.5 w-3.5 text-[#64748b]" />
              <span>Height slice</span>
            </button>

            <div className="flex items-center gap-2 rounded-md border border-white/[0.08] bg-[#0e1015] px-2.5 py-1">
              <input
                aria-label="Height slice elevation in meters"
                type="range"
                min={sliceState.minY}
                max={sliceState.maxY}
                step={0.5}
                value={sliceState.sliceHeight}
                onChange={handleSliceSlider}
                className="h-1.5 w-28 cursor-pointer accent-neutral-300"
              />
              <span className="mono-telemetry w-14 text-right text-xs font-medium text-[#f1f5f9]">
                {sliceState.enabled
                  ? `${sliceState.sliceHeight >= 0 ? '+' : ''}${sliceState.sliceHeight.toFixed(1)}m`
                  : 'All'}
              </span>
            </div>

            {/* Quick Floor Preset Pills */}
            <div className="flex flex-wrap items-center gap-1">
              {sliceState.presets.map((preset) => {
                const isActive = sliceState.activePresetId === preset.id;
                return (
                  <button
                    key={preset.id}
                    type="button"
                    onClick={() => handleFloorPreset(preset.id)}
                    className={`rounded-full border px-2.5 py-0.5 text-[11px] font-medium transition-colors ${
                      isActive
                        ? 'border-white/[0.16] bg-[#171a22] text-[#f1f5f9]'
                        : 'border-white/[0.08] bg-[#0e1015] text-[#64748b] hover:border-white/[0.16] hover:text-[#f1f5f9]'
                    }`}
                  >
                    {preset.label}
                  </button>
                );
              })}
            </div>
          </div>

          <div className="h-6 w-px bg-white/[0.08]" />

          {/* CAMERA PRESETS */}
          <div className="flex items-center gap-1.5">
            <Eye className="h-3.5 w-3.5 text-[#64748b]" />
            <div className="flex rounded-md border border-white/[0.08] bg-[#0e1015] p-0.5">
              {(
                [
                  { id: '3d', label: '3D' },
                  { id: 'top', label: 'Top-down' },
                  { id: 'follow', label: 'Follow' },
                ] as const
              ).map((cam) => (
                <button
                  key={cam.id}
                  type="button"
                  onClick={() => handleCameraMode(cam.id)}
                  className={`rounded px-2.5 py-1 text-xs font-medium transition-colors border ${
                    cameraMode === cam.id
                      ? 'bg-[#171a22] text-[#f1f5f9] border-white/[0.16]'
                      : 'border-transparent text-[#64748b] hover:text-[#f1f5f9]'
                  }`}
                >
                  {cam.label}
                </button>
              ))}
            </div>
          </div>
        </div>
      </div>
    </main>
  );
}
