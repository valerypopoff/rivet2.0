import http from 'node:http';
import { startManagedHistoryStorage } from './managed-history-storage.js';

type Options = NonNullable<Parameters<typeof startManagedHistoryStorage>[0]>;
type Command = NonNullable<Options['runCommand']>;
type Reply = Awaited<ReturnType<Command>>;
type Intercept = (args: string[], options: Parameters<Command>[2], next: () => Promise<Reply>) => Promise<Reply>;

// Synthetic Docker replies, with the real storage owner/readiness/cleanup path.
// The only listener is this fixture's disposable loopback health endpoint.
export async function createHistoryStorageFixture({ lostLaunch = false, hiddenReads = 0 } = {}) {
  const server = http.createServer((_request, response) => response.writeHead(200).end());
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  const address = server.address();
  if (!address || typeof address === 'string') throw Error('Missing synthetic health listener');
  const image = 'sha256:' + 'a'.repeat(64);
  const objects = new Map<
    string,
    { Id: string; Name: string; Image: string; Config: { Labels: Record<string, string> } }
  >();
  const original = Error('Synthetic launch acknowledgement was lost');
  const calls: Array<{ args: string[]; options: Parameters<Command>[2] }> = [];
  let launches = 0,
    removals = 0,
    identityReads = 0;
  const fixture = {
    objects,
    calls,
    original,
    intercept: undefined as Intercept | undefined,
    get launches() {
      return launches;
    },
    get removals() {
      return removals;
    },
    async start(signal?: AbortSignal): Promise<Awaited<ReturnType<typeof startManagedHistoryStorage>>> {
      return startManagedHistoryStorage({
        signal,
        createClient: () => ({ connect: async () => {}, query: async () => {}, end: async () => {} }),
        runCommand: async (_program, args, options) => {
          calls.push({ args: [...args], options: { ...options } });
          const next = async (): Promise<Reply> => {
            const reply = (stdout = '', exitCode = 0, stderr = '') => ({ stdout, exitCode, stderr });
            if (args[0] === 'image') return reply(JSON.stringify([{ Id: image }]));
            if (args[0] === 'run') {
              const id = (++launches === 1 ? 'b' : 'c').repeat(64);
              const label = args[args.indexOf('--label') + 1].split('=');
              objects.set(id, {
                Id: id,
                Name: '/' + args[args.indexOf('--name') + 1],
                Image: image,
                Config: { Labels: { [label[0]]: label[1] } },
              });
              if (lostLaunch) throw original;
              return reply(id);
            }
            if (args[0] === 'inspect' && args.includes('--format')) return reply(String(address.port));
            if (args[0] === 'inspect') {
              const target = args.at(-1);
              const object = [...objects.values()].find((value) => value.Id === target || value.Name === '/' + target);
              if (++identityReads <= hiddenReads || !object) return reply('', 1, 'Error: No such object');
              return reply(JSON.stringify([object]));
            }
            if (args[0] === 'rm') {
              removals++;
              objects.delete(args.at(-1)!);
              return reply('removed');
            }
            throw Error('Unexpected synthetic command class: ' + args[0]);
          };
          return fixture.intercept ? fixture.intercept(args, options, next) : next();
        },
      });
    },
    async close() {
      server.closeAllConnections();
      await new Promise<void>((resolve, reject) => server.close((error) => (error ? reject(error) : resolve())));
    },
  };
  return fixture;
}
