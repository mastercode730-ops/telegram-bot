import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MotionConfig } from 'motion/react';
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { BrowserRouter } from 'react-router-dom';
import App from './App';
import { ToastProvider } from './components/toast';
import './index.css';
import { ApiError, APP_BASE } from './lib/api';

let theme: string | null = null;
let uiMode: string | null = null;
try {
  theme = localStorage.getItem('theme');
  uiMode = localStorage.getItem('ui-mode');
} catch {
  // Fall back to the system setting.
}
document.documentElement.classList.toggle(
  'dark',
  theme ? theme === 'dark' : window.matchMedia('(prefers-color-scheme: dark)').matches,
);
// Default to the modern Telegram-style UI; users can switch back to Classic UI in 1 click.
document.documentElement.classList.toggle('tg-ui', uiMode !== 'classic');

const queryClient = new QueryClient({
  defaultOptions: {
    queries: { retry: (count, err) => count < 2 && !(err instanceof ApiError && err.status < 500) },
  },
});

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <QueryClientProvider client={queryClient}>
      <MotionConfig reducedMotion="user">
        <ToastProvider>
          <BrowserRouter basename={APP_BASE || '/'}>
            <App />
          </BrowserRouter>
        </ToastProvider>
      </MotionConfig>
    </QueryClientProvider>
  </StrictMode>,
);
