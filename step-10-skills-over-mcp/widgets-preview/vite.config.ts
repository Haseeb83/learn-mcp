import { defineConfig } from "vite";

// A plain Vite dev server for the preview host (not the Worker's config).
export default defineConfig({ root: "widgets-preview", server: { port: 5199, strictPort: true } });
