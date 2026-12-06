import { io } from 'socket.io-client';

// Same origin in production (the Node server serves the built client);
// in dev Vite proxies /socket.io to the server on :3001.
export const socket = io();
