export function exampleReport() {
  const trace = Array.from({ length: 12 }, (_, i) => ({
    task: `example-${i}`,
    at: i,
    ms: 0,
    messages: 0,
    images: 0,
    tools: [],
    requested: [],
    outcome: i < 8 ? 'verified' : i < 10 ? 'failed' : null,
  }));
  const event = (author: string, kind: string, count: number) => ({
    author,
    kind,
    count,
    visits: count,
    screen: '',
    target: '',
  });
  const usage = [
    {
      day: '',
      model: '',
      tasks: 12,
      input: 3600,
      output: 600,
      pending: 0,
      budget_used: 4200,
      micro_usd: 0,
    },
  ];
  return {
    trace,
    usage,
    events: [
      event('widget', 'start', 12),
      event('agent', 'click', 10),
      event('widget', 'verified', 8),
    ],
  };
}
