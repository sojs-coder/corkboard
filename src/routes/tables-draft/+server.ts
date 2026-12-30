import { redirect } from "@sveltejs/kit";

// The tables page started here; keep old links and bookmarks working.
export const GET = () => redirect(308, "/tables");
