/** Pure scroll state & smooth damped follower helpers for chat transcript. */

type ScrollMetrics = {
  scrollHeight: number;
  scrollTop: number;
  clientHeight: number;
};

const REENGAGE_GAP_PX = 24;
const UPWARD_DELTA_PX = 2;

export function computeScrollGap(m: ScrollMetrics): number {
  return Math.max(0, m.scrollHeight - m.scrollTop - m.clientHeight);
}

export function nextStickOnWheel(deltaY: number, prevStick: boolean): boolean {
  if (deltaY < 0) return false;
  return prevStick;
}

/** True when a nested scroll container still has room to scroll in deltaY's direction. */
export function canConsumeWheelScroll(
  metrics: ScrollMetrics,
  deltaY: number,
): boolean {
  if (deltaY === 0 || metrics.scrollHeight <= metrics.clientHeight + 1) return false;
  if (deltaY < 0) return metrics.scrollTop > 0;
  return computeScrollGap(metrics) > 1;
}

export function nextStickOnScroll(
  prevStick: boolean,
  metrics: ScrollMetrics,
  prevScrollTop: number,
): { stick: boolean; scrollTop: number } {
  const gap = computeScrollGap(metrics);
  if (metrics.scrollTop < prevScrollTop - UPWARD_DELTA_PX && gap > 2) {
    return { stick: false, scrollTop: metrics.scrollTop };
  }
  if (!prevStick) {
    return {
      stick: gap <= REENGAGE_GAP_PX,
      scrollTop: metrics.scrollTop,
    };
  }
  return { stick: true, scrollTop: metrics.scrollTop };
}

/** Park a streaming table header above the composer.
 * Only moves the scroll when the header sits lower than that line.
 * Rows added under it must not drag the header up the thread. */
function nextScrollTopForTableHeader(
  scrollTop: number,
  headerTopInView: number,
  viewHeight: number,
  bottomPad: number,
): number {
  const limit = Math.max(48, viewHeight - Math.max(0, bottomPad));
  if (headerTopInView <= limit) return scrollTop;
  return scrollTop + (headerTopInView - limit);
}

/** When a message contains a table header on screen, keep the scroll offset
 * anchored to the header; otherwise pin to the bottom of the thread. */
export function scrollTopAfterMessageGrowth(args: {
  scrollTop: number;
  scrollHeight: number;
  clientHeight: number;
  bottomPad: number;
  headerTopInView: number | null;
}): number {
  if (args.headerTopInView == null) {
    return Math.max(0, args.scrollHeight - args.clientHeight);
  }
  return nextScrollTopForTableHeader(
    args.scrollTop,
    args.headerTopInView,
    args.clientHeight,
    args.bottomPad,
  );
}

export function stepSmoothScroll(
  currentTop: number,
  targetTop: number,
  dtMs: number,
): number {
  const diff = targetTop - currentTop;
  if (Math.abs(diff) <= 1) return targetTop;
  const dt = Math.min(50, Math.max(4, dtMs));
  const alpha = 1 - Math.exp(-dt / 85);
  const rawStep = diff * alpha;
  const minStep = Math.sign(diff) * Math.min(Math.abs(diff), 0.75);
  const step = Math.abs(rawStep) < Math.abs(minStep) ? minStep : rawStep;
  const next = currentTop + step;
  return diff > 0 ? Math.min(targetTop, next) : Math.max(targetTop, next);
}
