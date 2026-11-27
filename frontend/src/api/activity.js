/**
 * Tracks in-flight API requests so the global overlay can show a loading message.
 * Exposed as a tiny external store (subscribe + snapshot) for `useSyncExternalStore`.
 */
let nextRequestId = 0;
const activeRequests = new Map();
const listeners = new Set();
let snapshot = { activeRequestCount: 0, loadingMessage: '' };

export function subscribeToApiActivity(listener) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function getApiActivitySnapshot() {
  return snapshot;
}

function publish() {
  let loadingMessage = '';
  for (const message of activeRequests.values()) loadingMessage = message; // most recent wins
  snapshot = { activeRequestCount: activeRequests.size, loadingMessage };
  listeners.forEach((listener) => listener());
}

export async function trackApiRequest(operation, loadingMessage = 'Processing your request…') {
  const requestId = ++nextRequestId;
  activeRequests.set(requestId, loadingMessage);
  publish();
  try {
    return await operation();
  } finally {
    activeRequests.delete(requestId);
    publish();
  }
}

export const withApiActivity = (loadingMessage, operation) => trackApiRequest(operation, loadingMessage);
