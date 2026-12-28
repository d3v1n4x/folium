const CELL = 14;
const FRAME_MS = 60;
const GLYPHS = "アイウエオカキクケコサシスセソタチツテトナニヌネノハヒフヘホマミムメモヤユヨラリルレロワン0123456789";

/** Matrix digital rain filling the window; no timers or frames run once it is stopped or hidden. */
export function rain(parent: HTMLElement): () => void {
  const canvas = document.createElement("canvas");
  canvas.className = "rain";
  parent.append(canvas);
  const g = canvas.getContext("2d")!;
  let drops: number[] = [];
  let frame = 0;
  let last = 0;

  const size = () => {
    canvas.width = innerWidth;
    canvas.height = innerHeight;
    drops = Array.from({ length: Math.ceil(innerWidth / CELL) }, () => Math.floor((Math.random() * innerHeight) / CELL));
  };

  const draw = (time: number) => {
    frame = requestAnimationFrame(draw);
    if (time - last < FRAME_MS) return;
    last = time;
    const style = getComputedStyle(document.documentElement);
    g.globalAlpha = 0.12;
    g.fillStyle = style.getPropertyValue("--bg");
    g.fillRect(0, 0, canvas.width, canvas.height);
    g.globalAlpha = 1;
    g.fillStyle = style.getPropertyValue("--fg");
    g.font = `${CELL}px "JetBrains Mono", monospace`;
    drops.forEach((row, column) => {
      g.fillText(GLYPHS[Math.floor(Math.random() * GLYPHS.length)], column * CELL, row * CELL);
      drops[column] = row * CELL > canvas.height && Math.random() > 0.975 ? 0 : row + 1;
    });
  };

  const run = () => {
    cancelAnimationFrame(frame);
    if (!document.hidden) frame = requestAnimationFrame(draw);
  };
  size();
  run();
  addEventListener("resize", size);
  document.addEventListener("visibilitychange", run);

  return () => {
    cancelAnimationFrame(frame);
    removeEventListener("resize", size);
    document.removeEventListener("visibilitychange", run);
    canvas.remove();
  };
}
