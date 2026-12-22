/** Pure buffered character-reveal pacer for smooth SSE streaming UI. */

export type StreamPacerState = {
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
  let timer: number | null = null;
  let done = false;
  let sawChunk = false;

  const paint = (force = false) => {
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

  const clearTimer = () => {
    if (timer !== null) {
      window.clearInterval(timer);
      timer = null;
    }
  };

  const startTimer = () => {
    if (timer !== null) return;
    timer = window.setInterval(() => {
      paint(false);
      if (done && shown >= reply.length) {
        clearTimer();
      }
    }, tickMs);
  };

  return {
    push(chunk: string) {
      if (!sawChunk) {
        reply = "";
        shown = 0;
        sawChunk = true;
      }
      reply += chunk;
      startTimer();
      if (shown === 0) paint(false);
    },
    getReply() {
      return reply;
    },
    drain(maxMs = 700) {
      done = true;
      clearTimer();
      return new Promise<void>((resolve) => {
        const started = Date.now();
        const step = () => {
          paint(false);
          if (shown >= reply.length || Date.now() - started > maxMs) {
            paint(true);
            resolve();
            return;
          }
          window.setTimeout(step, tickMs);
        };
        step();
      });
    },
    stop(flush: boolean) {
      done = true;
      if (flush) paint(true);
      clearTimer();
    },
  };
}
