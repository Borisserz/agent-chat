/** Position helpers for the history-row context menu. */

export type MenuPoint = { x: number; y: number };

/** Keep the menu inside the viewport with a small margin. */
export function clampMenuPoint(
  point: MenuPoint,
  size: { width: number; height: number },
  viewport: { width: number; height: number },
  margin = 8,
): MenuPoint {
  const maxX = Math.max(margin, viewport.width - size.width - margin);
  const maxY = Math.max(margin, viewport.height - size.height - margin);
  return {
    x: Math.min(Math.max(margin, point.x), maxX),
    y: Math.min(Math.max(margin, point.y), maxY),
  };
}
