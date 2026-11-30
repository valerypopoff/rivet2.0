import { type NodeConnection, type ChartNode, type NodeGraph, type Project } from '@valerypopoff/rivet2-core';
import { atom } from 'jotai';

export type NodesClipboardItem = {
  type: 'nodes';
  nodes: ChartNode[];
  connections: NodeConnection[];
  sourceProjectId?: string;
  nodePrefabs?: Project['nodePrefabs'];
};

export type GraphsClipboardItem = {
  type: 'graphs';
  graphs: NodeGraph[];
  sourceProjectId?: string;
  nodePrefabs?: Project['nodePrefabs'];
} & ({ source: 'graph' } | { source: 'folder'; sourceFolderPath: string });

export type ClipboardItem = NodesClipboardItem | GraphsClipboardItem;

export const clipboardState = atom<ClipboardItem | undefined>(undefined);
