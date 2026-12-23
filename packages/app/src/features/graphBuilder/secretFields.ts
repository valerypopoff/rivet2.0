const SECRET_FIELD_FRAGMENTS = [
  'accesstoken',
  'apikey',
  'authorization',
  'authtoken',
  'bearertoken',
  'cookie',
  'credential',
  'headers',
  'password',
  'privatekey',
  'refreshtoken',
  'secret',
] as const;

export function isGraphBuilderSecretFieldName(value: string): boolean {
  const compact = value.toLowerCase().replace(/[^a-z0-9]/g, '');
  return compact.endsWith('token') || SECRET_FIELD_FRAGMENTS.some((fragment) => compact.includes(fragment));
}
