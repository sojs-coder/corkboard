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
