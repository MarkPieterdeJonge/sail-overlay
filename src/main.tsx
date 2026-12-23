import '@fontsource/inter/400.css';
import '@fontsource/inter/500.css';
import '@fontsource/inter/600.css';
import '@fontsource/inter/700.css';
import './styles.css';
import { createRoot } from 'react-dom/client';
import { App } from './ui/App.tsx';

import { useStore } from './store.ts';
import { dataStore } from './data.ts';
import { renderOverlay, widgetRegions } from './core/render.ts';
import { newWidget, WIDGET_TYPES } from './core/defaults.ts';
import { buildRenderCtx } from './ui/helpers.ts';
import { runExport } from './export.ts';

// Handle for automated tests and debugging from DevTools.
(window as unknown as Record<string, unknown>).__sail = { useStore, dataStore, runExport, renderOverlay, widgetRegions, buildRenderCtx, newWidget, WIDGET_TYPES };

// Make sure the overlay font is ready before anything draws on a canvas.
Promise.all([400, 500, 600, 700].map((w) => document.fonts.load(`${w} 40px Inter`))).finally(() => {
  createRoot(document.getElementById('root')!).render(<App />);
});
