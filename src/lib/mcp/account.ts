import { draftTablesReady, tableDraftWritable, readOriginal, listOriginals, originalQuery, originalsQuery, tableDraftEnabled, tableCatalog, readGrid, writeGrid, queryGrid, mutateGrid, projectQuery, linkSearch, gridProjects, readProjectGrid, findLinkTargets } from "../accounts/tables";
import { z } from "zod";
import type { CallToolResult, McpServer } from "@modelcontextprotocol/server";
import { DATA_NOTICE, fail, guarded, ok, READ, type BoardScope } from "./server";
import {
  boardRole, cleanBoardName, createBoard, createShareCode, deleteBoard, joinWithCode, leaveBoard, listBoards,
  listMembers, listShareCodes, removeMember, renameBoard, revokeShareCode,
} from "../accounts/boards";
import { boardTargets, cleanTargets, setBoardTargets, syncBoard } from "../accounts/github";
import { deleteColumn, deleteTask, getTask, peopleFields, setBoardColor, updateColumn } from "../accounts/sheets";
import { contactCopies, mergeDuplicates, mergePeople, people, syncContact } from "../accounts/contacts";
import { contactKey, mergeContacts } from "../contacts";
import { cleanContact } from "../validate";
import { deleteRoutine, listRoutines, listSessions, refreshSessions, setRoutine, startTask } from "../accounts/sessions";
import { deleteGoogleCopy, syncGoogleTasks } from "../google/tasks";
import { GoogleError, googleAccounts, googleConfigured } from "../google/auth";
import { attachment, cleanRecipients, inbox, isGid, modifyThread, oneLine, personEmails, send, thread } from "../google/gmail";
import { codeThreadCheck } from "../accounts/loginCodes";
import { cleanNewEvent, createEvent, listEvents } from "../google/calendar";
import { allowed, hit } from "../ratelimit";

const BOARD_ID = z.string().regex(/^[A-Za-z0-9_-]{6,64}$/, "a board id from list_boards");
const GID = z.string().regex(/^[A-Za-z0-9_-]{1,200}$/);
const W = { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false };
const DESTRUCTIVE = { ...W, destructiveHint: true, idempotentHint: true };
/** Talks to Google or GitHub: outside this server. */
const OUT = { ...W, openWorldHint: true };
const CONTACT = z.object({
  email: z.string().max(500).optional(),
  phone: z.string().max(80).optional(),
  company: z.string().max(120).optional(),
  role: z.string().max(120).optional(),
  website: z.string().max(300).optional(),
  description: z.string().max(5000).optional(),
  custom: z.array(z.object({ label: z.string().max(80), value: z.string().max(500) })).max(20).optional(),
});

/** Like guarded, but a Google refusal comes back as its own message. */
const google = (fn: () => Promise<CallToolResult>) =>
  guarded(async () => {
    if (!googleConfigured()) return fail("Google isn't set up on this server.");
    try {
      return await fn();
    } catch (e) {
      if (e instanceof GoogleError) return fail(`Google said: ${e.message}`);
      throw e;
    }
  });

/**
 * Everything else a signed-in person can do in the app: boards and sharing,
 * people, email, calendar, Google and GitHub sync, routines. Accounts mode only.
 * Each tool calls the same functions as the matching REST route.
 */
export function registerAccountTools(server: McpServer, me: string, scope: BoardScope) {
  const tool = server.registerTool.bind(server) as (
    name: string,
    def: { title: string; description: string; inputSchema: z.ZodObject; annotations: Record<string, unknown> },
    cb: (args: any) => Promise<CallToolResult>,
  ) => void;

  // Draft endpoints use the same account checks as the grid, and accept no SQL text.
  if (tableDraftEnabled()) {
    tool("list_data_tables", {
      title: "List data tables", description: "Lists tables owned by the connected account, including custom tables.",
      inputSchema:z.object({}), annotations:{title:"List data tables",...READ},
    }, () => guarded(async () => {
      if (!(await draftTablesReady())) return fail("The table draft is not installed.");
      return ok("Data tables", { tables:await tableCatalog(me) });
    }));
    tool("query_data_table", {
      title: "Query a data table", description: `Read a table with field filters. No SQL text. ${DATA_NOTICE}`,
      inputSchema:queryGrid, annotations:{title:"Query a data table",...READ},
    }, (input) => guarded(async () => {
      if (!(await draftTablesReady())) return fail("The table draft is not installed.");
      const grid = await readGrid(me,input);
      return grid ? ok("Table results", grid) : fail("That table or filter is not available.");
    }));
    tool("list_table_projects", {
      title:"List table projects", description:"Lists projects where the account is a member.",
      inputSchema:z.object({}), annotations:{title:"List table projects",...READ},
    }, () => guarded(async () => {
      if (!(await draftTablesReady())) return fail("The table draft is not installed.");
      return ok("Projects",{projects:await gridProjects(me)});
    }));
    tool("read_project_rows", {
      title:"Read project rows", description:`Read rows explicitly shared with a project the account can open. ${DATA_NOTICE}`,
      inputSchema:projectQuery, annotations:{title:"Read project rows",...READ},
    }, ({project,offset}) => guarded(async () => {
      if (!(await draftTablesReady())) return fail("The table draft is not installed.");
      const results=await readProjectGrid(me,project,offset);
      return results ? ok("Project rows",results) : fail("That project is not available.");
    }));
    tool("find_table_link_targets", {
      title:"Find table link targets", description:`Search the account's owned rows for links. ${DATA_NOTICE}`,
      inputSchema:linkSearch, annotations:{title:"Find table link targets",...READ},
    }, ({row,term}) => guarded(async () => {
      if (!(await draftTablesReady())) return fail("The table draft is not installed.");
      return ok("Matching rows",{rows:await findLinkTargets(me,row,term)});
    }));
    tool("read_imported_row", {
      title:"Read original row", description:`Read the preserved source fields and existing download links for an imported row the account can open. ${DATA_NOTICE}`,
      inputSchema:originalQuery, annotations:{title:"Read original row",...READ},
    }, ({row}) => guarded(async () => {
      if (!(await draftTablesReady())) return fail("The table draft is not installed.");
      const detail=await readOriginal(me,row);
      return detail ? ok("Original row",detail) : fail("That original row is not available.");
    }));
    tool("list_imported_fields", {
      title:"List original fields", description:`Page through original column definitions or the account's own People values. ${DATA_NOTICE}`,
      inputSchema:originalsQuery, annotations:{title:"List original fields",...READ},
    }, (input) => guarded(async () => {
      if (!(await draftTablesReady())) return fail("The table draft is not installed.");
      return ok("Original fields",await listOriginals(me,input));
    }));
    if (tableDraftWritable()) {
      tool("edit_data_table", {
        title: "Edit a data table", description: "Create a table or column, add or rename a row, edit a cell, link two owned rows, create a Quick note or manage a row’s Project link. Sharing or unsharing in a Project requires the user’s explicit request for that Project and row.",
        inputSchema:z.object({change:mutateGrid}), annotations:{title:"Edit a data table",...W},
      }, ({change}) => guarded(async () => {
        if (!(await draftTablesReady())) return fail("The table draft is not installed.");
        const edited = await writeGrid(me,change);
        return edited ? ok("Saved",edited) : fail("That name is already in use, or the row or table is not available.");
      }));
    }
  }

  // ---------- boards ----------
  tool("create_board", {
    title: "Create a board",
    description: "Makes a new empty board that you own. Returns its id. Only when the user asks.",
    inputSchema: z.object({ name: z.string().min(1).max(80) }),
    annotations: { title: "Create a board", ...W },
  }, ({ name }) => guarded(async () => {
    const clean = cleanBoardName(name);
    if (!clean) return fail("Not created: give the board a name of 1 to 80 characters.");
    const board = await createBoard(me, clean);
    if (board === "limit") return fail("Not created: you have too many boards. Delete one first.");
    return ok(`Created board ${board.id}.`, { board });
  }));

  tool("update_board", {
    title: "Rename, recolor or link a board to GitHub",
    description:
      "Changes a board: `name` (owner only), sidebar `color` like #ff825c (any member), or `github`, the repos " +
      "(owner/repo) and orgs it syncs issues from (owner only; replaces the list, [] clears it). Only when the user asks.",
    inputSchema: z.object({
      board: BOARD_ID,
      name: z.string().min(1).max(80).optional(),
      color: z.string().regex(/^#[0-9a-fA-F]{6}$/).optional(),
      github: z.array(z.string().max(100)).max(20).optional(),
    }),
    annotations: { title: "Update a board", ...W, idempotentHint: true },
  }, ({ board, name, color, github }) => guarded(async () => {
    const role = await boardRole(me, board);
    if (!role) return fail(`Not changed: no board with id ${board}.`);
    if (name === undefined && color === undefined && github === undefined) return fail("Not changed: give name, color or github.");
    if ((name !== undefined || github !== undefined) && role !== "owner") return fail("Not changed: only the board's owner can rename it or change its GitHub links.");
    if (color !== undefined && !(await setBoardColor(me, board, color))) return fail("Not changed: pick a color like #ff825c.");
    if (github !== undefined) {
      const targets = cleanTargets(github.join("\n"));
      if (!targets) return fail("Not changed: list up to 20 GitHub repos (owner/repo) or orgs.");
      await setBoardTargets(me, board, targets);
    }
    if (name !== undefined) {
      const clean = cleanBoardName(name);
      if (!clean) return fail("Not changed: give the board a name of 1 to 80 characters.");
      await renameBoard(me, board, clean);
    }
    const info = (await listBoards(me)).find((b) => b.id === board);
    return ok(`Updated board ${board}.`, { board: info, github: await boardTargets(board) });
  }));

  tool("delete_board", {
    title: "Delete or leave a board",
    description:
      "If you own the board, deletes it and everything on it for every member. If you're an editor, you leave it " +
      "instead and it stays for the others. Can't be undone. Only when the user explicitly asks; confirm the board's name first.",
    inputSchema: z.object({ board: BOARD_ID }),
    annotations: { title: "Delete or leave a board", ...DESTRUCTIVE },
  }, ({ board }) => guarded(async () => {
    const role = await boardRole(me, board);
    if (!role) return fail(`No board with id ${board}.`);
    const done = role === "owner" ? await deleteBoard(me, board) : await leaveBoard(me, board);
    if (!done) return fail(`No board with id ${board}.`);
    return ok(role === "owner" ? `Deleted board ${board}.` : `Left board ${board}.`, { board, action: role === "owner" ? "deleted" : "left" });
  }));

  tool("get_board_sharing", {
    title: "Who a board is shared with",
    description: "A board's members with their roles, its GitHub links and, for the owner, its live share codes (never the codes themselves).",
    inputSchema: z.object({ board: BOARD_ID }),
    annotations: { title: "Who a board is shared with", ...READ },
  }, ({ board }) => guarded(async () => {
    const info = (await listBoards(me)).find((b) => b.id === board);
    const members = info ? await listMembers(me, board) : null;
    if (!info || !members) return fail(`No board with id ${board}.`);
    const codes = info.role === "owner" ? ((await listShareCodes(me, board)) ?? []) : [];
    return ok(`${members.length} members.`, { board: info, members, codes, github: await boardTargets(board) });
  }));

  tool("create_share_code", {
    title: "Make a share code",
    description:
      "Owner only. A code anyone signed in can use to join the board as an editor until it expires or is revoked. " +
      "The code is shown only in this result: give it to the user. Only when the user asks to share the board.",
    inputSchema: z.object({ board: BOARD_ID, hours: z.number().int().min(1).max(720).default(168).describe("How long it works, 1-720 hours. Default a week") }),
    annotations: { title: "Make a share code", ...W },
  }, ({ board, hours }) => guarded(async () => {
    if ((await boardRole(me, board)) !== "owner") return fail("Not made: only the board's owner can make share codes.");
    const made = await createShareCode(me, board, hours);
    if (made === "forbidden") return fail("Not made: only the board's owner can make share codes.");
    if (made === "limit") return fail("Not made: this board has too many live codes. Revoke one first.");
    return ok(`Share code ${made.code}, good for ${hours} hours.`, { code: made.code, info: made.info });
  }));

  tool("revoke_share_code", {
    title: "Revoke a share code",
    description: "Owner only. Stops a share code working; people who already joined stay. Code ids come from get_board_sharing.",
    inputSchema: z.object({ board: BOARD_ID, code_id: BOARD_ID.describe("The code's id from get_board_sharing") }),
    annotations: { title: "Revoke a share code", ...DESTRUCTIVE },
  }, ({ board, code_id }) => guarded(async () => {
    if ((await boardRole(me, board)) !== "owner") return fail("Not revoked: only the board's owner can revoke codes.");
    return (await revokeShareCode(me, board, code_id)) ? ok("Revoked.", { board, code_id }) : fail("Not revoked: no such code.");
  }));

  tool("remove_member", {
    title: "Remove someone from a board",
    description: "Owner only. Takes another member off the board; their access ends at once. Member ids come from get_board_sharing.",
    inputSchema: z.object({ board: BOARD_ID, member: BOARD_ID.describe("The member's account id") }),
    annotations: { title: "Remove someone from a board", ...DESTRUCTIVE },
  }, ({ board, member }) => guarded(async () => {
    if ((await boardRole(me, board)) !== "owner") return fail("Not removed: only the board's owner can remove members.");
    if (member === me) return fail("Not removed: you can't remove yourself. Use delete_board instead.");
    return (await removeMember(me, board, member)) ? ok("Removed.", { board, member }) : fail("Not removed: no such member.");
  }));

  tool("join_board", {
    title: "Join a board with a share code",
    description: "Joins someone else's board as an editor, with the share code they gave the user (XXXX-XXXX-XXXX).",
    inputSchema: z.object({ code: z.string().min(4).max(40) }),
    annotations: { title: "Join a board", ...W, idempotentHint: true },
  }, ({ code }) => guarded(async () => {
    const key = `join-acct:${me}`;
    if (!allowed(key, 10)) return fail("Too many wrong codes. Try again in 15 minutes.");
    const joined = await joinWithCode(me, code);
    if (joined === "invalid") {
      hit(key, 15 * 60 * 1000);
      return fail("That code isn't valid.");
    }
    return ok(`Joined board ${joined.boardId}.`, joined);
  }));

  tool("sync_github", {
    title: "Pull GitHub issues onto a board",
    description: "Pulls the issues and PRs of the board's linked GitHub repos onto it now, with the user's own GitHub token. Link repos with update_board.",
    inputSchema: z.object({ board: BOARD_ID }),
    annotations: { title: "Sync GitHub", ...OUT, idempotentHint: true },
  }, ({ board }) => guarded(async () => {
    const store = await scope.open(board);
    if (!store) return fail(`No board with id ${board}.`);
    const targets = await boardTargets(board);
    if (!targets.length) return fail("This board isn't linked to any GitHub repos yet. Use update_board with github.");
    const r = await syncBoard(me, store, targets, board);
    if (r === "no-token") return fail("The user needs to add a GitHub token on their Account page first.");
    if (r === "bad-token") return fail("GitHub refused the user's token. They can replace it on their Account page.");
    return ok("Synced.", { result: r });
  }));

  // ---------- tasks & columns ----------
  tool("delete_task", {
    title: "Delete a task",
    description: "Deletes a task for good (and its Google Tasks copy). Only when the user explicitly asks.",
    inputSchema: z.object({ id: z.string().regex(/^[A-Za-z0-9_-]{4,64}$/) }),
    annotations: { title: "Delete a task", ...DESTRUCTIVE },
  }, ({ id }) => guarded(async () => {
    const task = await getTask(me, id);
    if (!task || !(await deleteTask(me, id))) return fail(`Not deleted: no task with id ${id}.`);
    await deleteGoogleCopy(task);
    return ok(`Deleted task ${id}.`, { id, title: task.title, deleted: true });
  }));

  tool("start_task_session", {
    title: "Start a Claude Code session on a task",
    description:
      "Fires the board's routine to start a Claude Code session on the task's GitHub issue, as the task's Start button " +
      "does. Needs a routine on the task's board (set_routine). Only when the user asks.",
    inputSchema: z.object({ id: z.string().regex(/^[A-Za-z0-9_-]{4,64}$/) }),
    annotations: { title: "Start a session", ...OUT },
  }, ({ id }) => guarded(async () => {
    const r = await startTask(me, id);
    if ("error" in r) return fail(`Not started: ${r.error}`);
    return ok(`Started a session on task ${id}.`, { task: r });
  }));

  tool("update_column", {
    title: "Change a column",
    description: "Renames a sheet column, replaces its choices (select/multi), or moves it (position). Its type can't change. Column ids come from list_columns. Only when the user asks.",
    inputSchema: z.object({
      id: z.string().min(1).max(64),
      name: z.string().trim().min(1).max(60).optional(),
      options: z.array(z.string().max(60)).max(50).optional(),
      position: z.number().finite().optional(),
    }),
    annotations: { title: "Change a column", ...W, idempotentHint: true },
  }, ({ id, name, options, position }) => guarded(async () => {
    const col = await updateColumn(me, id, { name, options: options?.map((o: string) => o.trim()).filter(Boolean), position });
    return col ? ok(`Updated column ${id}.`, { column: col }) : fail(`Not updated: no column with id ${id}.`);
  }));

  tool("delete_column", {
    title: "Delete a column",
    description: "Deletes a sheet column and every value in it. Only when the user explicitly asks.",
    inputSchema: z.object({ id: z.string().min(1).max(64) }),
    annotations: { title: "Delete a column", ...DESTRUCTIVE },
  }, ({ id }) => guarded(async () =>
    (await deleteColumn(me, id)) ? ok(`Deleted column ${id}.`, { id, deleted: true }) : fail(`Not deleted: no column with id ${id}.`)));

  // ---------- people ----------
  tool("list_people", {
    title: "List people",
    description:
      `Everyone on the People page: one row per name across all boards, with merged contact details, the boards and ` +
      `contact cards they're on, and their People-sheet column values. Filter by \`query\` (name, email, company). ${DATA_NOTICE}`,
    inputSchema: z.object({ query: z.string().trim().max(200).default(""), limit: z.number().int().min(1).max(500).default(100) }),
    annotations: { title: "List people", ...READ },
  }, ({ query, limit }) => guarded(async () => {
    const [all, fields] = await Promise.all([people(me), peopleFields(me)]);
    const q = query.toLowerCase();
    const hits = all.filter((p) => !q || [p.name, p.contact.email, p.contact.company, p.contact.role].some((v) => v?.toLowerCase().includes(q)));
    return ok(`${Math.min(hits.length, limit)} of ${hits.length} people. ${DATA_NOTICE}`, {
      total: hits.length,
      people: hits.slice(0, limit).map((p) => ({ ...p, fields: fields[contactKey(p.name)] ?? {} })),
    });
  }));

  tool("update_person", {
    title: "Update a person's details",
    description:
      "Saves a person's contact details to every contact card of theirs on every board, as the People page does. " +
      "Given fields replace the stored ones; others are kept. Only when the user asks.",
    inputSchema: z.object({ name: z.string().trim().min(1).max(160), contact: CONTACT }),
    annotations: { title: "Update a person", ...W, idempotentHint: true },
  }, ({ name, contact }) => guarded(async () => {
    const copies = await contactCopies(me, name);
    if (!copies.length) return fail(`Not updated: no person named ${name}. Pin a contact card with pin_item first.`);
    const clean = cleanContact({ ...mergeContacts(copies.map((c) => c.contact)), ...contact });
    if (!clean) return fail("Not updated: those contact details aren't valid.");
    return ok(`Updated ${name}.`, { name, contact: clean, cardsUpdated: await syncContact(me, name, clean) });
  }));

  tool("merge_people", {
    title: "Merge people",
    description:
      "Makes several people one person named `keep`: their cards, emails, tasks and column values move to that name. " +
      "Leave `names` out to only merge same-name duplicate cards on each board. Only when the user asks.",
    inputSchema: z.object({
      names: z.array(z.string().max(160)).min(2).max(50).optional().describe("Exact names from list_people"),
      keep: z.string().max(160).optional().describe("The name they all become; one of names"),
    }),
    annotations: { title: "Merge people", ...DESTRUCTIVE, idempotentHint: false },
  }, ({ names, keep }) => guarded(async () => {
    if (!names) return ok("Merged duplicate cards.", { removed: await mergeDuplicates(me) });
    if (!keep || !(await mergePeople(me, names, keep))) return fail("Not merged: pick at least two people and the name to keep.");
    return ok(`Merged into ${keep}.`, { names, keep });
  }));

  // ---------- Google: accounts, tasks, email, calendar ----------
  tool("list_google_accounts", {
    title: "List connected Google accounts",
    description: "The Google accounts connected for email, calendar and Google Tasks, with their ids for the email and calendar tools. Connecting a new one is done in the app.",
    inputSchema: z.object({}),
    annotations: { title: "List Google accounts", ...READ },
  }, () => guarded(async () =>
    ok("Google accounts.", { configured: googleConfigured(), accounts: (await googleAccounts(me)).map(({ id, email }) => ({ id, email })) })));

  tool("sync_google_tasks", {
    title: "Sync Google Tasks now",
    description: "Pulls Google Tasks into corkboard and pushes changes back now (it also runs every 5 minutes).",
    inputSchema: z.object({}),
    annotations: { title: "Sync Google Tasks", ...OUT, idempotentHint: true },
  }, () => google(async () => ok("Synced.", { result: await syncGoogleTasks(me) })));

  tool("list_email_threads", {
    title: "List email threads",
    description:
      "Inbox threads from the connected Google accounts, newest first. `filter`: all, unread, or people (only from " +
      "people on the boards). `q` is a Gmail search. Pass the returned `page` back for more. " + DATA_NOTICE,
    inputSchema: z.object({
      filter: z.enum(["all", "unread", "people"]).default("all"),
      account: GID.optional().describe("Only this Google account id"),
      q: z.string().max(500).optional(),
      page: z.record(z.string(), z.string().max(200)).optional().describe("`page` from the last result"),
    }),
    annotations: { title: "List email threads", ...READ, openWorldHint: true },
  }, ({ filter, account, q, page }) => google(async () => {
    let accounts = await googleAccounts(me);
    if (account) accounts = accounts.filter((a) => a.id === account);
    let query = (q ?? "").trim();
    if (filter === "people") {
      const emails = personEmails(await people(me)).slice(0, 60).map((p) => p.email.replace(/[{}()"\s]/g, ""));
      if (!emails.length) return ok("No people with emails yet.", { threads: [] });
      query = `${query} from:{${emails.join(" ")}}`.trim();
    }
    const tokens = page && Object.fromEntries(Object.entries(page).filter(([k]) => isGid(k)));
    const r = await inbox(me, accounts, { q: query || undefined, unread: filter === "unread", tokens, omit: await codeThreadCheck(me) });
    return ok(`${r.threads.length} threads. ${DATA_NOTICE}`, { threads: r.threads, page: Object.keys(r.tokens).length ? r.tokens : undefined, errors: r.errors });
  }));

  tool("read_email_thread", {
    title: "Read an email thread",
    description: `Every message in one thread: sender, recipients, subject, date, plain text and attachment ids. ${DATA_NOTICE}`,
    inputSchema: z.object({ account: GID.describe("Google account id"), id: GID.describe("Thread id") }),
    annotations: { title: "Read an email thread", ...READ, openWorldHint: true },
  }, ({ account, id }) => google(async () => {
    const t = await thread(me, account, id);
    const withheld = (await codeThreadCheck(me))(t.messages.map((m) => ({ from: m.from.email, subject: m.subject })));
    if (withheld) return fail("This thread can't be shown over MCP: it may hold a sign-in code.");
    const messages = t.messages.map(({ html, unsub, ...m }) => ({ ...m, ...(m.text.trim() ? {} : { html }) }));
    return ok(`${messages.length} messages. ${DATA_NOTICE}`, { id: t.id, account, messages });
  }));

  tool("mark_email_thread", {
    title: "Mark read, unread or archive",
    description: "Marks a thread read or unread, or archives it (out of the inbox). Only when the user asks.",
    inputSchema: z.object({ account: GID, id: GID, action: z.enum(["read", "unread", "archive"]) }),
    annotations: { title: "Mark an email thread", ...OUT, idempotentHint: true },
  }, ({ account, id, action }) => google(async () => {
    const change = action === "read" ? { remove: ["UNREAD"] } : action === "unread" ? { add: ["UNREAD"] } : { remove: ["INBOX"] };
    await modifyThread(me, account, id, change);
    return ok(`Marked ${action}.`, { account, id, action });
  }));

  tool("send_email", {
    title: "Send an email",
    description:
      "Sends plain-text email from a connected Google account. To reply, pass `thread_id` and the last message's " +
      "`messageId` as in_reply_to (and its references). Sends at once and can't be unsent: only when the user has " +
      "asked to send this exact message.",
    inputSchema: z.object({
      account: GID.describe("Google account id to send from"),
      to: z.string().min(3).max(5000).describe("Comma-separated addresses"),
      cc: z.string().max(5000).optional(),
      subject: z.string().max(500),
      body: z.string().max(200_000),
      thread_id: GID.optional(),
      in_reply_to: z.string().max(2000).optional(),
      references: z.string().max(8000).optional(),
      attachments: z.array(z.object({ name: z.string().min(1).max(300), mime: z.string().max(200).optional(), data: z.string().regex(/^[A-Za-z0-9+/]*={0,2}$/) }))
        .max(20).optional().describe("Files, base64; 18 MB in total"),
    }),
    annotations: { title: "Send an email", ...OUT },
  }, (a) => google(async () => {
    const account = (await googleAccounts(me)).find((g) => g.id === a.account);
    if (!account) return fail("Not sent: that Google account isn't connected.");
    const to = cleanRecipients(a.to, true);
    if (!to) return fail("Not sent: check the To addresses.");
    const cc = cleanRecipients(a.cc, false);
    if (cc === null) return fail("Not sent: check the Cc addresses.");
    const files = (a.attachments ?? []).map((f: { name: string; mime?: string; data: string }) => ({ name: f.name, mime: f.mime ?? "", data: f.data }));
    if (files.reduce((n: number, f: { data: string }) => n + (f.data.length * 3) / 4, 0) > 18 * 1024 * 1024) return fail("Not sent: attachments are limited to 18 MB in total.");
    if (!a.subject && !a.body.trim() && !files.length) return fail("Not sent: write something first.");
    const ids = (v?: string) => (v ? (oneLine(v).match(/<[^<>\s]{1,250}>/g) ?? []).slice(-30).join(" ") : "");
    const r = await send(me, account, { to, cc, subject: oneLine(a.subject), body: a.body, files, inReplyTo: ids(a.in_reply_to), references: ids(a.references) }, a.thread_id);
    return ok(`Sent from ${account.email}.`, r);
  }));

  tool("get_email_attachment", {
    title: "Download an email attachment",
    description: "One attachment's bytes, by the ids read_email_thread gives. Returned as file content.",
    inputSchema: z.object({ account: GID, message: GID, attachment: z.string().regex(/^[A-Za-z0-9_-]{1,2000}$/), name: z.string().max(200).optional() }),
    annotations: { title: "Download an email attachment", ...READ, openWorldHint: true },
  }, ({ account, message, attachment: att, name }) => google(async () => {
    const bytes = await attachment(me, account, message, att);
    const res = { uri: `corkboard://email/${account}/${message}/${encodeURIComponent(name ?? "attachment")}`, mimeType: "application/octet-stream", blob: bytes.toString("base64") };
    return { ...ok(`Attachment, ${bytes.length} bytes.`, { name, size: bytes.length }), content: [{ type: "text", text: `Attachment ${name ?? ""}, ${bytes.length} bytes.` }, { type: "resource", resource: res }] };
  }));

  tool("list_calendar_events", {
    title: "List calendar events",
    description: `Events from every connected Google calendar between from and to (ISO dates or times, at most 62 days apart), and the calendars themselves. ${DATA_NOTICE}`,
    inputSchema: z.object({ from: z.string().max(40), to: z.string().max(40) }),
    annotations: { title: "List calendar events", ...READ, openWorldHint: true },
  }, ({ from, to }) => google(async () => {
    const a = Date.parse(from), b = Date.parse(to);
    if (Number.isNaN(a) || Number.isNaN(b) || b <= a || b - a > 62 * 86_400_000) return fail("Give from and to, at most 62 days apart.");
    const r = await listEvents(me, new Date(a).toISOString(), new Date(b).toISOString());
    return ok(`${r.events.length} events. ${DATA_NOTICE}`, r);
  }));

  tool("create_calendar_event", {
    title: "Add a calendar event",
    description:
      "Adds an event to a connected Google calendar. Timed: start and end as ISO date-times. All-day: all_day true " +
      "and YYYY-MM-DD dates. Attendees are invited by Google. Only when the user asks.",
    inputSchema: z.object({
      account: GID.describe("Google account id from list_google_accounts"),
      calendar: z.string().max(300).optional().describe("Calendar id; default primary"),
      title: z.string().min(1).max(500),
      start: z.string().max(40),
      end: z.string().max(40),
      all_day: z.boolean().default(false),
      location: z.string().max(500).optional(),
      attendees: z.array(z.string().max(254)).max(50).optional(),
    }),
    annotations: { title: "Add a calendar event", ...OUT },
  }, (a) => google(async () => {
    const input = cleanNewEvent({ googleAccountId: a.account, calendarId: a.calendar, title: a.title, start: a.start, end: a.end, allDay: a.all_day, location: a.location, attendees: a.attendees });
    if (!input) return fail("Not added: an event needs a title, an account and a start before its end.");
    return ok("Added.", { event: await createEvent(me, input) });
  }));

  // ---------- routines & sessions ----------
  tool("list_sessions", {
    title: "List Claude Code sessions",
    description: "Claude Code sessions started on the boards' tasks, newest first, with each task's GitHub status. `refresh` re-reads GitHub first.",
    inputSchema: z.object({ refresh: z.boolean().default(false) }),
    annotations: { title: "List sessions", ...READ, openWorldHint: true },
  }, ({ refresh }) => guarded(async () => {
    if (refresh) {
      const key = `sessions-refresh:${me}`;
      if (!allowed(key, 6)) return fail("Refreshed a lot just now. Try again in a minute.");
      hit(key, 60_000);
      await refreshSessions(me);
    }
    return ok("Sessions.", { sessions: await listSessions(me) });
  }));

  tool("list_routines", {
    title: "List board routines",
    description: "Each board with its routine: the repo and fire URL that start_task_session uses (never the token).",
    inputSchema: z.object({}),
    annotations: { title: "List routines", ...READ },
  }, () => guarded(async () => ok("Routines.", { routines: await listRoutines(me) })));

  tool("set_routine", {
    title: "Set a board's routine",
    description:
      "Sets the Claude Code routine a board's tasks start sessions with: repo (owner/repo), fire_url " +
      "(https://api.anthropic.com/v1/claude_code/routines/<id>/fire) and its token. Leave token out to keep the stored one. Only when the user asks.",
    inputSchema: z.object({ board: BOARD_ID, repo: z.string().max(200), fire_url: z.string().max(500), token: z.string().max(500).optional() }),
    annotations: { title: "Set a routine", ...W, idempotentHint: true },
  }, ({ board, repo, fire_url, token }) => guarded(async () => {
    const r = await setRoutine(me, board, { repo, fireUrl: fire_url, token });
    if (r === "not-found") return fail(`No board with id ${board}.`);
    if (r === "no-secrets") return fail("This server can't store tokens (SECRETS_KEY isn't set).");
    if (r !== "ok") return fail(`Not set: ${r.error}`);
    return ok("Routine set.", { board, repo });
  }));

  tool("delete_routine", {
    title: "Remove a board's routine",
    description: "Removes a board's routine and its stored token. Only when the user asks.",
    inputSchema: z.object({ board: BOARD_ID }),
    annotations: { title: "Remove a routine", ...DESTRUCTIVE },
  }, ({ board }) => guarded(async () =>
    (await deleteRoutine(me, board)) ? ok("Routine removed.", { board }) : fail(`No routine on board ${board}.`)));

}
