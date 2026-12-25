import { create } from 'zustand';
import { fetchAssetCatalog, getRuntimeConfig } from '../api/config';
import type { MapAssetCatalog } from '../types/assets';
import {
  applyNightVision,
  persistNightVision,
  readPersistedNightVision,
} from '../map/shared/nightVision';
import {
  applySurveyMode,
  persistSurveyMode,
  readPersistedSurveyMode,
  type SurveyMode,
} from '../map/shared/surveyMode';

export type ActiveView = 'flat' | 'simple' | 'detailed' | 'users';
export type AssetStatus = 'loading' | 'ready' | 'missing';
export type GraphicsMode = 'holo' | 'low-res' | 'standard';

interface ViewState {
  activeView: ActiveView;
  activeSystemId: string;
  activePoiId: string | null;
  assetCatalog: MapAssetCatalog | null;
  assetBaseUrl: string;
  assetStatus: AssetStatus;
  graphicsMode: GraphicsMode;
  nightVision: boolean;
  surveyMode: SurveyMode;
  loadAssetCatalog: () => Promise<void>;
  setActiveView: (view: ActiveView) => void;
  setActiveSystemId: (systemId: string) => void;
  setGraphicsMode: (mode: GraphicsMode) => void;
  setNightVision: (on: boolean) => void;
  toggleNightVision: () => void;
  setSurveyMode: (mode: SurveyMode) => void;
  openPoiInDetailedView: (poiId: string) => void;
}

export const useViewStore = create<ViewState>((set, get) => ({
  activeView: 'flat',
  activeSystemId: 'stanton',
  activePoiId: null,
  assetCatalog: null,
  assetBaseUrl: '/map-assets',
  assetStatus: 'loading',
  graphicsMode: 'standard',
  nightVision: readPersistedNightVision(),
  surveyMode: readPersistedSurveyMode(),

  loadAssetCatalog: async () => {
    set({ assetStatus: 'loading' });
    const config = await getRuntimeConfig();
    const catalog = await fetchAssetCatalog(config.mapAssetsUrl);

    if (!catalog) {
      set({
        assetBaseUrl: config.mapAssetsUrl,
        assetCatalog: null,
        assetStatus: 'missing',
      });
      return;
    }

    const currentSystem = get().activeSystemId;
    const hasCurrentSystem = catalog.systems.some(
      (s) => s.id.toLowerCase() === currentSystem.toLowerCase(),
    );

    set({
      assetBaseUrl: config.mapAssetsUrl,
      assetCatalog: catalog,
      assetStatus: 'ready',
      activeSystemId: hasCurrentSystem
        ? currentSystem
        : (catalog.systems[0]?.id ?? currentSystem),
    });
  },

  setActiveView: (activeView) => set({ activeView }),

  setActiveSystemId: (activeSystemId) => set({ activeSystemId }),

  setGraphicsMode: (graphicsMode) => set({ graphicsMode }),

  setNightVision: (nightVision) => {
    persistNightVision(nightVision);
    applyNightVision(nightVision);
    set({ nightVision });
  },

  toggleNightVision: () => get().setNightVision(!get().nightVision),

  setSurveyMode: (surveyMode) => {
    persistSurveyMode(surveyMode);
    applySurveyMode(surveyMode);
    set({ surveyMode });
  },

  openPoiInDetailedView: (poiId) =>
    set({
      activePoiId: poiId,
      activeView: 'detailed',
    }),
}));

/** Calls `apply` with the current night-vision state, then on every change; returns the unsubscribe. */
export function watchNightVision(apply: (on: boolean) => void): () => void {
  apply(useViewStore.getState().nightVision);
  return useViewStore.subscribe((st, prev) => {
    if (st.nightVision !== prev.nightVision) apply(st.nightVision);
  });
}

// Apply the persisted display state to the shared uniforms at module load.
applyNightVision(useViewStore.getState().nightVision);
applySurveyMode(useViewStore.getState().surveyMode);
