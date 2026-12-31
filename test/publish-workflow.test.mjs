import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { describe, it } from 'node:test';

// The job that can mint an npm publish token (id-token: write) or push to the
// repo (contents: write) must not run dependency installs, repo scripts, the
// build or the tests: anything that runs there could publish a fake CLI.
const workflow = readFileSync(new URL('../.github/workflows/publish.yml', import.meta.url), 'utf8');

const RUNS_REPO_CODE = /\bnpm (?:ci|run|test|pack)\b|\bnode scripts\//;
const EXACT_SEMVER = /^\d+\.\d+\.\d+$/;

function splitJobs(text) {
	const lines = text.split('\n');
	const start = lines.findIndex((line) => line === 'jobs:');
	assert.ok(start >= 0, 'publish.yml has no jobs: block');
	const jobs = new Map();
	let name;
	for (const line of lines.slice(start + 1)) {
		const header = /^ {2}([A-Za-z0-9_-]+):\s*$/.exec(line);
		if (header) {
			name = header[1];
			jobs.set(name, []);
		} else if (name && /^\S/.test(line)) {
			break;
		} else if (name) {
			jobs.get(name).push(line);
		}
	}
	return new Map([...jobs].map(([job, body]) => [job, body.join('\n')]));
}

function checkoutBlocks(body) {
	return body.split(/\n(?=\s+- name:)/).filter((step) => step.includes('actions/checkout@'));
}

const jobs = splitJobs(workflow);
const grants = (body, permission) => new RegExp(`^\\s+${permission}:\\s*write\\b`, 'm').test(body);

describe('publish workflow', () => {
	it('grants nothing at the workflow level', () => {
		assert.match(workflow, /^permissions: \{\}$/m);
	});

	it('runs npm publish only from a job that holds id-token: write and nothing else privileged', () => {
		const publishers = [...jobs].filter(([, body]) => grants(body, 'id-token'));
		assert.equal(publishers.length, 1, 'exactly one job may request an OIDC token');
		const [name, body] = publishers[0];
		assert.match(body, /\bnpm publish\b/, `${name} must be the job that publishes`);
		assert.ok(!grants(body, 'contents'), `${name} must not also hold contents: write`);
		assert.doesNotMatch(body, RUNS_REPO_CODE, `${name} must not install, build, test or run repo scripts`);
		assert.doesNotMatch(body, /actions\/checkout@/, `${name} must publish the built tarball, not a checkout`);
	});

	it('keeps every job that runs repo code free of write permissions and git credentials', () => {
		for (const [name, body] of jobs) {
			if (!RUNS_REPO_CODE.test(body)) continue;
			assert.doesNotMatch(body, /^\s+[a-z-]+:\s*write\b/m, `${name} runs repo code with a write permission`);
			for (const step of checkoutBlocks(body)) {
				assert.match(step, /persist-credentials:\s*false/, `${name} checkout must not persist the token`);
			}
		}
	});

	it('lets a failed build job be re-run without an artifact name clash', () => {
		const uploads = workflow
			.split(/\n(?=\s+- name:)/)
			.filter((step) => step.includes('actions/upload-artifact@'));
		assert.ok(uploads.length > 0, 'publish.yml no longer uploads an artifact; update this test');
		for (const step of uploads) {
			assert.match(step, /^\s+overwrite:\s*true\s*$/m, 'upload-artifact v4 rejects a name already used in the run');
		}
	});

	it('lets a failed release job be re-run after the tag was pushed', () => {
		const release = jobs.get('release') ?? '';
		const check = release.indexOf('git ls-remote origin');
		assert.ok(check >= 0 && check < release.indexOf('git push origin'), 'pushing an existing tag fails; look for it first');
	});

	it('pins npm to an exact version', () => {
		const pinned = /^\s+NPM_VERSION:\s*["']?([^"'\s]+)["']?\s*$/m.exec(workflow)?.[1];
		const installs = [...workflow.matchAll(/npm install -g "?npm@([^"\s]+)"?/g)].map((m) => m[1]);
		assert.ok(installs.length > 0, 'publish.yml no longer installs npm; update this test');
		for (const spec of installs) {
			const version = spec === '${NPM_VERSION}' ? pinned : spec;
			assert.match(version ?? '', EXACT_SEMVER, `npm@${spec} is not an exact version`);
		}
	});
});
