import assert from 'node:assert/strict';
import { test } from 'node:test';
import { chmod, mkdir, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadPragmaSdk } from '../../../../vendor/pragma/host/sdk.mjs';
import { pinTaskSkills, readTaskSkillFile } from '../../../../vendor/pragma/host/skill-revisions.mjs';

const { YUNBAO_PRAGMA_SOURCE: source, YUNBAO_PRAGMA_BUNDLE: bundle } = process.env;
assert.ok(source || bundle, 'Select the actual isolated SDK or runtime bundle.');
const sdk = await loadPragmaSdk({ source, bundle });

test('native revisions pin complete Skill content across task acceptance and cold process recovery',
  { skip: !sdk.builtInAgents.builtInSkill }, async t => {
    const root = await mkdtemp(join(tmpdir(), 'yunbao-skill-pins-'));
    t.after(() => rm(root, { recursive: true, force: true }));
    const method = join(root, 'method');
    await mkdir(join(method, 'references'), { recursive: true });
    await mkdir(join(method, 'scripts'));
    const body = version => `---\nname: research\ndescription: Research method\n---\nMETHOD_${version}`;
    const writeVersion = async version => {
      await writeFile(join(method, 'SKILL.md'), body(version));
      await writeFile(join(method, 'references/method.md'), `REFERENCE_${version}`);
      await writeFile(join(method, 'scripts/probe.sh'), `#!/bin/sh\nprintf 'SCRIPT_${version}'\n`);
      await chmod(join(method, 'scripts/probe.sh'), 0o755);
    };
    const binding = () => ({ members: [{ role: { id: 'research' },
      skills: [{ key: 'yunbao-builtin/ctyun-research', path: join(method, 'SKILL.md') }] }] });
    const pragmaHome = join(root, 'home');
    await writeVersion(1);
    const old = binding();
    const simultaneous = binding();
    await Promise.all([old, simultaneous].map(binding => pinTaskSkills({ sdk, pragmaHome, binding })));
    assert.equal(old.members[0].skills[0].nativeRevision.revision, 1);
    assert.deepEqual(simultaneous.members[0].skills[0].nativeRevision, old.members[0].skills[0].nativeRevision);
    await writeVersion(2);
    const fresh = binding();
    await pinTaskSkills({ sdk, pragmaHome, binding: fresh });
    assert.equal(fresh.members[0].skills[0].nativeRevision.revision, 2);
    const preview = await readTaskSkillFile({ sdk, pragmaHome, skill: old.members[0].skills[0], path: 'references/method.md' });
    assert.equal(preview.content, 'REFERENCE_1');
    assert.equal(preview.revision, 1);
    assert.equal((await readTaskSkillFile({ sdk, pragmaHome, skill: fresh.members[0].skills[0], path: 'references/method.md' })).content, 'REFERENCE_2');
    await assert.rejects(readTaskSkillFile({ sdk, pragmaHome, skill: old.members[0].skills[0], path: '../../outside' }));
    const unchanged = binding();
    await pinTaskSkills({ sdk, pragmaHome, binding: unchanged });
    assert.equal(unchanged.members[0].skills[0].nativeRevision.revision, 2);
    await rm(method, { recursive: true });
    const state = join(root, 'binding.json');
    await writeFile(state, JSON.stringify(old));
    const child = spawnSync(process.execPath, ['--input-type=module', '-e', `
      import { readFile } from 'node:fs/promises';
      import { dirname, join } from 'node:path';
      import { execFileSync } from 'node:child_process';
      import { loadPragmaSdk } from ${JSON.stringify(new URL('../../../../vendor/pragma/host/sdk.mjs', import.meta.url).href)};
      import { pinTaskSkills } from ${JSON.stringify(new URL('../../../../vendor/pragma/host/skill-revisions.mjs', import.meta.url).href)};
      const sdk = await loadPragmaSdk(${JSON.stringify({ source, bundle })});
      const binding = JSON.parse(await readFile(${JSON.stringify(state)}, 'utf8'));
      await pinTaskSkills({ sdk, pragmaHome: ${JSON.stringify(pragmaHome)}, binding, restoring: true });
      const path = binding.members[0].skills[0].path;
      console.log(JSON.stringify({ body: await readFile(path, 'utf8'),
        reference: await readFile(join(dirname(path), 'references/method.md'), 'utf8'),
        script: execFileSync(join(dirname(path), 'scripts/probe.sh'), { encoding: 'utf8' }) }));
    `], { encoding: 'utf8' });
    assert.equal(child.status, 0, child.stderr);
    const actual = JSON.parse(child.stdout);
    assert.equal(actual.body, body(1));
    assert.equal(actual.reference, 'REFERENCE_1');
    assert.equal(actual.script, 'SCRIPT_1');
    assert.equal(await readFile(fresh.members[0].skills[0].path, 'utf8'), body(2));
    await writeFile(old.members[0].skills[0].path, 'DAMAGED');
    await assert.rejects(readTaskSkillFile({ sdk, pragmaHome, skill: old.members[0].skills[0], path: 'references/method.md' }), /damaged/);
    await assert.rejects(pinTaskSkills({ sdk, pragmaHome, binding: old, restoring: true }), /damaged/);
    await rm(old.members[0].skills[0].path);
    await assert.rejects(pinTaskSkills({ sdk, pragmaHome, binding: old, restoring: true }), /damaged|ENOENT/);
    const missingPin = binding();
    missingPin.members[0].skills[0].sourcePath = missingPin.members[0].skills[0].path;
    await assert.rejects(pinTaskSkills({ sdk, pragmaHome, binding: missingPin, restoring: true }), /not saved/);
  });

test('upgraded legacy Missions preserve accepted paths without inventing content history', async t => {
  const root = await mkdtemp(join(tmpdir(), 'yunbao-legacy-skill-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const path = join(root, 'SKILL.md');
  await writeFile(path, 'original live path');
  const binding = { members: [{ skills: [{ key: 'exact/original', path }] }] };
  const accepted = structuredClone(binding);
  const pragmaHome = join(root, 'native');
  await pinTaskSkills({ sdk, pragmaHome, binding, restoring: true });
  assert.deepEqual(binding, accepted);
  assert.equal(await readFile(binding.members[0].skills[0].path, 'utf8'), 'original live path');
  await assert.rejects(stat(pragmaHome), { code: 'ENOENT' });
});
