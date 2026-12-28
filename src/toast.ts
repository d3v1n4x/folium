let el: HTMLDivElement | undefined;
let timer = 0;

export function toast(message: string) {
  el?.remove();
  el = document.createElement("div");
  el.className = "toast";
  el.textContent = message;
  document.body.append(el);
  clearTimeout(timer);
  timer = window.setTimeout(() => el?.remove(), 4000);
}
