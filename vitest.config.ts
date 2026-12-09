import { defineConfig } from 'vitest/config';

// The suite runs the bundled copy; test/hosted.test.ts turns the hosted channel on where it tests it.
export default defineConfig({ test: { env: { BWALLETX_CONNECT_HOSTED: 'off' } } });
