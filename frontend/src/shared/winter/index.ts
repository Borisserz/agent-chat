/** Public barrel for the shared winter ambiance components and hooks. */

import {
  Suspense,
  createElement,
  lazy,
  type ComponentType,
  type ReactElement,
} from "react";
import type { WinterGarlandProps } from "./WinterGarland";
import type { WinterSnowCanvasProps } from "./WinterSnowCanvas";
import { useWinter } from "./useWinter";

export {
  SNOW_BURST_EVENT,
  dispatchSnowBurst,
  type SnowBurstDetail,
} from "./snowEngine";
export { useWinter } from "./useWinter";
export type { WinterGarlandProps } from "./WinterGarland";
export type { WinterSnowCanvasProps } from "./WinterSnowCanvas";

const LazyWinterGarland = lazy(() =>
  import("./WinterGarland").then((m) => ({ default: m.WinterGarland })),
);
const LazyWinterSnowCanvas = lazy<ComponentType<WinterSnowCanvasProps>>(() =>
  import("./WinterSnowCanvas").then((m) => ({ default: m.WinterSnowCanvas })),
);
const LazyWinterSnowman = lazy(() =>
  import("./WinterSnowman").then((m) => ({ default: m.WinterSnowman })),
);

export function WinterGarland(props: WinterGarlandProps): ReactElement | null {
  const { winter } = useWinter();
  if (!winter.enabled || !winter.garland) return null;
  return createElement(
    Suspense,
    { fallback: null },
    createElement(LazyWinterGarland, props),
  );
}

export function WinterSnowCanvas(
  props: WinterSnowCanvasProps = {},
): ReactElement | null {
  const { winter } = useWinter();
  if (!winter.enabled) return null;
  return createElement(
    Suspense,
    { fallback: null },
    createElement(LazyWinterSnowCanvas, props),
  );
}

export function WinterSnowman(props: {
  variant: "hero" | "corner";
  busy?: boolean;
  messageCount?: number;
}): ReactElement | null {
  const { winter } = useWinter();
  if (!winter.enabled || !winter.snowman) return null;
  return createElement(
    Suspense,
    { fallback: null },
    createElement(LazyWinterSnowman, props),
  );
}
