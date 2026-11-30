import { projectScopedAtom } from './projectScopedAtom.js';
import type { RecoverableNodeConnectionsByGraph } from '../domain/graphEditing/recoverableConnections.js';

export * from '../domain/graphEditing/recoverableConnections.js';

export const recoverableNodeConnectionsStatePerGraph = projectScopedAtom<RecoverableNodeConnectionsByGraph>({});
