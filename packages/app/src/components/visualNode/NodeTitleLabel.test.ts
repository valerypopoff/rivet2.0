import assert from 'node:assert/strict';
import test from 'node:test';
import { Children, createElement, isValidElement, type ReactNode } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { ToolCallContinuationIndicator } from './ToolCallContinuationIndicator.js';
import { RemoteDebuggerBugIcon } from '../RemoteDebuggerBugIcon.js';
import { NodeTitleLabel } from './NodeTitleLabel.js';

function renderNodeTitle(type: string, title: string) {
  return renderToStaticMarkup(createElement(NodeTitleLabel, { node: { type, title } as any }));
}

test('NodeTitleLabel decorates Get Global canvas titles only in rendered markup', () => {
  const html = renderNodeTitle('getGlobal', 'Get Global');

  assert.match(html, /global-node-title-icon-get/);
  assert.match(html, /aria-hidden="true"/);
  assert.match(html, /d="M7 20h10"/);
  assert.doesNotMatch(html, /d="M7 4h10"/);
  assert.match(html, />Get Global<\/span>/);
});

test('NodeTitleLabel decorates Set Global canvas titles with the matching icon', () => {
  const html = renderNodeTitle('setGlobal', 'Set Global');

  assert.match(html, /global-node-title-icon-set/);
  assert.match(html, /d="M12 6v11"/);
  assert.doesNotMatch(html, /d="M12 4v13"/);
  assert.match(html, /d="M7 20h10"/);
  assert.match(html, />Set Global<\/span>/);
});

test('NodeTitleLabel uses the same directional cues for Stored Value nodes', () => {
  assert.match(renderNodeTitle('getStoredValue', 'Get Stored Value'), /global-node-title-icon-get/);
  assert.match(renderNodeTitle('setStoredValue', 'Set Stored Value'), /global-node-title-icon-set/);
});

test('NodeTitleLabel gives every Knowledge node a database icon', () => {
  for (const type of [
    'knowledgeSource',
    'knowledgeDocument',
    'syncKnowledgeSource',
    'getKnowledgeSourceStatus',
    'searchKnowledge',
    'buildKnowledgeContext',
  ]) {
    const html = renderNodeTitle(type, 'Knowledge node');
    assert.match(html, /knowledge-node-title-icon/);
    assert.match(html, /<ellipse/);
    assert.match(html, /aria-hidden="true"/);
  }
});

test('NodeTitleLabel gives every Streaming node a stream icon', () => {
  for (const type of ['streamValue', 'catchStreamingChunks', 'watchStreamingOutput', 'stopWatchingStreamingOutput']) {
    const html = renderNodeTitle(type, 'Streaming node');
    assert.match(html, /^<span class="title-text-label"><svg[^>]*class="streaming-node-title-icon"/);
    assert.match(html, /aria-hidden="true"/);
    assert.match(html, /d="M2\.5 12c3-3 6 3 9 0s6-3 10 0"/);
  }
});

test('Debug and Delegate Tool Call nodes place the corresponding icon before the title', () => {
  for (const [type, expected] of [
    ['graphCallPath', RemoteDebuggerBugIcon],
    ['projectName', RemoteDebuggerBugIcon],
    ['aiCost', RemoteDebuggerBugIcon],
    ['recordWorkflowEvent', RemoteDebuggerBugIcon],
    ['queryWorkflowEvents', RemoteDebuggerBugIcon],
    ['delegateFunctionCall', ToolCallContinuationIndicator],
  ] as const) {
    const label = NodeTitleLabel({ node: { type, title: 'Custom title' } });
    assert.ok(isValidElement<{ children: ReactNode }>(label));
    const [icon, title] = Children.toArray(label.props.children);
    assert.ok(isValidElement(icon));
    assert.equal(icon.type, expected, type);
    assert.equal(title, 'Custom title');
  }
});

test('NodeTitleLabel aliases only exact legacy default titles without changing saved nodes or custom titles', () => {
  for (const [type, oldTitle, newTitle] of [
    ['recordWorkflowEvent', 'Record event', 'Record workflow event'],
    ['classifierEvaluate', 'Classifier Evaluate', 'Decision AI run'],
    ['classifierProfile', 'Classifier Profile', 'Decision AI Profile'],
    ['classifierQuestion', 'Classifier Question', 'Decision AI Question'],
  ] as const) {
    const node = Object.freeze({ type, title: oldTitle });
    const rendered = renderToStaticMarkup(createElement(NodeTitleLabel, { node }));
    assert.ok(rendered.endsWith(`>${newTitle}</span>`));
    assert.equal(node.title, oldTitle);
    for (const title of [oldTitle + ' custom', newTitle, '']) {
      assert.ok(renderNodeTitle(type, title).endsWith(`>${title}</span>`));
    }
    assert.equal(renderNodeTitle('text', oldTitle), `<span class="title-text-label">${oldTitle}</span>`);
  }
});
