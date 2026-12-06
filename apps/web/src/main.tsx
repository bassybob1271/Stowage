import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { App } from './App';
import { ApiError } from './api';
import './index.css';

// After an update, a page opened earlier asks for pieces of the old build that are gone.
// Reload once to pick up the new build instead of showing an error (at most once a minute).
window.addEventListener('vite:preloadError', (e) => {
  try {
    const last = Number(sessionStorage.getItem('reloadedForUpdate') ?? 0);
    if (Date.now() - last < 60_000) return;
    sessionStorage.setItem('reloadedForUpdate', String(Date.now()));
  } catch {
    // Storage unavailable: still reload, the build mismatch won't fix itself.
  }
  e.preventDefault();
  location.reload();
});

const qc = new QueryClient({
  defaultOptions: {
    queries: {
      staleTime: 10_000,
      refetchOnWindowFocus: true,
      retry: (n, e) => !(e instanceof ApiError && e.status < 500) && n < 2,
    },
  },
});

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <QueryClientProvider client={qc}>
      <App />
    </QueryClientProvider>
  </StrictMode>,
);
