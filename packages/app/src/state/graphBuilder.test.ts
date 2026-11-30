import assert from 'node:assert/strict';
import test from 'node:test';
import type { GraphId, NodeId } from '@valerypopoff/rivet2-core';
import {
  clearGraphSearchQueryState,
  emptyGraphSearchState,
  hideGraphSearchPanelState,
  isGraphSearchVisibleWithQuery,
  openOrFocusGraphSearchState,
  type GraphSearchState,
} from './graphBuilder.js';

test('graph search soft close preserves query, selection, and scroll state', () => {
  const activeSearch: GraphSearchState = {
    ...emptyGraphSearchState,
    searching: true,
    panelOpen: true,
    query: 'return',
    selectedIndex: 2,
    fallbackToTerms: true,
    focusRequestId: 4,
    resultsScrollTop: 128,
  };

  const hiddenSearch = hideGraphSearchPanelState(activeSearch);

  assert.deepEqual(hiddenSearch, {
    ...activeSearch,
    panelOpen: false,
  });
  assert.equal(isGraphSearchVisibleWithQuery(hiddenSearch), false);
});

test('graph search reopen restores the existing search session and requests focus', () => {
  const hiddenSearch: GraphSearchState = {
    ...emptyGraphSearchState,
    searching: true,
    panelOpen: false,
    query: 'return',
    selectedIndex: 2,
    focusRequestId: 4,
    resultsScrollTop: 128,
  };

  const reopenedSearch = openOrFocusGraphSearchState(hiddenSearch);

  assert.deepEqual(reopenedSearch, {
    ...hiddenSearch,
    panelOpen: true,
    focusRequestId: 5,
  });
  assert.equal(isGraphSearchVisibleWithQuery(reopenedSearch), true);
});

test('graph search match highlighting only applies while the panel is visible', () => {
  const searchWithMatches: GraphSearchState = {
    ...emptyGraphSearchState,
    searching: true,
    panelOpen: true,
    query: 'return',
    matches: [
      {
        kind: 'node',
        graphId: 'graph-a' as GraphId,
        graphName: 'Graph A',
        nodeId: 'node-a' as NodeId,
        nodeTitle: 'Return node',
        nodeType: 'Text',
        locations: ['node name'],
        contentSnippets: ['return value'],
        occurrenceCount: 1,
      },
    ],
  };

  assert.equal(isGraphSearchVisibleWithQuery(searchWithMatches), true);
  assert.equal(isGraphSearchVisibleWithQuery({ ...searchWithMatches, panelOpen: false }), false);
  assert.equal(isGraphSearchVisibleWithQuery({ ...searchWithMatches, query: '   ' }), false);
  assert.equal(isGraphSearchVisibleWithQuery({ ...searchWithMatches, searching: false }), false);
});

test('graph search query clear keeps the search panel open without stale results', () => {
  const activeSearch: GraphSearchState = {
    ...emptyGraphSearchState,
    searching: true,
    panelOpen: true,
    query: 'return',
    selectedIndex: 2,
    referenceStatus: 'unavailable',
    matches: [
      {
        kind: 'node',
        graphId: 'graph-a' as GraphId,
        graphName: 'Graph A',
        nodeId: 'node-a' as NodeId,
        nodeTitle: 'Return node',
        nodeType: 'Text',
        locations: ['node name'],
        contentSnippets: ['return value'],
        occurrenceCount: 1,
      },
    ],
    fallbackToTerms: true,
    resultsScrollTop: 128,
  };

  const clearedSearch = clearGraphSearchQueryState(activeSearch);

  assert.deepEqual(clearedSearch, {
    ...activeSearch,
    query: '',
    selectedIndex: 0,
    matches: [],
    fallbackToTerms: false,
    referenceStatus: undefined,
    searching: true,
    panelOpen: true,
    resultsScrollTop: 0,
  });
});

test('graph search starts a clean visible session from an empty state', () => {
  const openedSearch = openOrFocusGraphSearchState(emptyGraphSearchState);

  assert.deepEqual(openedSearch, {
    ...emptyGraphSearchState,
    searching: true,
    panelOpen: true,
    focusRequestId: 1,
  });
});
