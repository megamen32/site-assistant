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
  let destroyed = false;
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
    mic.disabled = running || waiting;
    mic.title = active ? 'Остановить запись' : 'Диктовать';
    mic.setAttribute('aria-label', mic.title);
    mic.setAttribute('aria-pressed', String(!!active));
  };
  mic.hidden = !available;
  if (!available) return { busy: (_: boolean) => {}, dispose: () => {} };
  window.addEventListener('pagehide', () => {
    destroyed = true;
    clearTimeout(timer);
    recordingStream?.getTracks().forEach((track) => track.stop());
  });
  window.addEventListener('pageshow', () => {
    destroyed = false;
  });
  mic.onclick = async () => {
    if (recorder?.state === 'recording') {
      recorder.stop();
      return;
    }
    if (running || waiting) return;
    waiting = true;
    refresh();
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      recordingStream = stream;
      if (destroyed || running) {
        stream.getTracks().forEach((track) => track.stop());
        return;
      }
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
        stream.getTracks().forEach((track) => track.stop());
        status('Микрофон недоступен');
      };
      current.onstop = async () => {
        clearTimeout(timer);
        stream.getTracks().forEach((track) => track.stop());
        recordingStream = undefined;
        if (destroyed) return;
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
            signal: AbortSignal.timeout(60000),
          });
          if (!response.ok) throw Error();
          const { text } = await response.json();
          if (typeof text !== 'string' || !text.trim()) throw Error();
          draft.value = [draft.value.trim(), text.trim()]
            .filter(Boolean)
            .join(' ')
            .slice(0, draft.maxLength);
          draft.dispatchEvent(new Event('input'));
          status('Диктовка добавлена в черновик');
          draft.focus();
        } catch {
          status('Не удалось распознать запись');
        } finally {
          waiting = false;
          refresh();
        }
      };
      current.start(250);
      timer = setTimeout(() => {
        if (current.state === 'recording') current.stop();
      }, 25000);
      status('Слушаю…');
    } catch {
      recordingStream?.getTracks().forEach((track) => track.stop());
      status('Микрофон недоступен');
    } finally {
      waiting = false;
      refresh();
    }
  };
  return {
    busy: (value: boolean) => {
      running = value;
      if (running && recorder?.state === 'recording') recorder.stop();
      refresh();
    },
    dispose: () => {
      destroyed = true;
      clearTimeout(timer);
      recordingStream?.getTracks().forEach((track) => track.stop());
      recorder = undefined;
      waiting = false;
      refresh();
    },
  };
}
