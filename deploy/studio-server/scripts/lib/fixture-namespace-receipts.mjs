// Only a verified retained predecessor may supply inherited receipt IDs. Keep
// the history bounded; incomplete history disables optional recovery metadata,
// not release execution. Captured live IDs prune expired history each attempt.
export function fixtureNamespaceReceiptIds(record) {
  const inherited = Object.hasOwn(record, 'fixtureNamespaceReceiptIds')
    ? record.fixtureNamespaceReceiptIds
    : Object.hasOwn(record, 'inheritedNamespaceReceiptIds')
      ? record.inheritedNamespaceReceiptIds
      : [];
  if (!Array.isArray(inherited) || inherited.length > 10000) return null;
  const ids = [
    ...inherited,
    record.fixtureFolderIntent,
    ...(record.fixtureCreations ?? []).map((item) => item.requestId),
    ...Object.values(record.fixtureProjectWrites ?? {})
      .filter((item) => item.route === '/api/workflows/namespace/mutate')
      .map((item) => item.body?.operationId),
    record.fixtureFolderDelete?.operationId,
  ].filter((id) => id !== undefined);
  if (ids.some((id) => typeof id !== 'string' || !id || id.length > 128)) return null;
  const unique = [...new Set(ids)].sort();
  return unique.length <= 10000 ? unique : null;
}
