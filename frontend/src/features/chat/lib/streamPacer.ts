/** Pure buffered character-reveal pacer for smooth rAF-aligned SSE streaming UI. */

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

function isHighSurrogate(code: number): boolean {
  return code >= 0xd800 && code <= 0xdbff;
}

function snapToWordAndSurrogate(text: string, target: number, backlog: number): number {
  let end = Math.min(text.length, Math.max(0, target));
  if (end <= 0 || end >= text.length) return end;

  // Never split a UTF-16 surrogate pair
  if (isHighSurrogate(text.charCodeAt(end - 1))) {
    end = Math.min(text.length, end + 1);
  }

  // Gently snap forward to a word boundary when backlog is small
  if (backlog < 180 && end < text.length && !/\s/.test(text[end - 1])) {
    const lookahead = Math.min(text.length, end + 6);
    for (let i = end; i < lookahead; i += 1) {
      if (/\s/.test(text[i])) {
        end = i + 1;
        break;
      }
    }
  }

  if (end < text.length && isHighSurrogate(text.charCodeAt(end - 1))) {
    end = Math.min(text.length, end + 1);
  }
  return end;
}

export function createStreamPacer({
  initialText = "",
  tickMs = 36,
  baseChars = 7,
  onTick,
}: Options) {
  let reply = initialText;
  let shown = initialText.length;
  let replayFloor = initialText.length;
  let rafId: number | null = null;
  let timeoutId: ReturnType<typeof setTimeout> | null = null;
  let drainTimer: ReturnType<typeof setTimeout> | null = null;
  let drainResolve: (() => void) | null = null;
  let lastFrameTs = 0;
  let carry = 0;
  let done = false;
  let stopped = false;
  let sawChunk = false;

  const hasRaf = typeof globalThis.requestAnimationFrame === "function";

  const paint = (force = false, scale = 1) => {
    if (stopped) return;
    if (!force && shown >= reply.length) return;
    const backlog = reply.length - shown;
    if (force) {
      shown = reply.length;
    } else {
      const targetChars = Math.max(baseChars, Math.ceil(backlog * 0.14)) * scale + carry;
      const whole = Math.floor(targetChars);
      carry = targetChars - whole;
      if (whole <= 0) return;
      shown = snapToWordAndSurrogate(reply, shown + whole, backlog);
    }
    onTick({
      text: reply.slice(0, shown),
      pending: shown === 0,
      streaming: !done || shown < reply.length,
    });
  };

  const clearTimers = () => {
    if (rafId !== null && typeof globalThis.cancelAnimationFrame === "function") {
      globalThis.cancelAnimationFrame(rafId);
      rafId = null;
    }
    if (timeoutId !== null) {
      globalThis.clearTimeout(timeoutId);
      timeoutId = null;
    }
    if (drainTimer !== null) {
      globalThis.clearTimeout(drainTimer);
      drainTimer = null;
    }
    if (drainResolve !== null) {
      const resolve = drainResolve;
      drainResolve = null;
      resolve();
    }
    lastFrameTs = 0;
    carry = 0;
  };

  const scheduleNext = () => {
    if (stopped || (done && shown >= reply.length)) {
      clearTimers();
      return;
    }
    if (hasRaf) {
      if (rafId !== null) return;
      rafId = globalThis.requestAnimationFrame((ts) => {
        rafId = null;
        if (stopped) return;
        const dt = lastFrameTs > 0 ? Math.min(80, Math.max(4, ts - lastFrameTs)) : tickMs;
        lastFrameTs = ts;
        paint(false, dt / tickMs);
        scheduleNext();
      });
      return;
    }
    if (timeoutId !== null) return;
    timeoutId = globalThis.setTimeout(() => {
      timeoutId = null;
      paint(false, 1);
      scheduleNext();
    }, tickMs);
  };

  const startLoop = () => {
    if (stopped) return;
    if (rafId !== null || timeoutId !== null) return;
    lastFrameTs = 0;
    scheduleNext();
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
          // Keep already-rendered text intact while replaying previously shown prefix.
          shown = reply.length;
          return;
        }
        if (reply.startsWith(initialText)) {
          shown = replayFloor;
          replayFloor = 0;
          startLoop();
          return;
        }
        replayFloor = 0;
      }

      startLoop();
      if (shown === 0) paint(false, 1);
    },
    getReply() {
      return reply;
    },
    isStopped() {
      return stopped;
    },
    drain(maxMs = 700) {
      if (stopped) return Promise.resolve();
      done = true;
      if (replayFloor > 0) {
        replayFloor = 0;
      }
      if (rafId !== null && typeof globalThis.cancelAnimationFrame === "function") {
        globalThis.cancelAnimationFrame(rafId);
        rafId = null;
      }
      if (timeoutId !== null) {
        globalThis.clearTimeout(timeoutId);
        timeoutId = null;
      }
      return new Promise<void>((resolve) => {
        drainResolve = resolve;
        const started = Date.now();
        const step = () => {
          drainTimer = null;
          if (stopped) {
            if (drainResolve) {
              const r = drainResolve;
              drainResolve = null;
              r();
            }
            return;
          }
          paint(false, 1);
          if (shown >= reply.length || Date.now() - started > maxMs) {
            paint(true);
            if (drainResolve) {
              const r = drainResolve;
              drainResolve = null;
              r();
            }
            return;
          }
          drainTimer = globalThis.setTimeout(step, tickMs);
        };
        step();
      });
    },
    stop(flush: boolean) {
      done = true;
      if (flush && !stopped && shown < reply.length) {
        paint(true);
      }
      stopped = true;
      clearTimers();
    },
  };
}
