import { resume, type Task, type InterruptedCall } from './actions';
import type { storage } from './api';

type Run = {
  controller: AbortController;
  call?: InterruptedCall;
  pending?: Task;
  navigation?: AbortSignal;
};

export function continuation(
  current: () => Run | null,
  reset: () => void,
  session: ReturnType<typeof storage>,
  signal?: AbortSignal,
) {
  window.navigation?.addEventListener(
    'navigate',
    (e) => {
      const active = current();
      if (!active?.pending || e.destination.sameDocument) return;
      if (
        e.navigationType === 'reload' ||
        e.navigationType === 'traverse' ||
        new URL(e.destination.url).origin !== location.origin
      ) {
        delete active.pending;
        return;
      }
      active.navigation = e.signal;
    },
    { signal },
  );
  window.addEventListener(
    'pagehide',
    () => {
      const run = current();
      if (!run) return;
      run.controller.abort();
      reset();
      if (run.pending)
        session.set(
          ':resume',
          JSON.stringify({
            ...run.pending,
            call: run.call,
            thread: session.get(':thread'),
            expires: Date.now() + 45000,
          }),
        );
    },
    { signal },
  );
}

export function restoreContinuation(
  session: ReturnType<typeof storage>,
  agent: boolean,
  previous: import('./feed').Line[],
  start: (task: Task, call?: InterruptedCall) => void,
) {
  const saved = resume(session.get(':resume'), Date.now(), session.get(':thread'));
  session.remove(':resume');
  if (!saved || !!saved.call !== agent || !document.referrer.startsWith(location.origin + '/'))
    return previous;
  const index = previous
    .map((l) => (l.who === 'user' ? l.text : null))
    .lastIndexOf(saved.initial.goal);
  // Start after the caller has restored its conversation history.
  queueMicrotask(() => start(saved.initial, saved.call));
  return index < 0 ? [] : previous.slice(0, index);
}
