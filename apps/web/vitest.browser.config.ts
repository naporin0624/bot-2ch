import react from '@vitejs/plugin-react';
import { playwright } from '@vitest/browser-playwright';
import { defineConfig } from 'vitest/config';

// Real-browser tests of the views (`*.browser.test.tsx`): layout, scrolling and focus that jsdom cannot measure.
// The tests import src/styles.css, so postcss (Panda) applies the real stylesheet.
export default defineConfig({
  plugins: [react()],
  optimizeDeps: {
    include: ['react-aria-components', 'vitest-browser-react', '@tanstack/react-query', 'react-markdown'],
  },
  test: {
    name: 'web-browser',
    include: ['src/**/*.browser.{test,spec}.{ts,tsx}'],
    globalSetup: ['./scripts/ensure-styled-system.ts'],
    passWithNoTests: true,
    browser: {
      enabled: true,
      provider: playwright(),
      locators: { exact: false },
      instances: [{ browser: 'chromium' }, { browser: 'webkit' }],
      headless: true,
      screenshotFailures: false,
      viewport: { width: 1280, height: 800 },
    },
  },
});
