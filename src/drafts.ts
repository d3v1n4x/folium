import { invoke } from "@tauri-apps/api/core";
import type { Viewer } from "./viewer";

/**
 * The unsaved changes of a tab that sleeps: the number of a row in the database or, for a PDF with a password, the
 * changes themselves, which stay in memory.
 */
export type Draft = number | string;

/** The row of the database, when there is one. */
export const rowOf = (draft: Draft | null | undefined) => (typeof draft === "number" ? draft : null);

export const deleteRow = (id: number) => invoke("delete_draft", { id });

export const readDraft = (draft: Draft): Promise<string> =>
  typeof draft === "string" ? Promise.resolve(draft) : invoke<string>("load_draft", { id: draft });

/** Keeps the changes of a view, in place of those kept as `old`; rejects when that fails. */
export async function writeDraft(view: Pick<Viewer, "draft" | "secret">, path: string, old?: Draft | null): Promise<Draft> {
  const secret = view.secret;
  const changes = await view.draft();
  if (!secret && !view.secret) return invoke<number>("save_draft", { id: rowOf(old), path, changes });
  const row = rowOf(old);
  if (row !== null) await deleteRow(row);
  return changes;
}

/** Takes changes out of the database, for a file that got a password while its tab slept. */
export async function hideDraft(draft: Draft): Promise<Draft> {
  const changes = await readDraft(draft);
  const row = rowOf(draft);
  if (row !== null) await deleteRow(row);
  return changes;
}
