import type { WebSocket as MockWebSocket } from 'mock-socket';

import { injectWebSocketImpl } from '../src';

/**
 * Injects a mock-socket class, whose `readyState` is typed looser than the DOM's.
 */
export function injectMockWebSocket(ws: typeof MockWebSocket): void {
  injectWebSocketImpl(ws as typeof WebSocket);
}
