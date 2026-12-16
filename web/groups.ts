import type { Control, Step } from './actions';
import type { Target } from './controls';

const itemLabel = (item: Control) => item.name.replace(/^[^:]+:\s+/, '');

// A group is a frozen set of unpressed, non-submit buttons from this observation.
export function selectionGroups(targets: ReadonlyMap<number, Target>) {
  const groups = new Map<string, Control[]>();
  for (const { group, node } of targets.values()) {
    if (!group || group.length > 100) continue;
    const items = groups.get(group) ?? [];
    items.push(node);
    groups.set(group, items);
  }
  return [...groups].map(([name, items], index) => ({ id: 201 + index, name, items }));
}

export type Groups = ReturnType<typeof selectionGroups>;

export function describePage(controls: readonly Control[], groups: Groups) {
  if (!groups.length) return `Available controls: ${JSON.stringify(controls)}`;
  const members = new Set(groups.flatMap((g) => g.items));
  const labels = new Map(controls.filter((c) => !members.has(c)).map((c) => [c.name, c.id]));
  const ordinary = controls
    .filter((c) => !members.has(c))
    .map((c) => {
      const text = itemLabel(c);
      const name =
        text !== c.name && labels.has(text) ? c.name.replace(text, `#${labels.get(text)}`) : c.name;
      const state = c.options ?? c.checked;
      return state === undefined ? [c.id, c.role, name] : [c.id, c.role, name, state];
    });
  const actions = groups.map(({ id, name, items }) => [id, name, items.map(itemLabel)]);
  return `Controls [id,role,name,optional state]: ${JSON.stringify(ordinary)}. For a category or all visible items, call act with ONE group id and no value. For a specific item set value to its exact name. Do not mix groups. Group actions [id,action,items]: ${JSON.stringify(actions)}`;
}

export function expandSelection(groups: Groups, steps: Step[]) {
  const group = groups.find((g) => steps.some((s) => s.id === g.id));
  if (!group) return steps;
  const value = steps[0]?.value;
  if (steps.length !== 1 || value === false) throw Error('Выберите одно групповое действие.');
  const items =
    typeof value === 'string'
      ? group.items.filter((item) => itemLabel(item) === value)
      : group.items;
  if (typeof value === 'string' && items.length !== 1)
    throw Error('Уточните, какой вариант выбрать.');
  return items.map(({ id }) => ({ id, value: true }));
}

export function validateSteps(targets: ReadonlyMap<number, Target>, steps: Step[]) {
  if (
    new Set(steps.map((s) => s.id)).size !== steps.length ||
    steps.some(({ id, value }, i) => {
      const t = targets.get(id);
      if (!t) return true;
      if (t.group) return value !== true && value !== null;
      if (t.node.role === 'text') return typeof value !== 'string';
      if (t.node.role === 'check') return typeof value !== 'boolean';
      if (t.node.role === 'select')
        return typeof value !== 'string' || !t.node.options?.includes(value);
      return value !== null || i !== steps.length - 1;
    })
  )
    throw Error('Действие не подходит для выбранного поля.');
  return steps.map((step) => (targets.get(step.id)?.group ? { id: step.id, value: true } : step));
}
