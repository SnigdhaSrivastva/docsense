import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

// GitHub Pages serves the app under /docsense/
export default defineConfig({
  plugins: [react()],
  base: process.env.GITHUB_PAGES ? "/docsense/" : "/",
});
