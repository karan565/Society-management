import { useEffect, useState } from 'react';

import { useSociety } from 'contexts/SocietyContext';

import { fetchUpiConfig } from './upiApi';

let cachedConfig = null;
const DISABLED = Object.freeze({ ready: false, enabled: false, flow: 'screenshot' });

/**
 * Reads the module's settings from the backend (which owns the .env flags).
 * If the backend module is unplugged or disabled, `enabled` stays false and the
 * normal manual payment form keeps working.
 */
export function useUpiPaymentsConfig() {
  const { activeSocietyId } = useSociety();
  const [config, setConfig] = useState(cachedConfig ?? DISABLED);

  useEffect(() => {
    if (cachedConfig || !activeSocietyId) return undefined;
    let active = true;
    fetchUpiConfig(activeSocietyId)
      .then((result) => {
        cachedConfig = { ready: true, ...result };
        if (active) setConfig(cachedConfig);
      })
      .catch(() => {
        if (active) setConfig({ ...DISABLED, ready: true }); // not cached, so a later visit retries
      });
    return () => {
      active = false;
    };
  }, [activeSocietyId]);

  return config;
}
