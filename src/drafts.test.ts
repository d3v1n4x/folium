import { beforeEach, expect, it, vi } from "vitest";
import { hideDraft, readDraft, rowOf, writeDraft } from "./drafts";

/** The table `drafts`. */
let rows: Map<number, string>;
let last: number;
vi.mock("@tauri-apps/api/core", () => ({
  invoke: async (command: string, { id, changes }: { id: number | null; changes: string }) => {
    if (command === "load_draft") return rows.get(id!);
    if (command === "delete_draft") return void rows.delete(id!);
    const row = id !== null && rows.has(id) ? id : ++last;
    rows.set(row, changes);
    return row;
  },
}));
beforeEach(() => {
  rows = new Map();
  last = 0;
});

const view = (secret: boolean, changes: string) => ({ secret, draft: async () => changes });

it("keeps the changes of a tab in one row of the database", async () => {
  const draft = await writeDraft(view(false, "a"), "x.pdf");
  expect(await writeDraft(view(false, "b"), "x.pdf", draft)).toBe(draft);
  expect([...rows.values()]).toEqual(["b"]);
  expect(await readDraft(draft)).toBe("b");
});

it("never writes those of a PDF with a password, and deletes what was written before it had one", async () => {
  const before = await writeDraft(view(false, "note"), "x.pdf");
  const draft = await writeDraft(view(true, "note, password"), "x.pdf", before);
  expect([rows.size, rowOf(draft), await readDraft(draft)]).toEqual([0, null, "note, password"]);

  // It gets a password while the changes are collected.
  const late = { secret: false, draft: async () => ((late.secret = true), "late") };
  expect([await writeDraft(late, "x.pdf"), rows.size]).toEqual(["late", 0]);

  // Once it has none any more they are written again, in a new row.
  expect(rowOf(await writeDraft(view(false, "note"), "x.pdf", draft))).toBe(2);
});

it("moves the changes of a sleeping tab out of the database", async () => {
  const draft = await writeDraft(view(false, "note"), "x.pdf");
  expect([await hideDraft(draft), rows.size]).toEqual(["note", 0]);
  expect(await hideDraft("in memory")).toBe("in memory");
});
