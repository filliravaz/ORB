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
  hasActiveSosAlert,
} from '../../map/detailed/SquadOverlayLayer';
import { SYNTHETIC_POI_ID } from '../../map/detailed/syntheticPoi';
import type { TacticalLook } from '../../map/detailed/TacticalMaterials';
import { useFleetStore } from '../../store/fleetStore';
import { useViewStore } from '../../store/viewStore';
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

export function DetailedView() {
  const canvasHostRef = useRef<HTMLDivElement | null>(null);
  const labelHostRef = useRef<HTMLDivElement | null>(null);
  const engineRef = useRef<PoiTacticalEngine | null>(null);
  const folderInputRef = useRef<HTMLInputElement | null>(null);

  const activePoiId = useViewStore((s) => s.activePoiId);
  const assetCatalog = useViewStore((s) => s.assetCatalog);
  const assetBaseUrl = useViewStore((s) => s.assetBaseUrl);
  const setActiveView = useViewStore((s) => s.setActiveView);

  const pilotsRecord = useFleetStore((s) => s.pilots);
  const alerts = useFleetStore((s) => s.alerts);
  const selectedPilotId = useFleetStore((s) => s.selectedPilotId);
  const selectPilot = useFleetStore((s) => s.selectPilot);

  const [look, setLook] = useState<TacticalLook>('holo');
  const [xray, setXray] = useState(false);
  const [cameraMode, setCameraMode] = useState<CameraPresetMode>('3d');
  const [sliceState, setSliceState] =
    useState<HeightSliceState>(INITIAL_SLICE_STATE);
  const [loadedManifest, setLoadedManifest] = useState<PoiManifest | null>(null);
  const [poiSource, setPoiSource] = useState<'http' | 'local' | 'synthetic'>(
    'synthetic',
  );
  const [selectedOptionId, setSelectedOptionId] =
    useState<string>(SYNTHETIC_POI_ID);
  const [loading, setLoading] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [inspectorOpen, setInspectorOpen] = useState(true);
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
      onPoiLoaded: ({ manifest, source, sliceState: nextSlice }) => {
        setLoadedManifest(manifest);
        setPoiSource(source);
        setSliceState(nextSlice);
        setSelectedOptionId(manifest.id);
      },
      onSliceChange: (nextSlice) => setSliceState(nextSlice),
      onCameraModeChange: (mode) => setCameraMode(mode),
      onLoadingChange: (isLoading) => setLoading(isLoading),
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

  // Load initial POI or react to `activePoiId` changes from SimpleView
  useEffect(() => {
    const engine = engineRef.current;
    if (!engine) return;

    if (activePoiId && activePoiId !== SYNTHETIC_POI_ID) {
      if (localFileMap && localCatalog) {
        const localMatch = localCatalog.pois.find((p) => p.id === activePoiId);
        if (localMatch) {
          void engine.loadPoiFromLocal(
            localMatch.id,
            localFileMap,
            localMatch.path,
          );
          return;
        }
      }

      const httpMatch = assetCatalog?.pois.find((p) => p.id === activePoiId);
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
  }, [activePoiId, assetCatalog, assetBaseUrl, localFileMap, localCatalog]);

  const handleLoadSynthetic = useCallback(() => {
    setSelectedOptionId(SYNTHETIC_POI_ID);
    engineRef.current?.loadSyntheticBunker();
  }, []);

  const handlePoiSelect = useCallback(
    (poiId: string) => {
      setSelectedOptionId(poiId);
      const engine = engineRef.current;
      if (!engine) return;

      if (poiId === SYNTHETIC_POI_ID) {
        engine.loadSyntheticBunker();
        return;
      }

      if (localFileMap && localCatalog) {
        const entry = localCatalog.pois.find((p) => p.id === poiId);
        if (entry) {
          void engine.loadPoiFromLocal(entry.id, localFileMap, entry.path);
          return;
        }
      }

      const httpEntry = assetCatalog?.pois.find((p) => p.id === poiId);
      void engine.loadPoiFromHttp(poiId, assetBaseUrl, httpEntry?.path);
    },
    [assetBaseUrl, assetCatalog, localCatalog, localFileMap],
  );

  const handleLocalFolderChange = useCallback(
    async (e: ChangeEvent<HTMLInputElement>) => {
      const files = e.target.files;
      if (!files || files.length === 0) return;

      setErrorMessage(null);
      const fileMap = buildLocalFileMap(files);
      const discovered = await discoverLocalCatalog(fileMap);

      if (!discovered || discovered.pois.length === 0) {
        setErrorMessage(
          'No POI manifests (catalog.json or pois/*/manifest.json) found in selected folder.',
        );
        return;
      }

      setLocalFileMap(fileMap);
      setLocalCatalog(discovered);

      const firstPoi = discovered.pois[0];
      setSelectedOptionId(firstPoi.id);
      await engineRef.current?.loadPoiFromLocal(
        firstPoi.id,
        fileMap,
        firstPoi.path,
      );

      // Reset input so re-selecting the same folder triggers onChange
      e.target.value = '';
    },
    [],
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

  const sortedPilots = useMemo(() => {
    const list = Object.values(pilotsRecord);
    const rank = { critical: 0, injured: 1, healthy: 2 } as const;
    return list.sort((a, b) => {
      const aSos = hasActiveSosAlert(a, alerts) ? -1 : 0;
      const bSos = hasActiveSosAlert(b, alerts) ? -1 : 0;
      if (aSos !== bSos) return aSos - bSos;
      const ra = rank[classifyPilotStatus(a)];
      const rb = rank[classifyPilotStatus(b)];
      if (ra !== rb) return ra - rb;
      return a.callsign.localeCompare(b.callsign);
    });
  }, [pilotsRecord, alerts]);

  const originZ = loadedManifest?.origin?.z ?? 0;

  return (
    <div className="relative h-full w-full overflow-hidden bg-[#050a12] select-none">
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

      {/* TOP-LEFT POI HEADER */}
      <div className="pointer-events-none absolute top-3 left-3 z-20 flex max-w-[calc(100%-24px)] flex-col gap-2">
        <div className="glass-panel pointer-events-auto flex flex-wrap items-center gap-2 rounded-lg px-2.5 py-2">
          <button
            type="button"
            onClick={() => setActiveView('simple')}
            className="flex items-center gap-1.5 rounded border border-sky-400/25 bg-sky-500/10 px-2.5 py-1.5 text-xs font-medium text-sky-200 transition-colors hover:border-sky-400/50 hover:bg-sky-500/20"
          >
            <ArrowLeft className="h-3.5 w-3.5" />
            <span>Back to Simple Starmap</span>
          </button>

          <div className="h-5 w-px bg-sky-400/20" />

          {/* Active POI Selector */}
          <div className="flex items-center gap-1.5">
            <Radar className="h-3.5 w-3.5 text-sky-400" />
            <select
              aria-label="Active POI"
              value={selectedOptionId}
              onChange={(e) => handlePoiSelect(e.target.value)}
              className="rounded border border-sky-400/25 bg-slate-950/80 px-2 py-1 text-xs font-medium text-slate-100 outline-none focus:border-sky-400/60"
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
            onClick={handleLoadSynthetic}
            className={`flex items-center gap-1.5 rounded border px-2.5 py-1.5 text-xs font-medium transition-colors ${
              poiSource === 'synthetic'
                ? 'border-sky-400/60 bg-sky-500/20 text-sky-100'
                : 'border-slate-700/70 bg-slate-900/70 text-slate-300 hover:border-sky-400/40 hover:text-sky-100'
            }`}
            title="Load procedural multi-floor tactical bunker for immediate testing"
          >
            <Box className="h-3.5 w-3.5" />
            <span>Load Synthetic Tactical Bunker</span>
          </button>

          <button
            type="button"
            onClick={() => folderInputRef.current?.click()}
            className={`flex items-center gap-1.5 rounded border px-2.5 py-1.5 text-xs font-medium transition-colors ${
              localCatalog
                ? 'border-emerald-400/50 bg-emerald-500/15 text-emerald-200'
                : 'border-slate-700/70 bg-slate-900/70 text-slate-300 hover:border-sky-400/40 hover:text-sky-100'
            }`}
            title="Mount a local map-assets/ folder directly from disk (Zero-Host mode)"
          >
            <FolderOpen className="h-3.5 w-3.5" />
            <span>
              {localCatalog
                ? `Local Mounted (${localCatalog.pois.length})`
                : 'Mount Local Folder'}
            </span>
          </button>
        </div>

        {/* Status / Metadata Strip */}
        <div className="pointer-events-auto flex flex-wrap items-center gap-2">
          {loadedManifest && (
            <div className="glass-panel flex items-center gap-2 rounded-md px-2.5 py-1 text-[11px] text-slate-300">
              <span
                className={`rounded px-1.5 py-px text-[10px] font-semibold uppercase tracking-wider ${
                  poiSource === 'local'
                    ? 'bg-emerald-500/20 text-emerald-300'
                    : poiSource === 'http'
                      ? 'bg-sky-500/20 text-sky-300'
                      : 'bg-amber-500/20 text-amber-300'
                }`}
              >
                {poiSource === 'local'
                  ? 'Zero-Host Local'
                  : poiSource === 'http'
                    ? 'Self-Hosted'
                    : 'Synthetic'}
              </span>
              <span className="font-medium text-slate-100">
                {loadedManifest.name}
              </span>
              <span className="mono-telemetry text-slate-400">
                R {Math.round(loadedManifest.boundingRadiusMeters)}m
              </span>
            </div>
          )}

          {loading && (
            <div className="glass-panel flex items-center gap-1.5 rounded-md px-2.5 py-1 text-[11px] text-sky-300">
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
              <span>Loading POI geometry...</span>
            </div>
          )}

          {errorMessage && (
            <div className="flex items-center gap-1.5 rounded-md border border-red-400/40 bg-red-950/80 px-2.5 py-1 text-[11px] text-red-200 backdrop-blur-md">
              <AlertTriangle className="h-3.5 w-3.5 shrink-0 text-red-400" />
              <span>{errorMessage}</span>
            </div>
          )}
        </div>
      </div>

      {/* RIGHT FLOATING SQUAD & PLAYER INSPECTOR */}
      <div className="pointer-events-none absolute top-3 right-3 z-20 flex flex-col items-end">
        <div className="glass-panel pointer-events-auto flex w-72 flex-col overflow-hidden rounded-lg">
          <button
            type="button"
            onClick={() => setInspectorOpen((v) => !v)}
            className="flex items-center justify-between border-b border-sky-400/15 px-3 py-2 text-left transition-colors hover:bg-sky-500/10"
          >
            <div className="flex items-center gap-2">
              <Users className="h-3.5 w-3.5 text-sky-400" />
              <span className="text-xs font-semibold tracking-wider text-slate-100 uppercase">
                Squad Inspector
              </span>
              <span className="mono-telemetry rounded bg-sky-500/15 px-1.5 py-px text-[10px] font-semibold text-sky-300">
                {sortedPilots.length}
              </span>
            </div>
            <ChevronRight
              className={`h-3.5 w-3.5 text-slate-400 transition-transform ${
                inspectorOpen ? 'rotate-90' : ''
              }`}
            />
          </button>

          {inspectorOpen && (
            <div className="max-h-[52vh] overflow-y-auto p-2">
              {sortedPilots.length === 0 ? (
                <div className="rounded border border-slate-800/80 bg-slate-950/50 px-3 py-4 text-center text-[11px] text-slate-400">
                  No active squad telemetry. Connect pilots or start replay to
                  track positions in 3D POI space.
                </div>
              ) : (
                <div className="flex flex-col gap-1.5">
                  {sortedPilots.map((pilot) => {
                    const status = classifyPilotStatus(pilot);
                    const isSos = hasActiveSosAlert(pilot, alerts);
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
                      pilot.position?.coords != null
                        ? pilot.position.coords.z - originZ
                        : null;
                    const heading = pilot.position?.aimDirection?.headingDeg;

                    const statusDotClass =
                      status === 'critical'
                        ? 'bg-red-500 shadow-[0_0_8px_rgba(239,68,68,0.8)]'
                        : status === 'injured'
                          ? 'bg-amber-400 shadow-[0_0_8px_rgba(245,158,11,0.7)]'
                          : 'bg-sky-400 shadow-[0_0_8px_rgba(56,189,248,0.7)]';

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
                            ? 'border-sky-400/70 bg-sky-500/15'
                            : 'border-slate-800/80 bg-slate-950/55 hover:border-sky-400/35 hover:bg-slate-900/70'
                        }`}
                      >
                        <div className="flex items-center justify-between gap-2">
                          <div className="flex min-w-0 items-center gap-1.5">
                            <span
                              className={`h-2 w-2 shrink-0 rounded-full ${statusDotClass}`}
                            />
                            <span className="truncate text-xs font-semibold text-slate-100">
                              {pilot.callsign}
                            </span>
                            {isSos && (
                              <span className="animate-pulse rounded border border-red-400/50 bg-red-500/25 px-1 py-px text-[9px] font-bold text-red-200 uppercase">
                                SOS
                              </span>
                            )}
                          </div>
                          <span className="flex items-center gap-1 text-[10px] text-sky-300">
                            <Crosshair className="h-3 w-3" />
                            <span>Follow</span>
                          </span>
                        </div>

                        {/* HP Bar */}
                        <div className="flex items-center gap-2">
                          <div className="h-1.5 flex-1 overflow-hidden rounded-full bg-slate-800">
                            <div
                              className={`h-full rounded-full transition-all ${hpBarClass}`}
                              style={{ width: `${hpPct ?? 0}%` }}
                            />
                          </div>
                          <span className="mono-telemetry w-9 text-right text-[10px] text-slate-200">
                            {hpPct !== null ? `${hpPct}%` : '--%'}
                          </span>
                        </div>

                        {/* Elevation & Aim Heading */}
                        <div className="mono-telemetry flex items-center justify-between text-[10px] text-slate-400">
                          <span>
                            ELV{' '}
                            <strong className="font-medium text-slate-200">
                              {localElev !== null
                                ? `${localElev >= 0 ? '+' : ''}${localElev.toFixed(1)}m`
                                : '--'}
                            </strong>
                          </span>
                          <span className="flex items-center gap-1">
                            <Compass className="h-3 w-3 text-sky-400/80" />
                            <strong className="font-medium text-slate-200">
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
                                className="rounded border border-amber-400/35 bg-amber-500/15 px-1.5 py-px text-[9px] font-semibold text-amber-200"
                              >
                                {limb} INJ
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
        <div className="glass-panel-elevated pointer-events-auto flex max-w-full flex-wrap items-center gap-3 rounded-xl px-3.5 py-2.5">
          {/* LOOK SELECTOR */}
          <div className="flex items-center gap-1.5">
            <span className="text-[10px] font-semibold tracking-wider text-slate-400 uppercase">
              Look
            </span>
            <div className="flex rounded-md border border-sky-400/20 bg-slate-950/75 p-0.5">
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
                  className={`rounded px-2.5 py-1 text-xs font-medium transition-colors ${
                    look === item.id && !xray
                      ? 'bg-sky-500/25 text-sky-100 shadow-[inset_0_0_0_1px_rgba(56,189,248,0.45)]'
                      : 'text-slate-400 hover:text-slate-200'
                  }`}
                >
                  {item.label}
                </button>
              ))}
            </div>
          </div>

          <div className="h-6 w-px bg-sky-400/15" />

          {/* X-RAY TOGGLE */}
          <button
            type="button"
            onClick={handleToggleXray}
            className={`flex items-center gap-1.5 rounded-md border px-2.5 py-1.5 text-xs font-medium transition-colors ${
              xray
                ? 'border-sky-400/70 bg-sky-500/25 text-sky-100 shadow-[0_0_14px_rgba(56,189,248,0.28)]'
                : 'border-slate-700/80 bg-slate-950/70 text-slate-300 hover:border-sky-400/40 hover:text-sky-100'
            }`}
          >
            <Scan className="h-3.5 w-3.5" />
            <span>X-Ray</span>
          </button>

          {/* RENDERER SETTINGS POPOVER */}
          <div className="relative">
            <button
              type="button"
              onClick={() => setRendererMenuOpen((v) => !v)}
              className={`flex items-center gap-1.5 rounded-md border px-2.5 py-1.5 text-xs font-medium transition-colors ${
                rendererMenuOpen
                  ? 'border-sky-400/70 bg-sky-500/25 text-sky-100'
                  : 'border-slate-700/80 bg-slate-950/70 text-slate-300 hover:border-sky-400/40 hover:text-sky-100'
              }`}
            >
              <SlidersHorizontal className="h-3.5 w-3.5" />
              <span>Render</span>
            </button>

            {rendererMenuOpen && (
              <div className="glass-panel-elevated absolute bottom-full left-0 mb-2 w-64 rounded-xl border border-sky-400/25 p-3 shadow-2xl">
                <div className="mb-2.5 flex items-center justify-between">
                  <span className="text-[11px] font-semibold tracking-wider text-sky-200 uppercase">
                    Renderer Settings
                  </span>
                  <button
                    type="button"
                    onClick={handleResetRenderer}
                    className="text-[10px] font-medium text-slate-400 hover:text-sky-200"
                  >
                    Reset
                  </button>
                </div>

                <div className="space-y-2.5 text-xs">
                  <label className="flex cursor-pointer items-center justify-between text-slate-300">
                    <span>Atmospheric Fog</span>
                    <input
                      type="checkbox"
                      checked={rendererSettings.fogEnabled}
                      onChange={(e) =>
                        handleUpdateRenderer({ fogEnabled: e.target.checked })
                      }
                      className="h-3.5 w-3.5 accent-sky-400"
                    />
                  </label>

                  <label className="block space-y-1">
                    <div className="flex justify-between text-[11px] text-slate-400">
                      <span>Fog Density</span>
                      <span className="mono-telemetry text-slate-200">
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
                      className="h-1.5 w-full cursor-pointer accent-sky-400 disabled:opacity-40"
                    />
                  </label>

                  <label className="block space-y-1">
                    <div className="flex justify-between text-[11px] text-slate-400">
                      <span>Exposure</span>
                      <span className="mono-telemetry text-slate-200">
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
                      className="h-1.5 w-full cursor-pointer accent-sky-400"
                    />
                  </label>

                  <label className="flex cursor-pointer items-center justify-between text-slate-300">
                    <span>Floor Grid</span>
                    <input
                      type="checkbox"
                      checked={rendererSettings.gridVisible}
                      onChange={(e) =>
                        handleUpdateRenderer({ gridVisible: e.target.checked })
                      }
                      className="h-3.5 w-3.5 accent-sky-400"
                    />
                  </label>
                </div>
              </div>
            )}
          </div>

          <div className="h-6 w-px bg-sky-400/15" />

          {/* HEIGHT SLICE CONTROLS */}
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={handleToggleSlice}
              className={`flex items-center gap-1.5 rounded-md border px-2.5 py-1.5 text-xs font-medium transition-colors ${
                sliceState.enabled
                  ? 'border-sky-400/70 bg-sky-500/25 text-sky-100'
                  : 'border-slate-700/80 bg-slate-950/70 text-slate-300 hover:border-sky-400/40 hover:text-sky-100'
              }`}
            >
              <Layers className="h-3.5 w-3.5" />
              <span>Height Slice</span>
            </button>

            <div className="flex items-center gap-2 rounded-md border border-sky-400/15 bg-slate-950/65 px-2.5 py-1">
              <input
                aria-label="Height slice elevation in meters"
                type="range"
                min={sliceState.minY}
                max={sliceState.maxY}
                step={0.5}
                value={sliceState.sliceHeight}
                onChange={handleSliceSlider}
                className="h-1.5 w-28 cursor-pointer accent-sky-400"
              />
              <span className="mono-telemetry w-14 text-right text-xs font-medium text-sky-200">
                {sliceState.enabled
                  ? `${sliceState.sliceHeight >= 0 ? '+' : ''}${sliceState.sliceHeight.toFixed(1)}m`
                  : 'ALL'}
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
                        ? 'border-sky-400/65 bg-sky-500/25 text-sky-100'
                        : 'border-slate-700/75 bg-slate-950/60 text-slate-400 hover:border-sky-400/35 hover:text-slate-200'
                    }`}
                  >
                    {preset.label}
                  </button>
                );
              })}
            </div>
          </div>

          <div className="h-6 w-px bg-sky-400/15" />

          {/* CAMERA PRESETS */}
          <div className="flex items-center gap-1.5">
            <Eye className="h-3.5 w-3.5 text-slate-400" />
            <div className="flex rounded-md border border-sky-400/20 bg-slate-950/75 p-0.5">
              {(
                [
                  { id: '3d', label: '3D' },
                  { id: 'top', label: 'Top-Down' },
                  { id: 'follow', label: 'Follow Selected' },
                ] as const
              ).map((cam) => (
                <button
                  key={cam.id}
                  type="button"
                  onClick={() => handleCameraMode(cam.id)}
                  className={`rounded px-2.5 py-1 text-xs font-medium transition-colors ${
                    cameraMode === cam.id
                      ? 'bg-sky-500/25 text-sky-100 shadow-[inset_0_0_0_1px_rgba(56,189,248,0.45)]'
                      : 'text-slate-400 hover:text-slate-200'
                  }`}
                >
                  {cam.label}
                </button>
              ))}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
