/** Pure buffered character-reveal pacer (~30 FPS) for smooth SSE streaming UI. */

type StreamPacerState = {
  text: string;
  pending: boolean;
  streaming: boolean;
};

type Options = {
  initialText?: string;
  tickMs?: number;
  baseChars?: number;
  onTick: (state: StreamPacerState) => void;
};

const isHighSurrogate = (code: number) => code >= 0xd800 && code <= 0xdbff;

function avoidSurrogateSplit(text: string, end: number): number {
  if (end > 0 && end < text.length && isHighSurrogate(text.charCodeAt(end - 1))) {
    return Math.min(text.length, end + 1);
  }
  return end;
}

function snapRevealEnd(text: string, target: number, backlog: number): number {
  let end = avoidSurrogateSplit(text, Math.min(text.length, Math.max(0, target)));
  if (backlog < 180 && end > 0 && end < text.length && !/\s/.test(text[end - 1])) {
    const limit = Math.min(text.length, end + 6);
    for (let i = end; i < limit; i += 1) {
      if (/\s/.test(text[i])) {
        end = avoidSurrogateSplit(text, i + 1);
        break;
      }
    }
  }
  return end;
}

export function createStreamPacer({
  initialText = "",
  tickMs = 33,
  baseChars = 7,
  onTick,
}: Options) {
  let reply = initialText;
  let shown = initialText.length;
  let replayFloor = initialText.length;
  let rafId: number | null = null;
  let timerId: ReturnType<typeof setTimeout> | null = null;
  let drainDeadline = Infinity;
  let drainResolve: (() => void) | null = null;
  let lastEmitTs = 0;
  let carry = 0;
  let done = false;
  let stopped = false;
  let sawChunk = false;

  const hasRaf = typeof globalThis.requestAnimationFrame === "function";

  const clearScheduled = () => {
    if (rafId !== null && typeof globalThis.cancelAnimationFrame === "function") {
      globalThis.cancelAnimationFrame(rafId);
      rafId = null;
    }
    if (timerId !== null) {
      globalThis.clearTimeout(timerId);
      timerId = null;
    }
  };

  const settleDrain = () => {
    if (!drainResolve) return;
    const resolve = drainResolve;
    drainResolve = null;
    resolve();
  };

  const paint = (force: boolean, scale: number) => {
    if (stopped || (!force && shown >= reply.length)) return;
    const backlog = reply.length - shown;
    if (force) {
      shown = reply.length;
    } else {
      const target = Math.max(baseChars, Math.ceil(backlog * 0.14)) * scale + carry;
      const whole = Math.floor(target);
      carry = target - whole;
      if (whole <= 0) return;
      shown = snapRevealEnd(reply, shown + whole, backlog);
    }
    lastEmitTs = Date.now();
    onTick({
      text: reply.slice(0, shown),
      pending: shown === 0,
      streaming: !done || shown < reply.length,
    });
  };

  const tick = () => {
    if (stopped) {
      clearScheduled();
      settleDrain();
      return;
    }
    const now = Date.now();
    if (done && now >= drainDeadline) {
      paint(true, 1);
      clearScheduled();
      settleDrain();
      return;
    }
    const elapsed = lastEmitTs > 0 ? now - lastEmitTs : tickMs;
    if (elapsed >= tickMs) {
      paint(false, Math.min(80, elapsed) / tickMs);
    }
    if (done && shown >= reply.length) {
      clearScheduled();
      settleDrain();
      return;
    }
    if (shown < reply.length) {
      schedule();
    }
  };

  const schedule = () => {
    if (stopped || rafId !== null || timerId !== null) return;
    if (hasRaf && !done) {
      rafId = globalThis.requestAnimationFrame(() => {
        rafId = null;
        tick();
      });
      return;
    }
    const wait = lastEmitTs > 0 ? Math.max(1, tickMs - (Date.now() - lastEmitTs)) : tickMs;
    timerId = globalThis.setTimeout(() => {
      timerId = null;
      tick();
    }, wait);
  };

  return {
    push(chunk: string) {
      if (stopped) return;
      if (!sawChunk) {
        reply = "";
        shown = 0;
        sawChunk = true;
      }
      reply += chunk;

      if (replayFloor > 0) {
        if (initialText.startsWith(reply)) {
          shown = reply.length;
          return;
        }
        // Preserve at least the already-rendered length even if replay diverges.
        shown = Math.min(reply.length, replayFloor);
        replayFloor = 0;
        if (shown >= reply.length) return;
      }

      if (shown === 0) paint(false, 1);
      schedule();
    },
    getReply: () => reply,
    isStopped: () => stopped,
    drain(maxMs = 700) {
      if (stopped) return Promise.resolve();
      done = true;
      replayFloor = 0;
      clearScheduled();
      if (shown >= reply.length) return Promise.resolve();
      drainDeadline = Date.now() + maxMs;
      return new Promise<void>((resolve) => {
        drainResolve = resolve;
        tick();
      });
    },
    stop(flush: boolean) {
      done = true;
      if (flush && !stopped && shown < reply.length) {
        paint(true, 1);
      }
      stopped = true;
      clearScheduled();
      settleDrain();
    },
  };
}
