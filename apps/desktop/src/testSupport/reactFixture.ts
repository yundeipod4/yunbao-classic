// Browser fixtures are served as inline HTML, outside Vite's normal imports.
// Enter through the app graph so React and its dispatcher share one identity
// even after a fresh dependency scan or with a custom Vite cache directory.
export { default as React } from 'react';
export { createRoot } from 'react-dom/client';
export { flushSync } from 'react-dom';
