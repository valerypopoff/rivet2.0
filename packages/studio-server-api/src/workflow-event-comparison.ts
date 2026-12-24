// The API emits the shared sources alongside its own JS. Resolve runtime imports
// from that same tree in both tsx and the compiled server.
export {
  calculationIssue,
  comparisonValues,
  resolveComparisonSeries,
  usesCombinedRows,
} from '../../studio-server-shared/workflow-events-comparison.js';
