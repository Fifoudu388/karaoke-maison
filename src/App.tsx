import { useEffect, useMemo, useState } from 'react';
import Dashboard from './dashboard/Dashboard';
import TVScreen from './tv/TVScreen';

function readHash(): { route: string; params: URLSearchParams } {
  const raw = window.location.hash.replace(/^#/, '') || '/';
  const [path, qs] = raw.split('?');
  return { route: path || '/', params: new URLSearchParams(qs || '') };
}

export default function App() {
  const [hash, setHash] = useState(() => window.location.hash);
  useEffect(() => {
    const onHash = () => setHash(window.location.hash);
    window.addEventListener('hashchange', onHash);
    return () => window.removeEventListener('hashchange', onHash);
  }, []);

  const { route, params } = useMemo(() => readHash(), [hash]);
  const room = params.get('room') || '';

  if (route === '/tv') {
    return <TVScreen roomParam={room} />;
  }

  return (
    <Dashboard
      initialRoom={room}
      onRoomConsumed={() => {
        // On retire le ?room= de l'URL une fois le code mémorisé
        window.setTimeout(() => {
          if (window.location.hash.includes('room=')) {
            history.replaceState(null, '', window.location.pathname + window.location.search + '#/');
            window.dispatchEvent(new HashChangeEvent('hashchange'));
          }
        }, 30);
      }}
    />
  );
}
