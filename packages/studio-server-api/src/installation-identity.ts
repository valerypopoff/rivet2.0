/** Installation IDs are opaque text and may include a namespace or Compose project. */
export function isInstallationIdentity(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0 && value.length <= 256 && !value.includes('\0');
}
