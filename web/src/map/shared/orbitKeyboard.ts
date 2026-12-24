/** Hold-to-roll rate for Q/E, in radians per second. */
export const ROLL_RATE_RAD_PER_SEC = 1.2;

/** Structural subset of KeyboardEvent so the controller can be tested without a DOM. */
export interface OrbitKeyEvent {
  code: string;
  ctrlKey: boolean;
  altKey: boolean;
  metaKey: boolean;
  target: EventTarget | null;
  preventDefault?: () => void;
}

export interface OrbitMoveIntent {
  /** +1 forward along the view, -1 back. */
  forward: number;
  /** +1 right, -1 left. */
  strafe: number;
  /** +1 camera-relative up (Space), -1 down (Ctrl or C). */
  vertical: number;
  fast: boolean;
  active: boolean;
}

const ROLL_CODES = ['KeyQ', 'KeyE'] as const;
const MOVE_LETTER_CODES = new Set(['KeyW', 'KeyA', 'KeyS', 'KeyD', 'KeyC']);
const CTRL_CODES = ['ControlLeft', 'ControlRight'] as const;
const SHIFT_CODES = ['ShiftLeft', 'ShiftRight'] as const;

export function isTextEntryTarget(target: EventTarget | null): boolean {
  const el = target as HTMLElement | null;
  if (!el) return false;
  return (
    el.tagName === 'INPUT' ||
    el.tagName === 'TEXTAREA' ||
    el.tagName === 'SELECT' ||
    el.isContentEditable === true
  );
}

/**
 * Tracks held keys for the orbit cameras: Q/E roll, WASD/Space/Ctrl free
 * movement, and Shift for faster movement. Modifier chords with Alt or Meta
 * and text-entry fields are ignored. Ctrl+letter chords are not used for
 * movement, so browser shortcuts such as Ctrl+S or Ctrl+D do not also move the camera.
 */
export class OrbitKeyboard {
  private readonly held = new Set<string>();
  private attachedTo: Window | null = null;
  private unloadGuardOn = false;

  private readonly onKeyDown = (e: Event): void => this.handleKeyDown(e as unknown as OrbitKeyEvent);
  private readonly onKeyUp = (e: Event): void => this.handleKeyUp(e as unknown as OrbitKeyEvent);
  private readonly onBlur = (): void => this.clear();
  // Shown only while Ctrl (down) is held. Browsers do not let a page block Ctrl+W.
  private readonly onBeforeUnload = (e: Event): void => {
    e.preventDefault();
    (e as BeforeUnloadEvent).returnValue = '';
  };

  handleKeyDown(e: OrbitKeyEvent): void {
    if (isTextEntryTarget(e.target)) return;
    if (e.altKey || e.metaKey) return;
    const code = e.code;
    const isRoll = (ROLL_CODES as readonly string[]).includes(code);
    const isMove = code === 'Space' || CTRL_CODES.includes(code as (typeof CTRL_CODES)[number]) ||
      SHIFT_CODES.includes(code as (typeof SHIFT_CODES)[number]) ||
      (MOVE_LETTER_CODES.has(code) && !e.ctrlKey);
    if (!isRoll && !isMove) return;
    if (code === 'Space') e.preventDefault?.();
    this.held.add(code);
    this.syncUnloadGuard();
  }

  handleKeyUp(e: OrbitKeyEvent): void {
    if (e.code === 'Space') e.preventDefault?.();
    this.held.delete(e.code);
    this.syncUnloadGuard();
  }

  attach(win: Window = window): void {
    if (this.attachedTo) return;
    this.attachedTo = win;
    win.addEventListener('keydown', this.onKeyDown);
    win.addEventListener('keyup', this.onKeyUp);
    win.addEventListener('blur', this.onBlur);
  }

  detach(): void {
    const win = this.attachedTo;
    if (!win) return;
    win.removeEventListener('keydown', this.onKeyDown);
    win.removeEventListener('keyup', this.onKeyUp);
    win.removeEventListener('blur', this.onBlur);
    this.attachedTo = null;
    this.clear();
  }

  clear(): void {
    this.held.clear();
    this.syncUnloadGuard();
  }

  /** Roll angle for this frame: Q positive, E negative. */
  rollAngleFor(dtSec: number): number {
    const dir = (this.held.has('KeyQ') ? 1 : 0) - (this.held.has('KeyE') ? 1 : 0);
    return dir * ROLL_RATE_RAD_PER_SEC * dtSec;
  }

  moveIntent(): OrbitMoveIntent {
    const h = this.held;
    const forward = (h.has('KeyW') ? 1 : 0) - (h.has('KeyS') ? 1 : 0);
    const strafe = (h.has('KeyD') ? 1 : 0) - (h.has('KeyA') ? 1 : 0);
    const down = CTRL_CODES.some((c) => h.has(c)) || h.has('KeyC');
    const vertical = (h.has('Space') ? 1 : 0) - (down ? 1 : 0);
    const fast = SHIFT_CODES.some((c) => h.has(c));
    return { forward, strafe, vertical, fast, active: forward !== 0 || strafe !== 0 || vertical !== 0 };
  }

  private syncUnloadGuard(): void {
    const wantGuard = CTRL_CODES.some((c) => this.held.has(c));
    const win = this.attachedTo;
    if (!win) {
      this.unloadGuardOn = false;
      return;
    }
    if (wantGuard && !this.unloadGuardOn) {
      win.addEventListener('beforeunload', this.onBeforeUnload);
      this.unloadGuardOn = true;
    } else if (!wantGuard && this.unloadGuardOn) {
      win.removeEventListener('beforeunload', this.onBeforeUnload);
      this.unloadGuardOn = false;
    }
  }
}
