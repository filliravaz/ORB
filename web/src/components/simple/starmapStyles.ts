// Shared Tailwind class tokens for the starmap HUD. Thin-outline, dark, glassy panels
// on the existing ORB palette (#0c0d10 / #12141a / #171a22), with condensed uppercase headings.

export const CONDENSED_FONT =
  "font-['Barlow_Condensed','Roboto_Condensed','Oswald',ui-sans-serif,system-ui,sans-serif]";

export const PANEL =
  'bg-[#0b0c10]/80 backdrop-blur-md border border-white/[0.11] rounded-md shadow-[0_12px_32px_rgba(0,0,0,0.45)]';

export const PANEL_HEADING = `${CONDENSED_FONT} text-[11px] font-semibold uppercase tracking-[0.16em] text-[#8b95a5]`;

export const PANEL_DIVIDER = 'border-t border-white/[0.07]';

export const ICON_BUTTON =
  'inline-flex items-center justify-center rounded p-1 text-[#64748b] hover:bg-white/[0.06] hover:text-[#f1f5f9] transition-colors cursor-pointer';

export const KEY_CAP =
  'inline-flex h-[18px] min-w-[18px] items-center justify-center rounded-[3px] border border-white/[0.18] bg-[#0e1015] px-1 mono-telemetry text-[10px] text-[#f1f5f9]';

export const ROW_BASE =
  'flex w-full items-center gap-2 rounded-sm border-l-2 px-2 py-1 text-left text-xs transition-colors cursor-pointer';

export const ROW_IDLE = 'border-l-transparent text-[#cbd5e1] hover:bg-white/[0.05] hover:text-[#f8fafc]';

export const ROW_SELECTED = 'border-l-amber-400 bg-amber-400/[0.09] text-[#f8fafc]';

export const TAG = 'ml-auto shrink-0 text-[10px] uppercase tracking-[0.12em] text-[#64748b]';

export const STAT_TILE = 'rounded-sm border border-white/[0.08] bg-[#0e1015]/80 px-2.5 py-2';

export const STAT_LABEL = `${CONDENSED_FONT} text-[10px] uppercase tracking-[0.14em] text-[#64748b]`;

export const STAT_VALUE = 'mono-telemetry text-[11px] text-[#f1f5f9] font-medium truncate';
