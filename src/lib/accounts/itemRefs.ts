import type { ItemRef } from "../components/cells/meta";
import { itemLabel } from "../components/cells/meta";
import type { ItemKind } from "../types";
import { pool } from "./db";

/** Every item on the account's boards, as one-line labels for pickers and "Pinned to". */
export async function itemRefs(accountId: string): Promise<ItemRef[]> {
  const r = await pool().query<{ board_id: string; id: string; kind: ItemKind; text: string; file_name: string | null }>(
    `select i.board_id, i.id, i.data->>'kind' as kind, left(coalesce(i.data->>'text', ''), 200) as text, i.data->>'fileName' as file_name
     from cb_items i where i.board_id in (select board_id from cb_board_members where account_id = $1) limit 10000`,
    [accountId],
  );
  return r.rows.map((x) => ({
    id: x.id,
    boardId: x.board_id,
    kind: x.kind,
    label: itemLabel({ kind: x.kind, text: x.text, fileName: x.file_name ?? undefined }),
  }));
}
