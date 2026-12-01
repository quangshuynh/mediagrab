import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { ManagerApp } from '../../manager/App';
import '../../ui/styles.css';

const root = document.getElementById('root');
if (root) {
  createRoot(root).render(
    <StrictMode>
      <ManagerApp />
    </StrictMode>,
  );
}
