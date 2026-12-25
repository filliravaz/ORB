/**
 * Terrain survey modes. Same pattern as `nightVision.ts`: every terrain material references
 * `surveyModeUniform`, so switching only changes a number (no rebuild, no recompile).
 */
export const SURVEY_MODES = ['natural', 'slope', 'contour', 'height'] as const;
export type SurveyMode = (typeof SURVEY_MODES)[number];

/** Index into `SURVEY_MODES`; the terrain shader compares against the same numbers. */
export const surveyModeUniform = { value: 0 };

export interface RampStop {
  at: number;
  color: string;
}

/** Slope in degrees. The shader and the legend are both built from these stops. */
export const SLOPE_RAMP: readonly RampStop[] = [
  { at: 0, color: '#1b2a41' },
  { at: 10, color: '#2f5d8a' },
  { at: 20, color: '#3fa08a' },
  { at: 30, color: '#d9c04a' },
  { at: 45, color: '#e8743b' },
  { at: 60, color: '#c22f4f' },
];

/** Altitude: -1 = lowest point of the body, 0 = datum (body radius), 1 = highest point. */
export const HEIGHT_RAMP: readonly RampStop[] = [
  { at: -1, color: '#12305a' },
  { at: -0.02, color: '#6fb3d2' },
  { at: 0, color: '#3f7d5a' },
  { at: 0.25, color: '#a8b56a' },
  { at: 0.55, color: '#b98a55' },
  { at: 0.8, color: '#8c6a5c' },
  { at: 1, color: '#f4f2ee' },
];

const STORAGE_KEY = 'orb.surveyMode';

export function readPersistedSurveyMode(): SurveyMode {
  try {
    const stored = globalThis.localStorage?.getItem(STORAGE_KEY);
    return SURVEY_MODES.find((mode) => mode === stored) ?? 'natural';
  } catch {
    return 'natural';
  }
}

export function persistSurveyMode(mode: SurveyMode): void {
  try {
    globalThis.localStorage?.setItem(STORAGE_KEY, mode);
  } catch {
    /* storage unavailable: keep in-memory value only */
  }
}

export function applySurveyMode(mode: SurveyMode): void {
  surveyModeUniform.value = SURVEY_MODES.indexOf(mode);
}
