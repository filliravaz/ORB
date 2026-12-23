import { Moon } from 'lucide-react';
import { useViewStore } from '../store/viewStore';

/** Night-vision toggle (also bound to the N key in both map engines). */
export function NightVisionButton({ className = '' }: { className?: string }) {
  const on = useViewStore((s) => s.nightVision);
  const toggle = useViewStore((s) => s.toggleNightVision);
  return (
    <button
      type="button"
      aria-pressed={on}
      title="Night vision (N)"
      onClick={toggle}
      className={`flex items-center gap-1.5 rounded-md border px-2.5 py-1.5 text-xs font-medium transition-colors ${
        on
          ? 'border-white/[0.16] bg-[#171a22] text-[#f1f5f9]'
          : 'border-white/[0.08] bg-[#0e1015] text-[#94a3b8] hover:border-white/[0.16] hover:text-[#f1f5f9]'
      } ${className}`}
    >
      <Moon className="h-3.5 w-3.5 text-[#64748b]" />
      <span>Night vision</span>
    </button>
  );
}
