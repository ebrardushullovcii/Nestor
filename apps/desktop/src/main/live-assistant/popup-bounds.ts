import { screen, type Rectangle } from "electron";

export function liveBounds(saved: Rectangle | null): Rectangle {
  if (
    saved &&
    screen
      .getAllDisplays()
      .some(
        ({ workArea: a }) =>
          saved.x + saved.width > a.x + 60 &&
          saved.x < a.x + a.width - 60 &&
          saved.y >= a.y &&
          saved.y < a.y + a.height - 40,
      )
  )
    return saved;
  const area = screen.getPrimaryDisplay().workArea;
  return {
    width: 420,
    height: 560,
    x: area.x + area.width - 444,
    y: area.y + 24,
  };
}

/** Place new references beside the answer window, cascading on smaller displays. */
export function pinBounds(live: Rectangle, count: number): Rectangle {
  const area = screen.getDisplayNearestPoint(
    screen.getCursorScreenPoint(),
  ).workArea;
  const width = Math.min(380, area.width),
    height = Math.min(360, area.height);
  const offset = (count % 8) * 28;
  const left = live.x - width - 12;
  const start =
    left >= area.x && left + width <= area.x + area.width ? left : area.x + 20;
  return {
    width,
    height,
    x: Math.max(
      area.x,
      Math.min(
        area.x + area.width - width,
        start + (start === left ? -offset : offset),
      ),
    ),
    y: Math.min(area.y + area.height - height, area.y + 24 + offset),
  };
}
