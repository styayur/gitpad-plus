// SPDX-License-Identifier: AGPL-3.0-only
import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync, mkdirSync, readFileSync, writeFileSync, rmSync, chmodSync} from 'node:fs';
import {dirname, join, resolve, delimiter} from 'node:path';
import {tmpdir} from 'node:os';
import {spawnSync} from 'node:child_process';

const repository = resolve(import.meta.dirname, '..');
const sdkLicenseUrl = 'https://aka.ms/WinSDKLicenseURL';

function write(root, path, contents) {
  const target = join(root, path);
  mkdirSync(dirname(target), {recursive: true});
  writeFileSync(target, typeof contents === 'string' ? contents : JSON.stringify(contents));
}

function fixture(t) {
  const parent = resolve(tmpdir());
  const root = mkdtempSync(join(parent, 'gitpad-license-test-'));
  t.after(() => {
    assert.equal(dirname(root), parent);
    assert.ok(root.startsWith(join(parent, 'gitpad-license-test-')));
    rmSync(root, {recursive: true});
  });
  return root;
}

function run(root, script, args = []) {
  const env = {
    ...process.env,
    NUGET_PACKAGES: join(root, 'nuget'),
    DOTNET_ROOT: join(root, 'dotnet')
  };
  const pathKey = Object.keys(env).find(key => key.toUpperCase() === 'PATH') ?? 'PATH';
  env[pathKey] = join(root, 'bin') + delimiter + (env[pathKey] ?? '');
  return spawnSync(process.execPath, [join(repository, 'scripts', script), ...args], {
    cwd: root,
    env,
    encoding: 'utf8',
    timeout: 30000
  });
}

function packageMetadata(root, name, metadata) {
  const folder = `nuget/${name.toLowerCase()}/1.0.0`;
  write(root, `${folder}/${name.toLowerCase()}.nuspec`,
    `<package xmlns="http://schemas.microsoft.com/packaging/2013/05/nuspec.xsd"><metadata><id>${name}</id>${metadata}</metadata></package>`);
  return folder;
}

function nativeFixture(t, metadata) {
  const root = fixture(t);
  write(root, 'eng/toolchain.json', {nativeRuntimePins: {
    windowsRuntimeVersion: '1.0.0',
    windowsSdkReferenceVersion: '1.0.0',
    androidRuntimeVersion: '1.0.0',
    androidRuntimeGlueVersion: '1.0.0'
  }});
  write(root, 'artifacts/SBOM.spdx.json', {
    name: 'GitPadPlus-portable-dependencies',
    documentNamespace: 'https://example.invalid/synthetic-license-test',
    packages: [],
    relationships: []
  });
  const runtimePackages = [
    'Microsoft.NETCore.App.Runtime.win-x64',
    'Microsoft.WindowsDesktop.App.Runtime.win-x64',
    'Microsoft.AspNetCore.App.Runtime.win-x64',
    'Microsoft.NETCore.App.Runtime.android-arm64',
    'Microsoft.NETCore.App.Runtime.android-x64'
  ];
  write(root, 'assets.json', {
    project: {frameworks: {synthetic: {
      downloadDependencies: [...runtimePackages, 'Microsoft.Windows.SDK.NET.Ref'].map(name => ({
        name, version: '[1.0.0, 1.0.0]'
      }))
    }}},
    targets: {},
    libraries: {}
  });
  write(root, 'docs/licenses/windows-sdk-license.rtf', '{\\rtf1 Synthetic SDK fixture}');
  write(root, 'docs/licenses/katex-fonts-OFL-1.1.txt', 'SIL OPEN FONT LICENSE synthetic fixture');
  for (const name of runtimePackages) {
    packageMetadata(root, name, '<license type="expression">MIT</license>');
  }
  packageMetadata(root, 'Microsoft.Windows.SDK.NET.Ref', metadata);
  for (const abi of ['android-arm64', 'android-x64']) {
    const name = `Microsoft.Android.Runtime.CoreCLR.37.${abi}`;
    const folder = packageMetadata(root, name, '<license type="expression">MIT</license>');
    write(root, `${folder}/fixture.dll`, 'synthetic payload');
    write(root, `dotnet/packs/${name}/1.0.0/fixture.dll`, 'synthetic payload');
  }
  return root;
}

test('native inventory accepts the exact Windows SDK license URL', t => {
  const root = nativeFixture(t, `<licenseUrl>\n ${sdkLicenseUrl}\n</licenseUrl>`);
  const result = run(root, 'native-license-inventory.mjs', ['assets.json']);
  assert.equal(result.status, 0, result.stderr);
  const inventory = JSON.parse(readFileSync(join(root, 'artifacts/native-license-inventory.json')));
  assert.equal(inventory.passed, true);
});

for (const [name, metadata] of [
  ['URL suffix', `<licenseUrl>${sdkLicenseUrl}.evil.invalid</licenseUrl>`],
  ['URL embedded in another path', `<licenseUrl>https://evil.invalid/${sdkLicenseUrl}</licenseUrl>`],
  ['URL in a query', `<licenseUrl>https://evil.invalid/?url=${sdkLicenseUrl}</licenseUrl>`],
  ['URL in unrelated metadata', `<description>${sdkLicenseUrl}</description><licenseUrl>https://evil.invalid/</licenseUrl>`],
  ['commented license URL', `<!-- <licenseUrl>${sdkLicenseUrl}</licenseUrl> --><licenseUrl>https://evil.invalid/</licenseUrl>`],
  ['license URL inside CDATA', `<description><![CDATA[<licenseUrl>${sdkLicenseUrl}</licenseUrl>]]></description>`],
  ['license URL nested in unrelated metadata', `<description><licenseUrl>${sdkLicenseUrl}</licenseUrl></description>`],
  ['license URL inside a nested package', `<description><package><metadata><licenseUrl>${sdkLicenseUrl}</licenseUrl></metadata></package></description>`],
  ['duplicate license URLs', `<licenseUrl>${sdkLicenseUrl}</licenseUrl><licenseUrl>https://evil.invalid/</licenseUrl>`]
]) {
  test(`native inventory rejects ${name}`, t => {
    const root = nativeFixture(t, metadata);
    const result = run(root, 'native-license-inventory.mjs', ['assets.json']);
    assert.notEqual(result.status, 0, result.stdout);
    assert.match(result.stderr, /Windows SDK license provenance missing/);
  });
}

test('native license filenames decode XML entities once', t => {
  const root = nativeFixture(t, `<licenseUrl>${sdkLicenseUrl}</licenseUrl>`);
  const filename = 'LICENSE & &lt; &gt; &quot; &apos;.txt';
  const folder = packageMetadata(root, 'Microsoft.Web.WebView2',
    '<license type="file">LICENSE &amp; &amp;lt; &amp;gt; &amp;quot; &amp;apos;.txt</license>');
  const text = 'Redistribution and use in source and binary forms\nmay not be used to endorse or promote';
  write(root, `${folder}/${filename}`, text);
  write(root, 'assets.json', {
    ...JSON.parse(readFileSync(join(root, 'assets.json'))),
    targets: {synthetic: {'Microsoft.Web.WebView2/1.0.0': {}}},
    libraries: {'Microsoft.Web.WebView2/1.0.0': {type: 'package'}}
  });
  const result = run(root, 'native-license-inventory.mjs', ['assets.json']);
  assert.equal(result.status, 0, result.stderr);
  assert.equal(readFileSync(join(root, 'artifacts/third-party/SPDXRef-native-1', filename), 'utf8'), text);
});

function portableFixture(t, groups) {
  const root = fixture(t);
  write(root, 'bin/groups.json', groups);
  write(root, 'bin/pnpm.cmd', '@type "%~dp0groups.json"\r\n');
  write(root, 'bin/pnpm', '#!/bin/sh\ncat "$(dirname "$0")/groups.json"\n');
  if (process.platform !== 'win32') chmodSync(join(root, 'bin/pnpm'), 0o755);
  for (const project of ['src/GitPadPlus.Core', 'tests/dotnet', 'apps/GitPadPlus.DevHost']) {
    write(root, `${project}/packages.lock.json`, {dependencies: {}});
  }
  write(root, 'pnpm-lock.yaml', 'synthetic fixture\n');
  write(root, 'patches/picomatch-provenance.json', {});
  return root;
}

test('portable inventory encodes npm PURL components and preserves scope separators', t => {
  const root = portableFixture(t, {});
  const names = ['plain-package', '@scope/package', '@scope/extra@name', 'percent%name', 'hash#name'];
  const groups = {MIT: names.map((name, index) => {
    const folder = `packages/${index}`;
    write(root, `${folder}/package.json`, {name, version: '1.0.0'});
    write(root, `${folder}/LICENSE`, 'Synthetic MIT fixture');
    return {name, versions: ['1.0.0'], paths: [join(root, folder)]};
  })};
  write(root, 'bin/groups.json', groups);
  const result = run(root, 'licenses.mjs');
  assert.equal(result.status, 0, result.stderr);
  const sbom = JSON.parse(readFileSync(join(root, 'artifacts/SBOM.spdx.json')));
  assert.deepEqual(sbom.packages.map(pkg => pkg.externalRefs[0].referenceLocator), [
    'pkg:npm/plain-package@1.0.0',
    'pkg:npm/%40scope/package@1.0.0',
    'pkg:npm/%40scope/extra%40name@1.0.0',
    'pkg:npm/percent%25name@1.0.0',
    'pkg:npm/hash%23name@1.0.0'
  ]);
});

test('portable inventory retains each npm version notice and metadata', t => {
  const root = portableFixture(t, {});
  const name = '@scope/multiple-versions';
  const versions = ['1.0.0', '2.0.0'];
  const paths = versions.map(version => {
    const folder = `packages/${version}`;
    write(root, `${folder}/package.json`, {
      name, version, author: `Author ${version}`,
      repository: {type: 'git', url: `https://example.invalid/${version}`}
    });
    write(root, `${folder}/LICENSE`, `Synthetic MIT notice for ${version}`);
    return join(root, folder);
  });
  write(root, 'packages/other/package.json', {name: 'other-package', version: versions[0]});
  write(root, 'bin/groups.json', {MIT: [{
    name, versions,
    paths: [join(root, 'missing'), join(root, 'packages/other'), ...paths.toReversed()]
  }]});
  const result = run(root, 'licenses.mjs');
  assert.equal(result.status, 0, result.stderr);
  const sbom = JSON.parse(readFileSync(join(root, 'artifacts/SBOM.spdx.json')));
  const {inventory} = JSON.parse(readFileSync(join(root, 'artifacts/license-inventory.json')));
  for (const version of versions) {
    const pkg = sbom.packages.find(item => item.name === name && item.versionInfo === version);
    assert.equal(pkg.copyrightText, `Author ${version}`);
    assert.equal(
      readFileSync(join(root, 'artifacts/third-party', pkg.SPDXID, 'LICENSE'), 'utf8'),
      `Synthetic MIT notice for ${version}`
    );
    assert.deepEqual(inventory.find(item => item.name === name && item.version === version).source,
      {type: 'git', url: `https://example.invalid/${version}`});
  }
});

for (const [description, metadata] of [
  ['wrong version', {name: 'requested-package', version: '1.0.0'}],
  ['wrong name', {name: 'another-package', version: '2.0.0'}]
]) {
  test(`portable inventory rejects an installed package with ${description}`, t => {
    const root = portableFixture(t, {});
    write(root, 'packages/installed/package.json', metadata);
    write(root, 'bin/groups.json', {MIT: [{
      name: 'requested-package', versions: ['2.0.0'], paths: [join(root, 'packages/installed')]
    }]});
    const result = run(root, 'licenses.mjs');
    assert.notEqual(result.status, 0, result.stdout);
    assert.match(result.stderr, /Missing installed package: requested-package@2\.0\.0/);
  });
}
