/** Explicit SDK imports shared by the controlled Host and packaged bootstrap.
 * This is module location plumbing, not another Runtime or application owner.
 */
import { readFile, realpath } from 'node:fs/promises';
import { createRequire, findPackageJSON } from 'node:module';
import { dirname, isAbsolute, join, relative } from 'node:path';
import { pathToFileURL } from 'node:url';

export async function loadPragmaSdk({ source, bundle }) {
  if (Boolean(source) === Boolean(bundle)) throw new Error('Supply exactly one SDK source or runtime bundle.');
  const selectedRoot = source || bundle;
  if (!isAbsolute(selectedRoot)) throw new Error('The SDK root must be absolute.');
  const root = await realpath(selectedRoot);
  async function packagePath(path) {
    const actual = await realpath(path);
    if (bundle) {
      const location = relative(root, actual);
      if (location === '..' || location.startsWith('../') || isAbsolute(location)) {
        throw new Error('A required SDK module is outside the runtime bundle.');
      }
    }
    return actual;
  }
  // Ensure the declared root exists before Node searches any parent modules.
  if (bundle) await packagePath(join(root, 'sdk/package.json'));
  const coreRoot = source ? join(root, 'packages/core') : join(root, 'sdk');
  const hostRoot = source ? join(root, 'packages/local-host') : join(root, 'sdk');
  const piRoot = source ? join(root, 'packages/runtime/pi') : join(root, 'sdk');
  const load = async (directory, name) => await import(pathToFileURL(
    await packagePath(createRequire(join(directory, 'package.json')).resolve(name)),
  ).href);
  // PI's agent package exports its main only to ESM import. Use Node's native
  // package lookup and its original import entry, not CJS require resolution.
  const piRequire = createRequire(join(piRoot, 'package.json'));
  const piEntry = await packagePath(piRequire.resolve('@pragma/runtime-pi'));
  const coreEntry = await packagePath(createRequire(join(coreRoot, 'package.json')).resolve('@pragma/core'));
  const interpreterEntry = await packagePath(createRequire(join(hostRoot, 'package.json')).resolve('@pragma/interpreter'));
  const hostEntry = await packagePath(createRequire(join(hostRoot, 'package.json')).resolve('@pragma/local-host'));
  // Resolve through PI's own declared dependency, not an assumed hoisted root.
  const agentPackagePath = findPackageJSON('@earendil-works/pi-coding-agent', pathToFileURL(piEntry));
  if (!agentPackagePath) throw new Error('PI agent package is missing from the selected SDK.');
  const exactAgentPackage = await packagePath(agentPackagePath);
  const agentRoot = dirname(exactAgentPackage);
  const agentPackage = JSON.parse(await readFile(exactAgentPackage, 'utf8'));
  const agent = await import(pathToFileURL(join(agentRoot, agentPackage.exports['.'].import)).href);
  return {
    core: await load(coreRoot, '@pragma/core'),
    shared: await import(pathToFileURL(await packagePath(createRequire(coreEntry).resolve('@pragma/shared'))).href),
    interpreter: await load(hostRoot, '@pragma/interpreter'),
    ast: await load(hostRoot, '@pragma/interpreter/ast'),
    z: (await import(pathToFileURL(await packagePath(createRequire(interpreterEntry).resolve('zod'))).href)).z,
    host: await load(hostRoot, '@pragma/local-host'),
    loadDeployment: () => load(hostRoot, '@pragma/local-host/deployment'),
    builtInAgents: await import(pathToFileURL(await packagePath(createRequire(hostEntry).resolve('@pragma/built-in-agents'))).href),
    nodeApplication: await load(hostRoot, '@pragma/local-host/node-application'),
    pi: await load(piRoot, '@pragma/runtime-pi'),
    parseFrontmatter: agent.parseFrontmatter,
  };
}
