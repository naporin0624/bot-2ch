import { defineConfig } from 'vitest/config';
import react from '@vitejs/plugin-react';
import { playwright } from '@vitest/browser-playwright';

export default defineConfig({
  plugins: [react()],
  // One unresolved package import makes Vite skip its whole dependency scan. Deps missing
  // from this list are then found mid-run, and the reload aborts the suite.
  optimizeDeps: {
    include: ['react-aria-components', 'vitest-browser-react'],
  },
  test: {
    globals: true,
    include: ['src/**/*.browser.{test,spec}.{ts,tsx}'],
    passWithNoTests: true,
    browser: {
      enabled: true,
      provider: playwright(),
      locators: { exact: false },
      instances: [{ browser: 'chromium' }],
      headless: true,
      screenshotFailures: false,
      viewport: {
        width: 1280,
        height: 800,
      },
    },
  },
});
