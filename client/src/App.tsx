import { useEffect, useState } from 'react';
import { io } from 'socket.io-client';
import type { ServerToClientEvents, ClientToServerEvents } from '@poker/shared';

const socket = io<ServerToClientEvents, ClientToServerEvents>('http://localhost:3001');

export default function App() {
  const [connected, setConnected] = useState(false);

  useEffect(() => {
    socket.on('connect', () => setConnected(true));
    socket.on('disconnect', () => setConnected(false));
    return () => {
      socket.off('connect');
      socket.off('disconnect');
    };
  }, []);

  return (
    <div>
      <h1>Poker Site</h1>
      <p>Socket: {connected ? 'Connected' : 'Disconnected'}</p>
    </div>
  );
}
