import "@fontsource/jetbrains-mono/latin-400.css";
import "@fontsource/jetbrains-mono/latin-ext-400.css";
import "@fontsource/jetbrains-mono/vietnamese-400.css";
import { open } from "@tauri-apps/plugin-dialog";
import { keyId } from "./keymap";
import { PdfView } from "./pdf/view";
import { toast } from "./toast";

let view: PdfView | null = null;

async function openPath(path: string) {
  try {
    const next = await PdfView.open(path, toast);
    view?.close();
    view = next;
    view.mount(document.body);
  } catch (error) {
    toast(String(error));
  }
}

async function openDialog() {
  const path = await open({ filters: [{ name: "PDF", extensions: ["pdf"] }] });
  if (path) await openPath(path);
}

addEventListener("keydown", (e) => {
  const id = keyId(e);
  if (id === "Ctrl+KeyO") void openDialog();
  else if (id !== "Ctrl+KeyA") return;
  e.preventDefault();
});

addEventListener("copy", (e) => {
  const text = view?.selectedText();
  if (text == null) return;
  e.clipboardData!.setData("text/plain", text);
  e.preventDefault();
});

// While dragging, a layer under the words catches the pointer so the selection does not jump around.
addEventListener("mousedown", (e) => (e.target as Element).closest(".text")?.classList.add("selecting"));
addEventListener("mouseup", () => {
  for (const layer of document.querySelectorAll(".text.selecting")) layer.classList.remove("selecting");
});
addEventListener("contextmenu", (e) => e.preventDefault());

// Moving to a screen with another scale factor changes the needed bitmap size.
function watchPixelRatio() {
  matchMedia(`(resolution: ${devicePixelRatio}dppx)`).addEventListener("change", () => {
    view?.relayout();
    watchPixelRatio();
  }, { once: true });
}
watchPixelRatio();

if (import.meta.env.DEV) Object.assign(window, { openPath });
