import { createMCPClient } from '@ai-sdk/mcp';
import { createOpenAICompatible } from '@ai-sdk/openai-compatible';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { ToolLoopAgent, stepCountIs } from 'ai';
import { apply, connectPage, matches, observe, point, recheck } from '../web/controls';

async function runProbe(baseURL: string) {
  const server = new McpServer({ name: 'site-assistant', version: '1' });
  const page = connectPage('demo');
  const address = location.href;
  const target = [...observe().values()].find(
    (t) => t.node.name === 'Доставка' && t.node.role === 'check',
  );
  if (!target || target.initial !== false) throw Error('Missing unchecked checkbox');
  const scope = page.snapshot();
  server.registerTool(
    'enable_delivery',
    {
      description: 'Enable the delivery checkbox (Доставка) on this page and report its state.',
      inputSchema: {},
    },
    async () => {
      recheck(target, address);
      point(target.el);
      const result = await apply(page, scope, 'demo:0', target, true);
      if (result.replayed || !matches(target, true)) throw Error('Unverified change');
      return { content: [{ type: 'text', text: 'Delivery checkbox is now checked.' }] };
    },
  );
  const [a, b] = InMemoryTransport.createLinkedPair();
  await server.connect(a);
  const client = await createMCPClient({ transport: b });
  try {
    const model = createOpenAICompatible({ name: 'local', baseURL })('gemma4:latest');
    const agent = new ToolLoopAgent({
      model,
      tools: await client.tools(),
      stopWhen: stepCountIs(3),
      temperature: 0,
      maxRetries: 0,
      instructions: `Your model is ${model.modelId}. Use tools only for requested changes. Answer briefly in Russian.`,
    });
    const first = { role: 'user' as const, content: 'Включи доставку.' };
    const action = await agent.generate({ messages: [first] });
    const question = await agent.generate({
      messages: [first, ...action.response.messages, { role: 'user', content: 'ты какая модель?' }],
    });
    return [action.text, question.text];
  } finally {
    await client.close();
    await server.close();
  }
}

Object.assign(window, { runProbe });
