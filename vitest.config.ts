import { defineConfig } from "vitest/config";
import path from "path";

export default defineConfig({
  // Reproduz o runtime JSX do Next mesmo antes do primeiro next build/typegen.
  esbuild: { jsx: "automatic" },
  resolve: {
    alias: {
      "@": path.resolve(__dirname, "./src")
    }
  },
  test: {
    environment: "node",
    // Testes de integração compartilham o mesmo PostgreSQL e executam TRUNCATE/DDL.
    // Evita deadlocks entre arquivos rodando em paralelo no CI.
    fileParallelism: false,
    // O laboratório local pode conter cópias de versões anteriores para comparação.
    exclude: ["**/node_modules/**", "**/.local/**", "**/.codex-main-process-batches/**"]
  }
});
