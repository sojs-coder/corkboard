import type { Contact, Item } from "../types";
import { contactKey, mergeContacts } from "../contacts";
import { pool } from "./db";

// The same normalisation as contactKey, in SQL.
const KEY = String.raw`lower(btrim(regexp_replace(i.data->>'text', '\s+', ' ', 'g')))`;
// Every contact on every board this account is a member of ($1).
const MINE = `from cb_items i
  join cb_board_members m on m.board_id = i.board_id and m.account_id = $1
  join cb_boards b on b.id = i.board_id
  where i.data->>'kind' = 'contact'`;

export type ContactCopy = { boardId: string; boardName: string; itemId: string; name: string; contact?: Contact };

/** Every copy of this person on the account's boards, most recently changed first. */
export async function contactCopies(accountId: string, name: string): Promise<ContactCopy[]> {
  const r = await pool().query<{ board_id: string; board_name: string; data: Item }>(
    `select i.board_id, b.name as board_name, i.data ${MINE} and ${KEY} = $2 order by i.updated_at desc`,
    [accountId, contactKey(name)],
  );
  return r.rows.map((x) => ({ boardId: x.board_id, boardName: x.board_name, itemId: x.data.id, name: x.data.text, contact: x.data.contact }));
}

/** Each person once, with the boards they're on, for suggestions. */
export async function contactNames(accountId: string): Promise<{ name: string; boards: string[] }[]> {
  const r = await pool().query<{ name: string; boards: string[] }>(
    `select (array_agg(btrim(i.data->>'text') order by i.updated_at desc))[1] as name,
            array_agg(distinct b.name) as boards
     ${MINE} and btrim(coalesce(i.data->>'text', '')) <> ''
     group by ${KEY} order by 1 limit 2000`,
    [accountId],
  );
  return r.rows;
}

/** Writes one person's details to every copy on the account's boards. Returns how many changed. */
export async function syncContact(accountId: string, name: string, contact: Contact): Promise<number> {
  const r = await pool().query(
    `update cb_items i set data = i.data || jsonb_build_object('text', $3::text, 'contact', $4::jsonb, 'updatedAt', $5::text), updated_at = now()
     from cb_board_members m
     where m.board_id = i.board_id and m.account_id = $1 and i.data->>'kind' = 'contact' and ${KEY} = $2`,
    [accountId, contactKey(name), name.trim(), JSON.stringify(contact), new Date().toISOString()],
  );
  return r.rowCount ?? 0;
}

export type Person = { name: string; contact: Contact; boards: { id: string; name: string; itemId: string }[] };

/** Everyone on the account's boards, one row per person (same name = same person), details merged. */
export async function people(accountId: string): Promise<Person[]> {
  const r = await pool().query<{ board_id: string; board_name: string; data: Item }>(
    `select i.board_id, b.name as board_name, i.data ${MINE} and btrim(coalesce(i.data->>'text', '')) <> '' order by i.updated_at desc limit 5000`,
    [accountId],
  );
  const byKey = new Map<string, Omit<Person, "contact"> & { copies: (Contact | undefined)[] }>();
  for (const x of r.rows) {
    const k = contactKey(x.data.text);
    const p = byKey.get(k) ?? { name: x.data.text.trim(), boards: [], copies: [] };
    byKey.set(k, p);
    p.copies.push(x.data.contact);
    if (!p.boards.some((b) => b.id === x.board_id)) p.boards.push({ id: x.board_id, name: x.board_name, itemId: x.data.id });
  }
  return [...byKey.values()]
    .map(({ copies, ...p }) => ({ ...p, contact: mergeContacts(copies) }))
    .sort((a, b) => a.name.localeCompare(b.name));
}

/** How many extra same-name contact cards sit on the account's boards (two on one board = 1). */
export async function duplicateCount(accountId: string): Promise<number> {
  const r = await pool().query<{ n: string }>(
    `select coalesce(sum(c - 1), 0) as n from (select count(*) as c ${MINE} and btrim(coalesce(i.data->>'text', '')) <> '' group by i.board_id, ${KEY}) g`,
    [accountId]);
  return Number(r.rows[0]?.n ?? 0);
}

/**
 * Same-name contacts on one board become one card: the most recently edited
 * card stays, details merged (all emails kept), strings and references moved
 * to it, the others deleted. Returns how many cards were removed.
 */
export async function mergeDuplicates(accountId: string): Promise<number> {
  const r = await pool().query<{ board_id: string; data: Item }>(
    `select i.board_id, i.data ${MINE} and btrim(coalesce(i.data->>'text', '')) <> '' order by i.updated_at desc`, [accountId]);
  const groups = new Map<string, { board: string; items: Item[] }>();
  for (const x of r.rows) {
    const k = `${x.board_id}\n${contactKey(x.data.text)}`;
    const g = groups.get(k) ?? { board: x.board_id, items: [] };
    groups.set(k, g);
    g.items.push(x.data);
  }
  let removed = 0;
  const client = await pool().connect();
  try {
    await client.query("begin");
    for (const { board, items } of groups.values()) {
      if (items.length < 2) continue;
      const [keep, ...rest] = items;
      const gone = rest.map((x) => x.id);
      const f = Object.assign({}, ...[...items].reverse().map((x) => x.f ?? {}));
      await client.query(`update cb_items set data = data || $3::jsonb, updated_at = now() where board_id = $1 and id = $2`,
        [board, keep.id, JSON.stringify({ contact: mergeContacts(items.map((x) => x.contact)), f, updatedAt: new Date().toISOString() })]);
      await client.query(`update cb_links set from_id = $2 where board_id = $1 and from_id = any($3)`, [board, keep.id, gone]);
      await client.query(`update cb_links set to_id = $2 where board_id = $1 and to_id = any($3)`, [board, keep.id, gone]);
      await client.query(`delete from cb_links where board_id = $1 and from_id = to_id`, [board]);
      // Relation cells and task links name items by id; ids are UUIDs, so a text swap is exact.
      for (const id of gone) {
        await client.query(`update cb_items set data = replace(data::text, $2, $3)::jsonb where board_id = $1 and data::text like '%' || $2 || '%'`, [board, id, keep.id]);
        await client.query(`update cb_tasks set item_id = $3, fields = replace(fields::text, $2, $3)::jsonb
          where account_id = $1 and (item_id = $2 or fields::text like '%' || $2 || '%')`, [accountId, id, keep.id]);
      }
      await client.query(`delete from cb_items where board_id = $1 and id = any($2)`, [board, gone]);
      removed += gone.length;
    }
    await client.query("commit");
  } catch (e) {
    await client.query("rollback");
    throw e;
  } finally {
    client.release();
  }
  return removed;
}
