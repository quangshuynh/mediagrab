import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';

function Popup() {
  return <p>MediaGrab</p>;
}

const root = document.getElementById('root');
if (root) {
  createRoot(root).render(
    <StrictMode>
      <Popup />
    </StrictMode>,
  );
}
