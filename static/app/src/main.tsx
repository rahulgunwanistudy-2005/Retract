import { StrictMode, useEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';
import '@atlaskit/css-reset';
import './styles.css';
import { view } from '@forge/bridge';
import { Byline } from './surfaces/Byline';
import { Home } from './surfaces/Home';
import { RequestPanel } from './surfaces/RequestPanel';
import { Settings } from './surfaces/Settings';
import { Loading } from './components/States';

const SURFACES: Record<string, () => JSX.Element> = {
  'retract-home': Home,
  'retract-request-panel': RequestPanel,
  'retract-byline': Byline,
  'retract-settings': Settings,
};

function App() {
  const [moduleKey, setModuleKey] = useState<string | null>(null);
  useEffect(() => {
    void view.theme.enable().catch(() => undefined);
    void view.getContext().then((c) => setModuleKey(c.moduleKey));
  }, []);
  if (!moduleKey) return <Loading label="Loading Retract" />;
  const Surface = SURFACES[moduleKey];
  return Surface ? <Surface /> : null;
}

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
