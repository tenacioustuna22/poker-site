import { io } from 'socket.io-client';

const API_URL = import.meta.env.VITE_API_URL || 'http://localhost:4000';

export function connectSocket(token) {
  return io(API_URL, { auth: { token }, transports: ['websocket'] });
}

export function emitWithAck(socket, event, payload) {
  return new Promise((resolve, reject) => {
    socket.emit(event, payload, (res) => {
      if (res?.ok) resolve(res);
      else reject(new Error(res?.error || 'Connection hiccup. Try again.'));
    });
  });
}
