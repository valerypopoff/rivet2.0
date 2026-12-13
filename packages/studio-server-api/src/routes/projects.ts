import { Router } from 'express';
import { z } from 'zod';

import { validateBody } from '../middleware/validate.js';
import { createControlPlaneJsonBodyParser } from '../middleware/body-parsers.js';
import { asyncHandler } from '../utils/asyncHandler.js';
import { createResponseTimingMiddleware } from '../utils/responseTiming.js';
import { getWorkspaceRoot } from '../security.js';
import { getWorkflowProjects, saveHostedProject } from './workflows/project-storage.js';
import { notifyWorkflowTreeChanged } from './workflows/workflow-tree-events.js';
import { structuralMutationSchema, requireStructuralMutation } from './workflows/structural-contract.js';

export const projectsRouter = Router();
const timing = createResponseTimingMiddleware();
const jsonBody = createControlPlaneJsonBodyParser();

const loadProjectSchema = z.object({
  path: z.string().min(1, 'path is required'),
});

const saveProjectSchema = z.object({
  mutation: structuralMutationSchema.optional(),
  path: z.string().min(1, 'path is required'),
  contents: z.string(),
  datasetsContents: z.string().nullable().optional().default(null),
  expectedRevisionId: z.string().nullable().optional().default(null),
  projectId: z.string().min(1).optional(),
  saveIntent: z.enum(['in-place', 'save-as']).optional().default('save-as'),
});

const listHostedProjects = asyncHandler(async (_req, res) => {
  const projects = await getWorkflowProjects();
  res.json({ files: await projects.listProjectPathsForHostedIo() });
});

projectsRouter.get('/list', listHostedProjects);
projectsRouter.post('/open-dialog', listHostedProjects);

projectsRouter.post(
  '/load',
  jsonBody,
  timing,
  validateBody(loadProjectSchema),
  asyncHandler(async (req, res) => {
    const { path } = req.body as z.infer<typeof loadProjectSchema>;
    const projects = await getWorkflowProjects();
    res.json(await projects.loadHostedProject(path));
  }),
);

projectsRouter.post(
  '/save',
  jsonBody,
  timing,
  validateBody(saveProjectSchema),
  asyncHandler(async (req, res) => {
    const { path, contents, datasetsContents, expectedRevisionId, projectId, saveIntent } = req.body as z.infer<
      typeof saveProjectSchema
    >;

    const result = await saveHostedProject({
      projectPath: path,
      contents,
      datasetsContents,
      expectedRevisionId,
      projectId,
      ...(saveIntent === 'save-as'
        ? { saveIntent, structuralMutation: requireStructuralMutation(req.body.mutation, req) }
        : { saveIntent }),
    });
    notifyWorkflowTreeChanged(req);
    res.json(result);
  }),
);

projectsRouter.get('/workspace-root', (_req, res) => {
  res.json({ path: getWorkspaceRoot() });
});
