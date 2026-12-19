import type { ClientBase } from "pg";

export declare const MAX_PASSWORD: number;
export declare const MAX_LOGIN_PASSWORD: number;
export declare function hashPassword(password: string): Promise<string>;
export declare function verifyPassword(password: string, stored: string | null | undefined): Promise<boolean>;
export declare function normalizeEmail(input: unknown): string | null;
export type SecretKind = "session" | "mcp";
export declare const TOKEN_PREFIX: Record<SecretKind, string>;
export declare function newSecret(kind: SecretKind): string;
export declare function isSecret(kind: SecretKind, value: unknown): value is string;
export declare function hashSecret(value: string): string;
export declare function newId(): string;
export declare const LOCK_KEY: number;
export declare const ACCOUNTS_SCHEMA: string;
export declare const LEGACY_SCHEMA: string;
export declare function upgradeToBoards(c: ClientBase): Promise<boolean>;
export declare function ensureSchema(c: ClientBase): Promise<boolean>;
export declare function contentKey(c: ClientBase): Promise<"board_id" | "account_id" | null>;
