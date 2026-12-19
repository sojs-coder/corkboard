import { sveltekit } from "@sveltejs/kit/vite";
import adapter from "@sveltejs/adapter-node";
import { defineConfig } from "vite";

export default defineConfig({
  plugins: [
    sveltekit({
      adapter: adapter(),
      // The app checks Origin itself (sameOrigin in src/lib/auth.ts,
      // strictSameOrigin in src/lib/access.ts). Kit's own check would refuse
      // Bearer-key uploads from curl, so it is switched off here.
      csrf: { trustedOrigins: ["*"] },
    }),
  ],
});
