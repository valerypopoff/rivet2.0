import type { NodeId, NodePrefabId } from '@valerypopoff/rivet2-core';
import { useAtomValue } from 'jotai';
import { isRecordingProjectState } from '../state/execution.js';
import { warnRecordingReadOnly } from '../commands/Command.js';
import { useStableCallback } from './useStableCallback.js';
import { useWorkspaceTransitions } from './useWorkspaceTransitions.js';

export function useOpenNodeLibrary() {
  const recording = useAtomValue(isRecordingProjectState);
  const workspaceTransitions = useWorkspaceTransitions();

  return useStableCallback(
    (options: { selectedNodeIds?: readonly NodeId[]; editingPrefabId?: NodePrefabId | undefined } = {}) => {
      if (recording) return warnRecordingReadOnly();
      workspaceTransitions.switchToNodeLibrary(options);
    },
  );
}
