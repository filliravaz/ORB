import { useEffect, useState } from 'react';
import { Check, Copy, Download } from 'lucide-react';
import {
  CLIENT_RELEASES_URL,
  getPublicServerConfig,
  resolvePublicGrpcAddress,
} from '../../api/config';

export function GrpcEndpointDisplay() {
  const [address, setAddress] = useState<string>(() =>
    resolvePublicGrpcAddress(''),
  );
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    let cancelled = false;
    void getPublicServerConfig().then((cfg) => {
      if (!cancelled) {
        setAddress(
          resolvePublicGrpcAddress(
            cfg.publicGrpcAddress,
            cfg.grpcPort,
            undefined,
            cfg.grpcTls,
          ),
        );
      }
    });
    return () => {
      cancelled = true;
    };
  }, []);

  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(address);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 2000);
    } catch {
      // Clipboard blocked
    }
  };

  return (
    <div className="space-y-2 mt-2">
      <div className="flex items-stretch gap-2">
        <code className="flex-1 min-w-0 rounded-md bg-[#090a0e] border border-white/[0.1] px-2.5 py-1.5 text-[11px] mono-telemetry text-[#f1f5f9] break-all select-all">
          {address}
        </code>
        <button
          type="button"
          onClick={() => void handleCopy()}
          title="Copy relay endpoint"
          aria-label="Copy relay endpoint"
          className="shrink-0 inline-flex items-center gap-1 rounded-md bg-[#171a22] hover:bg-white/[0.08] border border-white/[0.1] px-2.5 py-1.5 text-[11px] font-medium text-[#94a3b8] hover:text-[#f1f5f9] transition-colors cursor-pointer"
        >
          {copied ? (
            <Check className="w-3.5 h-3.5 text-emerald-400" strokeWidth={2} />
          ) : (
            <Copy className="w-3.5 h-3.5" strokeWidth={1.75} />
          )}
          {copied ? 'Copied' : 'Copy'}
        </button>
      </div>
      <a
        href={CLIENT_RELEASES_URL}
        target="_blank"
        rel="noopener noreferrer"
        className="inline-flex items-center gap-1.5 rounded-md bg-[#171a22] hover:bg-white/[0.08] border border-white/[0.1] px-2.5 py-1.5 text-[11px] font-medium text-sky-300 hover:text-sky-200 transition-colors"
      >
        <Download className="w-3.5 h-3.5" strokeWidth={1.75} />
        Download ORB Client (Windows / Linux)
      </a>
    </div>
  );
}
