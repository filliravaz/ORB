import { create } from 'zustand';
import { fetchAssetCatalog, getRuntimeConfig } from '../api/config';
import type { MapAssetCatalog } from '../types/assets';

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
  loadAssetCatalog: () => Promise<void>;
  setActiveView: (view: ActiveView) => void;
  setActiveSystemId: (systemId: string) => void;
  setGraphicsMode: (mode: GraphicsMode) => void;
  openPoiInDetailedView: (poiId: string) => void;
}

export const useViewStore = create<ViewState>((set, get) => ({
  activeView: 'flat',
  activeSystemId: 'stanton',
  activePoiId: null,
  assetCatalog: null,
  assetBaseUrl: '/map-assets',
  assetStatus: 'loading',
  graphicsMode: 'holo',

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

  openPoiInDetailedView: (poiId) =>
    set({
      activePoiId: poiId,
      activeView: 'detailed',
    }),
}));
