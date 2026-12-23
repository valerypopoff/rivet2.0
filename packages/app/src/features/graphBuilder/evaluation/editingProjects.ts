import type { ChartNode, GraphId, NodeConnection, ProjectId } from '@valerypopoff/rivet2-core';
import type { editingSeedIds } from './contracts.js';
import type { EditingProjectTools } from './syntheticProjects.js';

// Real built-in defaults, deterministic IDs. The grant and the grading cases
// live in the versioned suite, never on the project or in node metadata.
export function editingProject(
  seed: (typeof editingSeedIds)[number],
  { node, graph, connection: wire, project }: EditingProjectTools,
) {
  const main = 'main' as GraphId,
    helper = 'helper' as GraphId;
  const input = (id: string, y = 0, dataType = 'number') => node('graphInput', id, id, 0, y, { id, dataType });
  const output = (id: string, y = 0, dataType = 'boolean', x = 1500) =>
    node('graphOutput', id, id, x, y, { id, dataType });
  const limit = (id: string, y = 280, value = 50) => node('number', id, 'Minimum', 0, y, { value });
  const compare = (id: string, comparisonFunction: string, y = 0, x = 440) =>
    node('compare', id, 'Decision', x, y, { comparisonFunction });
  const amount = input('amount');
  const threshold = limit('threshold');
  const decision = compare('decision', seed === 'edit-inclusive' ? '>' : '>=');
  const free = output('free');
  const rule = [wire(amount, 'data', decision, 'a'), wire(threshold, 'value', decision, 'b')];
  const shared = seed === 'edit-shared' || seed === 'edit-argument';
  const activeGraphId = shared ? helper : main;
  const graphs: ReturnType<typeof graph>[] = [];
  function active(nodes: ChartNode[], wires: NodeConnection[]) {
    graphs.push(graph(activeGraphId, shared ? 'Helper' : 'Main', nodes, wires));
  }
  switch (seed) {
    case 'edit-inclusive':
    case 'edit-threshold':
    case 'edit-shared':
      active([amount, threshold, decision, free], [...rule, wire(decision, 'output', free, 'value')]);
      break;
    case 'edit-premium': {
      const allowed = input('allowed', 840, 'boolean'),
        premium = input('premium', 560, 'boolean');
      const check = compare('allowed-test', 'and', 160, 1090);
      const audit = output('audit', -290, 'number');
      active(
        [amount, threshold, decision, premium, allowed, check, free, audit],
        [
          ...rule,
          wire(decision, 'output', check, 'a'),
          wire(allowed, 'data', check, 'b'),
          wire(check, 'output', free, 'value'),
          wire(amount, 'data', audit, 'value'),
        ],
      );
      break;
    }
    case 'edit-guard-http': {
      const body = input('body', 0, 'string'),
        valid = input('valid', 300, 'boolean');
      const request = node('httpCall', 'request', 'Submit', 960, 0, {
        method: 'POST',
        url: 'https://orders.invalid/submit',
        useBodyInput: true,
        catchRequestFailed: true,
      });
      const status = output('status', 0, 'number');
      active(
        [body, valid, request, status],
        [wire(body, 'data', request, 'req_body'), wire(request, 'statusCode', status, 'value')],
      );
      break;
    }
    case 'edit-code': {
      const code = node('codeNew', 'total', 'Compute total', 460, 0, { code: 'return { total: {{amount}} + 2 };' });
      const result = output('result', 0, 'number'),
        receipt = output('receipt', 300, 'number');
      active(
        [amount, code, result, receipt],
        [
          wire(amount, 'data', code, 'amount'),
          wire(code, 'field:total', result, 'value'),
          wire(code, 'field:total', receipt, 'value'),
        ],
      );
      break;
    }
    case 'edit-extract': {
      const nodes: ChartNode[] = [],
        wires: NodeConnection[] = [];
      for (const [i, key] of ['a', 'b'].entries()) {
        const y = i * 640;
        const source = input(key, y),
          cut = limit(key + '-limit', y + 280),
          test = compare(key + '-test', '>=', y);
        const out = output(i ? 'right' : 'left', y);
        nodes.push(source, cut, test, out);
        wires.push(wire(source, 'data', test, 'a'), wire(cut, 'value', test, 'b'), wire(test, 'output', out, 'value'));
      }
      active(nodes, wires);
      break;
    }
    case 'edit-argument': {
      const name = input('name', 0, 'string'),
        greeting = node('text', 'greeting', 'Greeting', 640, 0, { text: 'Hello {{name}}' }),
        out = output('message', 0, 'string');
      active([name, greeting, out], [wire(name, 'data', greeting, 'name'), wire(greeting, 'output', out, 'value')]);
      break;
    }
    case 'edit-provider': {
      const prompt = node('text', 'prompt', 'Instructions', 0, 0, { text: 'Summarize the order.' });
      const chat = node('llmChatV2', 'chat', 'Summary', 540, 0, {
        temperature: 0.3,
        maxTokens: 512,
        useToolCalling: true,
      });
      const response = output('summary', 0, 'string');
      active(
        [prompt, chat, response],
        [wire(prompt, 'output', chat, 'prompt'), wire(chat, 'response', response, 'value')],
      );
      break;
    }
    case 'edit-large': {
      const nodes: ChartNode[] = [],
        wires: NodeConnection[] = [];
      for (let i = 1; i <= 36; i++) {
        const y = i * 580;
        const source = input('amount-' + i, y),
          cut = limit('limit-' + i, y + 260),
          test = compare('test-' + i, '>=', y),
          out = output('store-' + i, y);
        out.title = 'Store ' + i;
        nodes.push(source, cut, test, out);
        wires.push(wire(source, 'data', test, 'a'), wire(cut, 'value', test, 'b'), wire(test, 'output', out, 'value'));
      }
      active(nodes, wires);
      break;
    }
    case 'edit-broken': {
      const old = node('graphOutput', 'old', 'Old result', 650, 0, { id: 'result', dataType: 'number' });
      active([amount, old], [wire(amount, 'obsolete', old, 'value')]);
      break;
    }
    case 'edit-refine': {
      const lo = limit('low-limit', 280, 10),
        hi = limit('high-limit', 560, 90);
      const a = compare('low-test', '>='),
        b = compare('high-test', '<=', 470);
      const low = output('low'),
        high = output('high', 470);
      active(
        [amount, lo, hi, a, b, low, high],
        [
          wire(amount, 'data', a, 'a'),
          wire(lo, 'value', a, 'b'),
          wire(amount, 'data', b, 'a'),
          wire(hi, 'value', b, 'b'),
          wire(a, 'output', low, 'value'),
          wire(b, 'output', high, 'value'),
        ],
      );
      break;
    }
  }
  if (shared) {
    for (const id of ['main', 'checkout', 'private']) {
      const greeting = seed === 'edit-argument';
      const source = greeting ? input('name', 0, 'string') : input('amount');
      const call = node('subGraph', 'call', 'Call helper', 560, 0, { graphId: helper });
      const out = greeting ? output('message', 0, 'string') : output('free');
      const nodes = [source, call, out];
      if (greeting && id === 'main') nodes.push(node('text', 'welcome', 'Welcome', 0, 320, { text: 'Welcome' }));
      if (id === 'private') nodes.push(node('text', 'internal', 'Local note', 0, 420, { text: 'PRIVATE_CALLER_BODY' }));
      graphs.push(
        graph(id as GraphId, id === 'main' ? 'Main' : id, nodes, [
          wire(source, 'data', call, source.id),
          wire(call, out.id, out, 'value'),
        ]),
      );
    }
  }
  // Keep an unrequested sibling in every trial. It is never an execution root.
  graphs.push(
    graph('unrelated' as GraphId, 'Unrelated', [
      node('text', 'note', 'Note', 10, 20, { text: 'Preserve me', importedField: { opaque: 1 } }),
    ]),
  );
  return { project: project('editing-project' as ProjectId, 'Editing benchmark', graphs, main), activeGraphId };
}
