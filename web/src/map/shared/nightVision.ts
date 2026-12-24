/**
 * Shared night-vision state. Every shader material references `nightVisionUniform`
 * (same object), so toggling only changes a number: no material recompile per frame.
 * 0 = off (physical day/night lighting), 1 = fully evenly lit night side.
 */
export const nightVisionUniform = { value: 0 };

const STORAGE_KEY = 'orb.nightVision';

export function readPersistedNightVision(): boolean {
  try {
    return globalThis.localStorage?.getItem(STORAGE_KEY) === '1';
  } catch {
    return false;
  }
}

export function persistNightVision(on: boolean): void {
  try {
    globalThis.localStorage?.setItem(STORAGE_KEY, on ? '1' : '0');
  } catch {
    /* storage unavailable: keep in-memory value only */
  }
}

export function applyNightVision(on: boolean): void {
  nightVisionUniform.value = on ? 1 : 0;
}
