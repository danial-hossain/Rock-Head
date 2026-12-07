import { io } from 'socket.io-client';

// Same origin in production (the Node server serves the built client);
// in dev Vite proxies /socket.io to the server on :3001.
export const socket = io({
  reconnection: true,
  reconnectionAttempts: Infinity,
  reconnectionDelay: 1000,
  reconnectionDelayMax: 5000,
  timeout: 20000,
});
