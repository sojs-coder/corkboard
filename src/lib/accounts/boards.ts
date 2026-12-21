import { randomInt } from "node:crypto";
import { isId } from "../validate";
import { hashSecret, newId } from "./core.mjs";
import { pool } from "./db";
import { bucket } from "../store/bucket";

/**
 * Boards, memberships and share codes. Every function takes the acting
 * account's id from a verified session or credential, never from input,
 * and checks membership or ownership in the same SQL statement that reads
 * or changes anything, so a check can't go stale before the write.
 */

export type Role = "owner" | "editor";
export type BoardInfo = { id: string; name: string; role: Role; createdAt: string; members: number; github: string[] };
export type MemberInfo = { accountId: string; email: string; role: Role; joinedAt: string };
export type ShareCodeInfo = { id: string; hint: string; createdAt: string; expiresAt: string };

export const MAX_OWNED_BOARDS = 50;
export const MAX_LIVE_CODES = 20;
export const SHARE_CODE_DEFAULT_HOURS = 168;
export const SHARE_CODE_MAX_HOURS = 720;
const MAX_NAME = 80;

/** "owner of this board" as SQL: $1 = account id, $2 = board id. */
const IS_OWNER = "exists (select 1 from cb_board_members o where o.board_id = $2 and o.account_id = $1 and o.role = 'owner')";
const IS_MEMBER = "exists (select 1 from cb_board_members o where o.board_id = $2 and o.account_id = $1)";

export function cleanBoardName(input: unknown): string | null {
  if (typeof input !== "string") return null;
  const name = input.replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029]/g, " ").trim();
  return name.length >= 1 && name.length <= MAX_NAME ? name : null;
}

type BoardRow = { id: string; name: string; role: Role; created_at: Date; members: number; github: string[] };
const boardInfo = (r: BoardRow): BoardInfo => ({
  id: r.id,
  name: r.name,
  role: r.role,
  createdAt: r.created_at.toISOString(),
  members: r.members,
  github: r.github ?? [],
});

const BOARD_SELECT = `select b.id, b.name, m.role, b.created_at, b.github,
  (select count(*)::int from cb_board_members x where x.board_id = b.id) as members
  from cb_board_members m join cb_boards b on b.id = m.board_id`;

/** The boards this account belongs to, oldest first. */
export async function listBoards(accountId: string): Promise<BoardInfo[]> {
  const r = await pool().query<BoardRow>(`${BOARD_SELECT} where m.account_id = $1 order by b.created_at, b.id`, [accountId]);
  return r.rows.map(boardInfo);
}

/** One board as this account sees it, or null if it isn't a member. */
export async function getBoardInfo(accountId: string, boardId: string): Promise<BoardInfo | null> {
  if (!isId(boardId)) return null;
  const r = await pool().query<BoardRow>(`${BOARD_SELECT} where m.account_id = $1 and m.board_id = $2`, [accountId, boardId]);
  return r.rows[0] ? boardInfo(r.rows[0]) : null;
}

/** A new board owned by this account, at most MAX_OWNED_BOARDS each. Throws RangeError on a bad name. */
export async function createBoard(accountId: string, name: string): Promise<BoardInfo | "limit"> {
  const clean = cleanBoardName(name);
  if (!clean) throw new RangeError("bad board name");
  const client = await pool().connect();
  try {
    await client.query("begin");
    // Serializes creation per account so the limit holds under concurrency.
    const me = await client.query("select 1 from cb_accounts where id = $1 for update", [accountId]);
    if (!me.rowCount) throw new Error("no such account");
    const n = (
      // A task's own board doesn't count against the limit.
      await client.query<{ n: number }>("select count(*)::int n from cb_board_members m join cb_boards b on b.id = m.board_id where m.account_id = $1 and m.role = 'owner' and b.task_id is null", [accountId])
    ).rows[0].n;
    if (n >= MAX_OWNED_BOARDS) {
      await client.query("rollback");
      return "limit";
    }
    const id = newId();
    const r = await client.query<{ created_at: Date }>(
      "insert into cb_boards (id, name, created_by) values ($1, $2, $3) returning created_at",
      [id, clean, accountId],
    );
    await client.query("insert into cb_board_members (board_id, account_id, role) values ($1, $2, 'owner')", [id, accountId]);
    await client.query("commit");
    return { id, name: clean, role: "owner", createdAt: r.rows[0].created_at.toISOString(), members: 1, github: [] };
  } catch (err) {
    await client.query("rollback").catch(() => {});
    throw err;
  } finally {
    client.release();
  }
}

export async function boardRole(accountId: string, boardId: string): Promise<Role | null> {
  if (!isId(boardId)) return null;
  const r = await pool().query<{ role: Role }>(
    "select role from cb_board_members where account_id = $1 and board_id = $2",
    [accountId, boardId],
  );
  return r.rows[0]?.role ?? null;
}

/**
 * The board an account's MCP credentials and board-less requests act on:
 * the oldest board it owns, else the board it joined first.
 */
export async function defaultBoard(accountId: string): Promise<string | null> {
  const r = await pool().query<{ board_id: string }>(
    `select m.board_id from cb_board_members m join cb_boards b on b.id = m.board_id
     where m.account_id = $1
     order by (m.role = 'owner') desc, case when m.role = 'owner' then b.created_at else m.joined_at end, b.id
     limit 1`,
    [accountId],
  );
  return r.rows[0]?.board_id ?? null;
}

/** Owner only. False if not the owner, no such board, or a bad name. */
export async function renameBoard(accountId: string, boardId: string, name: string): Promise<boolean> {
  const clean = cleanBoardName(name);
  if (!clean || !isId(boardId)) return false;
  const r = await pool().query(`update cb_boards set name = $3 where id = $2 and ${IS_OWNER}`, [accountId, boardId, clean]);
  return (r.rowCount ?? 0) > 0;
}

/** Owner only. Its content, members and codes go with it (on delete cascade). */
export async function deleteBoard(accountId: string, boardId: string): Promise<boolean> {
  if (!isId(boardId)) return false;
  const files = await pool().query<{ id: string }>("select id from cb_files where board_id = $1", [boardId]);
  const r = await pool().query(`delete from cb_boards where id = $2 and ${IS_OWNER}`, [accountId, boardId]);
  const deleted = (r.rowCount ?? 0) > 0;
  const b = bucket();
  // ponytail: a file uploaded between the two queries is left in the bucket; it only costs space.
  if (deleted && b && files.rows.length)
    b.remove(files.rows.map((f) => `${boardId}/${f.id}`)).catch((err) => console.error("bucket cleanup:", err));
  return deleted;
}

/** Editors only: the owner deletes the board instead. */
export async function leaveBoard(accountId: string, boardId: string): Promise<boolean> {
  if (!isId(boardId)) return false;
  const r = await pool().query("delete from cb_board_members where account_id = $1 and board_id = $2 and role = 'editor'", [
    accountId,
    boardId,
  ]);
  return (r.rowCount ?? 0) > 0;
}

/** Any member may see who else is on the board. Null if the caller isn't a member. */
export async function listMembers(accountId: string, boardId: string): Promise<MemberInfo[] | null> {
  if (!isId(boardId)) return null;
  const r = await pool().query<{ account_id: string; email: string; role: Role; joined_at: Date }>(
    `select m.account_id, a.email, m.role, m.joined_at
     from cb_board_members m join cb_accounts a on a.id = m.account_id
     where m.board_id = $2 and ${IS_MEMBER}
     order by (m.role = 'owner') desc, m.joined_at, m.account_id`,
    [accountId, boardId],
  );
  // A board always has its owner as a member, so no rows means "not a member".
  if (!r.rows.length) return null;
  return r.rows.map((m) => ({ accountId: m.account_id, email: m.email, role: m.role, joinedAt: m.joined_at.toISOString() }));
}

/** Owner only; removes an editor (never the owner, never the caller). */
export async function removeMember(ownerId: string, boardId: string, memberId: string): Promise<boolean> {
  if (!isId(boardId) || !isId(memberId) || memberId === ownerId) return false;
  const r = await pool().query(
    `delete from cb_board_members where board_id = $2 and account_id = $3 and role = 'editor' and account_id <> $1 and ${IS_OWNER}`,
    [ownerId, boardId, memberId],
  );
  return (r.rowCount ?? 0) > 0;
}

// ---- share codes ----

// Crockford base32: no I, L, O or U.
const ALPHABET = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";
const CODE_LEN = 12;
const CODE_RE = /^[0-9A-HJKMNP-TV-Z]{12}$/;

/** Canonical form of a typed code, or null. Case, spaces and dashes don't matter; O reads as 0, I and L as 1. */
export function normalizeShareCode(input: unknown): string | null {
  if (typeof input !== "string" || input.length > 64) return null;
  const s = input.toUpperCase().replace(/[\s-]/g, "").replace(/O/g, "0").replace(/[IL]/g, "1");
  return CODE_RE.test(s) ? s : null;
}

const formatCode = (c: string) => `${c.slice(0, 4)}-${c.slice(4, 8)}-${c.slice(8)}`;

type CodeRow = { id: string; hint: string; created_at: Date; expires_at: Date };
const codeInfo = (r: CodeRow): ShareCodeInfo => ({
  id: r.id,
  hint: r.hint,
  createdAt: r.created_at.toISOString(),
  expiresAt: r.expires_at.toISOString(),
});

/**
 * Owner only. A code that lets any signed-in account join the board as an
 * editor until it expires or is revoked. Only its hash is stored; the code
 * is returned here once (XXXX-XXXX-XXXX) and never again. Throws RangeError
 * unless hours is an integer from 1 to SHARE_CODE_MAX_HOURS.
 */
export async function createShareCode(
  ownerId: string,
  boardId: string,
  hours: number,
): Promise<{ code: string; info: ShareCodeInfo } | "forbidden" | "limit"> {
  if (!Number.isInteger(hours) || hours < 1 || hours > SHARE_CODE_MAX_HOURS) throw new RangeError("hours out of range");
  if (!isId(boardId)) return "forbidden";
  let code = "";
  for (let i = 0; i < CODE_LEN; i++) code += ALPHABET[randomInt(ALPHABET.length)];
  const client = await pool().connect();
  try {
    await client.query("begin");
    // Locks the board row: serializes code creation per board so the limit holds.
    const owned = await client.query(`select 1 from cb_boards where id = $2 and ${IS_OWNER} for update`, [ownerId, boardId]);
    if (!owned.rowCount) {
      await client.query("rollback");
      return "forbidden";
    }
    const live = (
      await client.query<{ n: number }>(
        "select count(*)::int n from cb_share_codes where board_id = $1 and revoked_at is null and expires_at > now()",
        [boardId],
      )
    ).rows[0].n;
    if (live >= MAX_LIVE_CODES) {
      await client.query("rollback");
      return "limit";
    }
    const r = await client.query<CodeRow>(
      `insert into cb_share_codes (id, board_id, code_hash, hint, created_by, expires_at)
       values ($1, $2, $3, $4, $5, now() + make_interval(hours => $6))
       returning id, hint, created_at, expires_at`,
      [newId(), boardId, hashSecret(code), code.slice(-4), ownerId, hours],
    );
    await client.query("commit");
    return { code: formatCode(code), info: codeInfo(r.rows[0]) };
  } catch (err) {
    await client.query("rollback").catch(() => {});
    throw err;
  } finally {
    client.release();
  }
}

/** Live codes (not expired, not revoked), newest first. Null unless the caller owns the board. */
export async function listShareCodes(ownerId: string, boardId: string): Promise<ShareCodeInfo[] | null> {
  if (!isId(boardId)) return null;
  const owner = await pool().query(`select 1 where ${IS_OWNER}`, [ownerId, boardId]);
  if (!owner.rowCount) return null;
  const r = await pool().query<CodeRow>(
    `select id, hint, created_at, expires_at from cb_share_codes
     where board_id = $1 and revoked_at is null and expires_at > now() order by created_at desc, id`,
    [boardId],
  );
  return r.rows.map(codeInfo);
}

/** Owner only. Members who already joined stay; remove them separately. */
export async function revokeShareCode(ownerId: string, boardId: string, codeId: string): Promise<boolean> {
  if (!isId(boardId) || !isId(codeId)) return false;
  const r = await pool().query(
    `update cb_share_codes set revoked_at = now()
     where id = $3 and board_id = $2 and revoked_at is null and ${IS_OWNER}`,
    [ownerId, boardId, codeId],
  );
  return (r.rowCount ?? 0) > 0;
}

/**
 * Joins the board a live code belongs to, as an editor. Codes work many
 * times until they expire or are revoked; a member (owner included) using
 * one again just gets the board id back, role unchanged. Found by hash only.
 */
export async function joinWithCode(accountId: string, code: unknown): Promise<{ boardId: string } | "invalid"> {
  const norm = normalizeShareCode(code);
  if (!norm) return "invalid";
  const client = await pool().connect();
  try {
    await client.query("begin");
    // Share lock: a racing revoke or board delete either finishes first or waits for this join.
    const found = await client.query<{ board_id: string }>(
      "select board_id from cb_share_codes where code_hash = $1 and revoked_at is null and expires_at > now() for share",
      [hashSecret(norm)],
    );
    const boardId = found.rows[0]?.board_id;
    if (!boardId) {
      await client.query("rollback");
      return "invalid";
    }
    await client.query(
      `insert into cb_board_members (board_id, account_id, role) values ($1, $2, 'editor')
       on conflict (board_id, account_id) do nothing`,
      [boardId, accountId],
    );
    await client.query("commit");
    return { boardId };
  } catch (err) {
    await client.query("rollback").catch(() => {});
    throw err;
  } finally {
    client.release();
  }
}
