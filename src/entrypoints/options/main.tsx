import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { ManagerApp } from '../../manager/App';
import '../../ui/styles.css';

// The browser's "Options" entry opens the manager on its Settings view.
const root = document.getElementById('root');
if (root) {
  createRoot(root).render(
    <StrictMode>
      <ManagerApp initialView="settings" />
    </StrictMode>,
  );
}
