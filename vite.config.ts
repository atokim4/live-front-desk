import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";
export default defineConfig({
  root: "web", publicDir: "../public", plugins: [react()],
  build: { outDir: "../dist", emptyOutDir: true, rolldownOptions: { input: { index: "web/index.html", staff: "web/staff.html", embed: "web/embed.html" } } },
});
