<script lang="ts">
  import "@fontsource/caveat/400.css";
  import "@fontsource/caveat/700.css";
  import "@fontsource/special-elite/400.css";
  import "@fontsource/manrope/400.css";
  import "@fontsource/manrope/600.css";
  import "@fontsource/dm-mono/400.css";
  import "../app.css";
  import { applyFont, savedFont } from "#lib/fonts";

  // Times New Roman is the CSS default; another saved choice applies as the page starts.
  if (typeof window !== "undefined" && savedFont() !== "times") applyFont(savedFont());

  let { children } = $props();
</script>

{@render children()}
