export type Mode = 'do' | 'show' | 'explain';
export type Role = 'text' | 'check' | 'select' | 'link' | 'button';
export type Value = string | boolean | null;
export type Control = Readonly<{
  id: number;
  role: Role;
  name: string;
  checked?: boolean;
  options?: readonly string[];
}>;
export type Step = Readonly<{ id: number; value: Value }>;
export type Task = Readonly<{ goal: string; mode: Mode; task: string; done: readonly string[] }>;
export type InterruptedCall = {
  toolCallId: string;
  toolName: string;
  input: unknown;
  remaining: number;
};

export type Settings = Readonly<{
  agent?: string;
  vision?: boolean;
  context?: number;
  voice?: boolean;
  requestBytes: number;
  taskBudget?: number;
  agentOutput?: number;
  name: string;
  analytics: boolean;
  rybbit?: string;
  steps: number;
  confirm: boolean;
}>;

type Facts = Readonly<{
  role: Role;
  mode: Mode;
  initial: Value;
  value: Value;
  confirm: boolean;
  submit: boolean;
}>;

export function actionFor({ role, mode, initial, value, confirm, submit }: Facts) {
  if (mode === 'explain') return 'skip';
  if (value !== null && initial === value) return 'skip';
  if (mode === 'show') return 'guide';
  if (role === 'text' && initial !== '') return 'confirm';
  if ((role === 'link' || role === 'button') && (submit || confirm)) return 'confirm';
  return 'apply';
}

export function promptFor({ name, role }: Control, value: Value, guide: boolean) {
  if (guide) {
    const label = typeof value === 'boolean' ? (value ? 'Включить' : 'Выключить') : value;
    return `Ваш шаг: ${name}${label != null ? ' → ' + label : ''}`;
  }
  if (role !== 'text') return `Нажать «${name}»?`;
  return value ? `Заменить содержимое поля «${name}» на «${value}»?` : `Очистить поле «${name}»?`;
}

export function eventSource({ issued, trusted }: { issued: boolean; trusted: boolean }) {
  if (issued) return null;
  return trusted ? 'human' : 'unknown';
}

export function outcome({ clicked, checks }: { clicked: boolean; checks: readonly boolean[] }) {
  if (clicked) return 'unknown';
  return checks.length && checks.every(Boolean) ? 'verified' : 'failed';
}

export const isMode = (mode: unknown): mode is Mode =>
  mode === 'do' || mode === 'show' || mode === 'explain';

export function resume(raw: string | null, now: number, thread: string | null) {
  if (!raw) return null;
  try {
    const data: unknown = JSON.parse(raw);
    if (
      !record(data) ||
      !thread ||
      data.thread !== thread ||
      typeof data.expires !== 'number' ||
      data.expires <= now ||
      data.expires > now + 45000
    )
      return null;
    const { task, goal, mode, done } = data;
    if (
      typeof task !== 'string' ||
      typeof goal !== 'string' ||
      !isMode(mode) ||
      !Array.isArray(done) ||
      !done.length ||
      done.length > 30 ||
      !done.every((x) => typeof x === 'string')
    )
      return null;
    const call = data.call;
    if (
      call !== undefined &&
      (!record(call) ||
        typeof call.toolCallId !== 'string' ||
        typeof call.toolName !== 'string' ||
        typeof call.remaining !== 'number' ||
        !Number.isInteger(call.remaining) ||
        call.remaining < 0 ||
        call.remaining > 30)
    )
      return null;
    return { initial: { task, goal, mode, done }, call: call as InterruptedCall | undefined };
  } catch {
    return null;
  }
}

export function record(data: unknown): data is Record<string, unknown> {
  return typeof data === 'object' && data !== null && !Array.isArray(data);
}
