import { useEffect, useState } from 'react';
import {
  getPublicServerConfig,
  resolvePublicGrpcAddress,
} from '../../api/config';

/**
 * Fetches `/api/config` once (cached in `config.ts`) and resolves the public
 * gRPC relay address. `ready` becomes `true` once the server config resolves
 * so one-click `orb://` links never fire with an unresolved fallback address.
 */
export function usePublicRelayAddress(): { address: string; ready: boolean } {
  const [state, setState] = useState<{ address: string; ready: boolean }>(() => ({
    address: resolvePublicGrpcAddress(''),
    ready: false,
  }));

  useEffect(() => {
    let cancelled = false;
    void getPublicServerConfig().then((cfg) => {
      if (!cancelled) {
        setState({
          address: resolvePublicGrpcAddress(
            cfg.publicGrpcAddress,
            cfg.grpcPort,
            undefined,
            cfg.grpcTls,
          ),
          ready: true,
        });
      }
    });
    return () => {
      cancelled = true;
    };
  }, []);

  return state;
}
