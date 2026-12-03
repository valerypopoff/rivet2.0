import {
  readInstalledRecovery,
  readStagingDiskInputs,
  retainedDiskFields,
} from '../../deploy/studio-server/scripts/lib/staging-disk-observation.mjs';

// Called inside the installation's owned read-only child. Credentials and
// cancellation of native commands remain within its existing deadline.
export async function installedRegionalDiskInputs({ settings, production, review, kube, readHelm, readGoogle }) {
  return readStagingDiskInputs({
    settings,
    review,
    readRecovery: () => readInstalledRecovery(production, readHelm),
    read: (type, name, namespace) =>
      kube(settings.context, type, name, ...(namespace ? ['-n', namespace] : []), '--ignore-not-found'),
    readDisk: (zone, name) =>
      readGoogle(
        'https://compute.googleapis.com/compute/v1/projects/' +
          encodeURIComponent(settings.projectId) +
          '/zones/' +
          encodeURIComponent(zone) +
          '/disks/' +
          encodeURIComponent(name) +
          '?fields=' +
          retainedDiskFields,
      ),
  });
}
