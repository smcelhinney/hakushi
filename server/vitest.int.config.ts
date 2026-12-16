import { defineConfig } from "vitest/config";
// Needs a real IMAP server; see test-int/README in the root README ("Integration tests").
export default defineConfig({ test: { include: ["test-int/**/*.test.ts"], testTimeout: 60_000, hookTimeout: 60_000, fileParallelism: false } });
