const limit = 1024 * 1024;
const formats = ['audio/webm;codecs=opus', 'audio/mp4', 'audio/ogg;codecs=opus'];

export function dictation(
  mic: HTMLButtonElement,
  draft: HTMLTextAreaElement,
  api: URL,
  enabled: boolean,
  status: (text: string) => void,
) {
  let recorder: MediaRecorder | undefined;
  let waiting = false;
  let running = false;
  const pageEvents = new AbortController();
  let lifetime = new AbortController();
  let recordingStream: MediaStream | undefined;
  let timer: ReturnType<typeof setTimeout>;
  const policy = (
    document as Document & { featurePolicy?: { allowsFeature(name: string): boolean } }
  ).featurePolicy;
  const available =
    enabled &&
    (policy?.allowsFeature('microphone') ?? true) &&
    !!navigator.mediaDevices?.getUserMedia &&
    typeof MediaRecorder !== 'undefined';
  const refresh = () => {
    const active = recorder?.state === 'recording';
    mic.disabled = lifetime.signal.aborted || running || waiting;
    mic.title = active ? 'Остановить запись' : 'Диктовать';
    mic.setAttribute('aria-label', mic.title);
    mic.setAttribute('aria-pressed', String(!!active));
  };
  mic.hidden = !available;
  if (!available) return { busy: (_: boolean) => {}, dispose: () => {} };
  const reset = () => {
    lifetime.abort();
    clearTimeout(timer);
    recordingStream?.getTracks().forEach((track) => track.stop());
    recordingStream = undefined;
    if (recorder?.state === 'recording') recorder.stop();
    recorder = undefined;
    waiting = false;
    refresh();
  };
  window.addEventListener('pagehide', reset, { signal: pageEvents.signal });
  window.addEventListener(
    'pageshow',
    () => {
      if (lifetime.signal.aborted) {
        lifetime = new AbortController();
        refresh();
      }
    },
    { signal: pageEvents.signal },
  );
  mic.onclick = async () => {
    if (recorder?.state === 'recording') {
      recorder.stop();
      return;
    }
    const { signal } = lifetime;
    if (signal.aborted || running || waiting) return;
    waiting = true;
    refresh();
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      if (signal.aborted || running) {
        stream.getTracks().forEach((track) => track.stop());
        return;
      }
      recordingStream = stream;
      const mimeType = formats.find((type) => MediaRecorder.isTypeSupported(type));
      const current = new MediaRecorder(stream, mimeType ? { mimeType } : undefined);
      recorder = current;
      const chunks: Blob[] = [];
      let size = 0;
      current.ondataavailable = ({ data }) => {
        size += data.size;
        if (size <= limit && data.size) chunks.push(data);
        if (size > limit && current.state === 'recording') current.stop();
      };
      current.onerror = () => {
        if (signal.aborted) return;
        stream.getTracks().forEach((track) => track.stop());
        status('Микрофон недоступен');
      };
      current.onstop = async () => {
        if (signal.aborted) return;
        clearTimeout(timer);
        stream.getTracks().forEach((track) => track.stop());
        recordingStream = undefined;
        waiting = true;
        refresh();
        try {
          if (!size || size > limit) throw Error();
          status('Распознаю запись…');
          const audio = new Blob(chunks, {
            type: (current.mimeType || chunks[0]?.type || '').split(';')[0],
          });
          const response = await fetch(new URL('voice', api), {
            method: 'POST',
            body: audio,
            credentials: 'omit',
            referrerPolicy: 'no-referrer',
            signal: AbortSignal.any([signal, AbortSignal.timeout(60000)]),
          });
          if (!response.ok) throw Error();
          const { text } = await response.json();
          if (signal.aborted) return;
          if (typeof text !== 'string' || !text.trim()) throw Error();
          draft.value = [draft.value.trim(), text.trim()]
            .filter(Boolean)
            .join(' ')
            .slice(0, draft.maxLength);
          draft.dispatchEvent(new Event('input'));
          status('Диктовка добавлена в черновик');
          draft.focus();
        } catch {
          if (!signal.aborted) status('Не удалось распознать запись');
        } finally {
          if (!signal.aborted) {
            waiting = false;
            refresh();
          }
        }
      };
      current.start(250);
      timer = setTimeout(() => {
        if (current.state === 'recording') current.stop();
      }, 25000);
      status('Слушаю…');
    } catch {
      if (!signal.aborted) {
        recordingStream?.getTracks().forEach((track) => track.stop());
        status('Микрофон недоступен');
      }
    } finally {
      if (!signal.aborted) {
        waiting = false;
        refresh();
      }
    }
  };
  return {
    busy: (value: boolean) => {
      running = value;
      if (running && recorder?.state === 'recording') recorder.stop();
      refresh();
    },
    dispose: () => {
      pageEvents.abort();
      reset();
    },
  };
}
