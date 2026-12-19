import type { ClientBase } from "pg";

type Out = (line: string) => void;
type Env = Record<string, string | undefined>;

export declare const LEGACY: string[];
export declare class Refused extends Error {}
export declare function status(c: ClientBase, out: Out, env?: Env): Promise<number>;
export declare function migrate(c: ClientBase, apply: boolean, out: Out, env?: Env): Promise<number>;
export declare function rollback(c: ClientBase, apply: boolean, out: Out): Promise<number>;
export declare function autoCutover(c: ClientBase, warn: Out, env?: Env): Promise<"no-legacy" | "done" | "skipped" | "applied">;
