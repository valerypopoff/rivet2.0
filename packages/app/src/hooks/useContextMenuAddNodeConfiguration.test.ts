import assert from 'node:assert/strict';
import test from 'node:test';
import {
  addContextMenuGroups,
  createAddNodeMenuInfoBox,
  getAddNodeMenuItems,
  isAddNodeMenuTypeAllowed,
  isAddNodeMenuGroupVisible,
  isAddNodeMenuTypeVisible,
} from './useContextMenuAddNodeConfiguration.js';
import { NODE_PREFAB_INSTANCE_TYPE } from '@valerypopoff/rivet2-core';

test('Add node menu keeps explicitly retired types and the Convenience category out of new-node creation', () => {
  assert.equal(isAddNodeMenuTypeVisible('chat'), false);
  assert.equal(isAddNodeMenuTypeVisible('loopController'), false);
  assert.equal(isAddNodeMenuTypeVisible('chatLoop'), true);
  assert.equal(isAddNodeMenuTypeVisible('llmChatV2'), true);

  assert.equal(isAddNodeMenuTypeAllowed('referencedGraphAlias', false), false);
  assert.equal(isAddNodeMenuTypeAllowed(NODE_PREFAB_INSTANCE_TYPE, false), false);
  assert.equal(isAddNodeMenuTypeAllowed('comment', true), false);
  assert.equal(isAddNodeMenuTypeAllowed('graphInput', true), false);
  assert.equal(isAddNodeMenuTypeAllowed('text', true), true);
  assert.equal(isAddNodeMenuTypeAllowed('recordWorkflowEvent', false), false);
  assert.equal(isAddNodeMenuTypeAllowed('recordWorkflowEvent', true), false);
  assert.equal(isAddNodeMenuTypeAllowed('recordWorkflowEvent', false, true), true);
  assert.equal(isAddNodeMenuTypeAllowed('recordWorkflowEvent', true, true), true);

  assert.equal(isAddNodeMenuGroupVisible('Convenience'), false);
  assert.equal(isAddNodeMenuGroupVisible('Code'), true);
  assert.deepEqual(
    addContextMenuGroups.map((group) => group.label),
    [
      'Common',
      'Text',
      'Code',
      'AI',
      'Decision AI',
      'Knowledge',
      'Lists',
      'Numbers',
      'Objects',
      'Data',
      'Logic',
      'Streaming',
      'Input/Output',
      'Advanced',
      'Debug',
      'Custom',
      'MCP',
    ],
  );

  const infoBox = createAddNodeMenuInfoBox('text', {
    contextMenuTitle: 'Text',
    infoBoxBody: 'Creates text.',
    infoBoxTitle: 'Text Node',
    group: ['Text'],
  });
  assert.deepEqual(infoBox, { description: 'Creates text.', title: 'Text Node' });
  assert.equal('image' in infoBox, false);
});

test('Add node filters legacy markers from display names without hiding ordinary uses of the word', () => {
  const items = [
    'Code (legacy)',
    'Chat (Legacy)',
    'Chat (Google, Legacy)',
    'Old (LEGACY) node',
    'Legacy data',
    'Code',
  ].map((label) => ({ id: label, label }));
  assert.deepEqual(
    getAddNodeMenuItems('Custom', items).map((item) => item.label),
    ['Code', 'Legacy data'],
  );
});

test('Streaming menu follows the authored workflow order while other groups remain alphabetical', () => {
  const items = [
    { id: 'add-node:watchStreamingOutput', label: 'Watch streaming' },
    { id: 'add-node:stopWatchingStreamingOutput', label: 'Stop watching streaming' },
    { id: 'add-node:catchStreamingChunks', label: 'Catch streaming chunks' },
    { id: 'add-node:streamValue', label: 'Stream value' },
  ];
  assert.deepEqual(
    getAddNodeMenuItems('Streaming', items).map((item) => item.id),
    [
      'add-node:streamValue',
      'add-node:catchStreamingChunks',
      'add-node:watchStreamingOutput',
      'add-node:stopWatchingStreamingOutput',
    ],
  );
  assert.deepEqual(
    getAddNodeMenuItems('Text', items).map((item) => item.label),
    ['Catch streaming chunks', 'Stop watching streaming', 'Stream value', 'Watch streaming'],
  );
});
