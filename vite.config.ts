import { defineConfig } from "vite";

// Two pages: the landing page at / and the app (Control, Sketch, calibration) at /app.html.
export default defineConfig({
  server: { port: 5173 },
  build: { rollupOptions: { input: { main: "index.html", app: "app.html" } } },
});
