import type { Task } from "../sheets";

/**
 * Runs after a person (or the MCP) changes a task, so integrations can follow
 * it, e.g. pushing the change to its Google Tasks copy. Integrations add
 * themselves to `listeners`; one failing never blocks the others or the edit.
 */
type Listener = (accountId: string, task: Task, what: "created" | "updated") => Promise<void>;
export const listeners: Listener[] = [];

export async function afterTaskChange(accountId: string, task: Task, what: "created" | "updated") {
  await Promise.all(listeners.map((l) => l(accountId, task, what).catch((err) => console.error("task hook:", err))));
}
