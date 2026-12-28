const el = document.createElement("div");
el.className = "address";

/** Shows the whole address of the hovered external link; nothing hides it. */
export function showAddress(url?: string | null) {
  if (!url) return el.remove();
  el.textContent = url;
  if (!el.isConnected) document.body.append(el);
}
