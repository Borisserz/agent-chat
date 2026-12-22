/** Pure buffered character-reveal pacer for smooth SSE streaming UI. */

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

export function createStreamPacer({
  initialText = "",
  tickMs = 36,
  baseChars = 7,
  onTick,
}: Options) {
  let reply = initialText;
  let shown = initialText.length;
  let replayFloor = initialText.length;
  let intervalTimer: ReturnType<typeof setInterval> | null = null;
  let drainTimer: ReturnType<typeof setTimeout> | null = null;
  let drainResolve: (() => void) | null = null;
  let done = false;
  let stopped = false;
  let sawChunk = false;

  const paint = (force = false) => {
    if (stopped) return;
    if (!force && shown >= reply.length) return;
    const backlog = reply.length - shown;
    const step = force
      ? backlog
      : Math.max(baseChars, backlog > 280 ? Math.ceil(backlog / 10) : baseChars);
    shown = Math.min(reply.length, shown + step);
    onTick({
      text: reply.slice(0, shown),
      pending: shown === 0,
      streaming: !done || shown < reply.length,
    });
  };

  const clearTimers = () => {
    if (intervalTimer !== null) {
      globalThis.clearInterval(intervalTimer);
      intervalTimer = null;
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
  };

  const startTimer = () => {
    if (stopped || intervalTimer !== null) return;
    intervalTimer = globalThis.setInterval(() => {
      paint(false);
      if (done && shown >= reply.length) {
        clearTimers();
      }
    }, tickMs);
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
          startTimer();
          return;
        }
        replayFloor = 0;
      }

      startTimer();
      if (shown === 0) paint(false);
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
      if (intervalTimer !== null) {
        globalThis.clearInterval(intervalTimer);
        intervalTimer = null;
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
          paint(false);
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
