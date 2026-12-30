import type { PoolClient } from "pg";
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
export async function mergeDuplicates(accountId: string, only: { board?: string; keys?: string[] } = {}, within?: PoolClient): Promise<number> {
  const r = await (within ?? pool()).query<{ board_id: string; data: Item }>(
    `select i.board_id, i.data ${MINE} and btrim(coalesce(i.data->>'text', '')) <> ''
       and ($2::text is null or i.board_id = $2) and ($3::text[] is null or ${KEY} = any($3)) order by i.updated_at desc`,
    [accountId, only.board ?? null, only.keys ?? null]);
  const groups = new Map<string, { board: string; items: Item[] }>();
  for (const x of r.rows) {
    const k = `${x.board_id}\n${contactKey(x.data.text)}`;
    const g = groups.get(k) ?? { board: x.board_id, items: [] };
    groups.set(k, g);
    g.items.push(x.data);
  }
  let removed = 0;
  // Given a transaction, the caller begins, commits and rolls back.
  const client = within ?? await pool().connect();
  try {
    if (!within) await client.query("begin");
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
    if (!within) await client.query("commit");
  } catch (e) {
    if (!within) await client.query("rollback");
    throw e;
  } finally {
    if (!within) client.release();
  }
  return removed;
}

/**
 * Several people become one, named `keep`: every contact card is renamed and
 * given the merged details (all emails kept), tasks point at the kept name,
 * People-sheet values combine (the kept person's win), then same-board copies
 * collapse via mergeDuplicates. False if fewer than two of the names exist.
 * With a board, only that board's cards, tasks and values change; the account's
 * People-sheet values are per name across boards, so they stay as they are.
 */
export async function mergePeople(accountId: string, names: string[], keep: string, board?: string): Promise<boolean> {
  const on = board ?? null;
  const keys = [...new Set(names.map(contactKey))].filter(Boolean);
  const keepKey = contactKey(keep);
  if (keys.length < 2 || !keys.includes(keepKey)) return false;
  const r = await pool().query<{ data: Item }>(`select i.data ${MINE} and ${KEY} = any($2) and ($4::text is null or i.board_id = $4)
    order by (${KEY} = $3) desc, i.updated_at desc`, [accountId, keys, keepKey, on]);
  if (new Set(r.rows.map((x) => contactKey(x.data.text))).size < 2) return false;
  const name = r.rows[0].data.text.trim();
  const contact = mergeContacts(r.rows.map((x) => x.data.contact));
  const client = await pool().connect();
  try {
    await client.query("begin");
    await client.query(
      `update cb_items i set data = i.data || jsonb_build_object('text', $3::text, 'contact', $4::jsonb, 'updatedAt', $5::text), updated_at = now()
       from cb_board_members m where m.board_id = i.board_id and m.account_id = $1 and i.data->>'kind' = 'contact' and ${KEY} = any($2)
         and ($6::text is null or i.board_id = $6)`,
      [accountId, keys, name, JSON.stringify(contact), new Date().toISOString(), on]);
    const t = await client.query<{ id: string; people: string[] }>(`select id, people from cb_tasks where account_id = $1 and jsonb_array_length(people) > 0 and ($2::text is null or board_id = $2)`, [accountId, on]);
    for (const x of t.rows) {
      if (!x.people.some((p) => keys.includes(contactKey(p)))) continue;
      const people = [...new Set(x.people.map((p) => (keys.includes(contactKey(p)) ? name : p)))];
      await client.query(`update cb_tasks set people = $2::jsonb, updated_at = now() where id = $1`, [x.id, JSON.stringify(people)]);
    }
    const f = await client.query<{ person_key: string; fields: Record<string, unknown> }>(
      `delete from cb_people_fields where account_id = $1 and person_key = any($2) and $3::text is null returning person_key, fields`, [accountId, keys, on]);
    const fields = Object.assign({}, ...f.rows.sort((a, b) => Number(a.person_key === keepKey) - Number(b.person_key === keepKey)).map((x) => x.fields));
    if (Object.keys(fields).length)
      await client.query(`insert into cb_people_fields (account_id, person_key, fields) values ($1, $2, $3::jsonb)`, [accountId, keepKey, JSON.stringify(fields)]);
    // "Person" columns hold a name: point them at the kept one, on tasks, People and board rows.
    const cols = await client.query<{ id: string }>(
      `select c.id from cb_columns c where c.type = 'contact' and ((c.scope in ('tasks', 'people') and c.account_id = $1)
         or c.scope in (select 'board:' || board_id from cb_board_members where account_id = $1 and ($2::text is null or board_id = $2)))`, [accountId, on]);
    const norm = (e: string) => String.raw`lower(btrim(regexp_replace(${e}, '\s+', ' ', 'g')))`;
    for (const { id } of cols.rows) {
      await client.query(`update cb_tasks set fields = jsonb_set(fields, array[$3], to_jsonb($4::text)) where account_id = $1 and ${norm("fields->>$3")} = any($2)
        and ($5::text is null or board_id = $5)`, [accountId, keys, id, name, on]);
      if (!on) await client.query(`update cb_people_fields set fields = jsonb_set(fields, array[$3], to_jsonb($4::text)) where account_id = $1 and ${norm("fields->>$3")} = any($2)`, [accountId, keys, id, name]);
      await client.query(`update cb_items i set data = jsonb_set(i.data, array['f', $3], to_jsonb($4::text)) from cb_board_members m
        where m.board_id = i.board_id and m.account_id = $1 and ${norm("i.data->'f'->>$3")} = any($2) and ($5::text is null or i.board_id = $5)`, [accountId, keys, id, name, on]);
    }
    // Same transaction: if a copy can't be removed, nothing above is kept either.
    await mergeDuplicates(accountId, { board, keys: [contactKey(name)] }, client);
    await client.query("commit");
  } catch (e) {
    await client.query("rollback");
    throw e;
  } finally {
    client.release();
  }
  return true;
}
