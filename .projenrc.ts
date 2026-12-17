import { components, ConstructProject } from 'mrpj';
import { github, vscode } from 'projen';
import type { SourceFile } from 'ts-morph';
import { TypeScriptSourceFile, WordmarkReadme } from './projenrc';
import { Esbuild } from './src/private/esbuild-source';

const projenBuilderAppForGo = github.GithubCredentials.fromApp({
  environment: 'automation',
  clientIdSecret: 'PROJEN_APP_CLIENT_ID',
  permissions: { contents: github.workflows.AppPermission.WRITE },
  owner: '${{ github.repository_owner }}',
  repositories: ['cdk-esbuild-go'],
});

const project = new ConstructProject({
  repo: 'mrgrain/cdk-esbuild',
  automationAppName: 'projen-builder',
  upgrades: components.DependencyUpgrades.combined(),

  // Project info
  description:
    'CDK constructs for esbuild, an extremely fast JavaScript bundler',
  keywords: [
    'aws-cdk',
    'bundler',
    'cdk',
    'constructs',
    'esbuild',
    'lambda',
    's3',
    's3-deployment',
    'static website',
  ],
  constructsVersion: '10.5.0',
  authorName: 'Moritz Kornher',
  authorAddress: '',
  authorEmail: 'mail@moritzkornher.de',
  copyrightOwner: 'Moritz Kornher',

  // Testing
  jestOptions: {
    jestConfig: {
      testPathIgnorePatterns: ['/node_modules/', '/examples/'],
      coveragePathIgnorePatterns: ['/node_modules/', '/examples/'],
    },
  },

  // Integration tests
  integrationTests: {
    python: {
      cdkVersion: '2.84.0',
    },
    go: {
      goVersion: '1.26.0',
      cdkVersion: '2.239.0',
    },
  },
  testLatestPeerDependencies: true,

  // Release
  release: true,
  majorVersions: {
    branch: 'v5',
    versionsFile: true,
    branches: {
      v5: {
        majorVersion: 5,
        minCdkVersion: '2.51.0',
        minNodeVersion: 'lts/-2',
        releaseSchedule: '0 5 1,15 * *',
        npmDistTags: ['cdk-v2'],
        jsiiVersion: '6.0.x',
        typescriptVersion: '6.0.x',
      },
      v4: {
        majorVersion: 4,
        minCdkVersion: '2.12.0',
        minNodeVersion: '14',
        workflowNodeVersion: '16.x', // should be 14.x but that version doesn't build anymore
        releaseSchedule: '0 5 15 * *',
        jsiiVersion: '1.x',
        typescriptVersion: '4.9.x',
        supportedUntil: new Date('2024-12-01'),
      },
      v3: {
        majorVersion: 3,
        minCdkVersion: '2.0.0',
        minNodeVersion: '14',
        workflowNodeVersion: '16.x', // should be 14.x but that version doesn't build anymore
        releaseSchedule: '0 5 15 * *',
        jsiiVersion: '1.x',
        typescriptVersion: '4.9.x',
        supportedUntil: new Date('2024-02-01'),
      },
      v2: {
        majorVersion: 2,
        minCdkVersion: '1.99.0',
        minNodeVersion: '14',
        npmDistTags: ['cdk-v1'],
        supportedUntil: new Date('2023-06-01'),
      },
      v1: {
        majorVersion: 1,
        minCdkVersion: '1.99.0',
        minNodeVersion: '12',
        supportedUntil: new Date('2021-11-21'),
      },
    },
  },
  publishToPypi: {
    distName: 'mrgrain.cdk-esbuild',
    module: 'mrgrain.cdk_esbuild',
  },
  publishToNuget: {
    dotNetNamespace: 'Mrgrain.CdkEsbuild',
    packageId: 'Mrgrain.CdkEsbuild',
    iconUrl: 'https://raw.githubusercontent.com/mrgrain/cdk-esbuild/main/images/logo.png',
  },
  publishToGo: {
    moduleName: 'github.com/mrgrain/cdk-esbuild-go',
    packageName: 'cdkesbuild',
    githubCredentials: projenBuilderAppForGo,
  },
  publishToMaven: {
    mavenServerId: 'central-ossrh',
    mavenGroupId: 'io.github.mrgrain',
    mavenArtifactId: 'cdkesbuild',
    javaPackage: 'io.github.mrgrain.cdkesbuild',
  },
  catalog: {
    twitter: '@mrgrain',
  },

  // Dependencies
  devDeps: [
    '@types/eslint',
    Esbuild.spec,
    'jest-mock',
    'ts-morph',
    'mrpj@^0.8.1 <1.0.0',
  ],

  // The minimum Node.js version is only documented, package managers shouldn't enforce it
  setNodeEngineVersion: false,

  // No exports map, it would block deep imports that users might rely on
  exportMap: false,

  // Code examples in the README use Node.js APIs
  rosettaExampleDependencies: {
    '@types/node': '^20',
  },

  // Ignore files
  gitignore: [
    '.npmrc',
    '*.gz',
    '*.zip',
    'cdk.out',
    '.cdk.staging',
    'examples/template',
    '!/examples/**',
  ],
  npmIgnoreOptions: {
    ignorePatterns: [
      '.npmrc',
      '.versionrc',
      '*.tgz',
      '*.gz',
      '*.zip',
      'cdk.out',
      '.cdk.staging',
      '/examples',
      '.vscode',
      '/images',
    ],
  },
});

// Synthetics canaries are tested with the alpha module of the minimum CDK version
project.addDevDeps(`@aws-cdk/aws-synthetics-alpha@${project.cdkVersion.replace(/^\^/, '')}-alpha.0`);

// npm dist-tags in VERSIONS.md
const majorVersions = components.MajorVersions.of(project);
const branches = Object.entries(majorVersions?.branches ?? {});
const latestBranch = branches.reduce((a, b) => (b[1].majorVersion > a[1].majorVersion ? b : a))[0];
const branchWithTag = (tag: string) => branches.find(([, b]) => b.npmDistTags?.includes(tag))?.[0];
components.VersionsFile.of(project)?.addContent(`## Tags on npm

| Tag         | Description                                          | Major version | Will the version change?     |
| ----------- | ---------------------------------------------------- | ------------- | ---------------------------- |
| \`latest\`    | The latest stable release of the package             | \`${latestBranch}\`          | Yes, with new major versions |
| \`latest-v*\` | The latest stable release of each major version      | n/a           | No                           |
| \`cdk-v2\`    | The latest stable release compatible with AWS CDK v2 | \`${branchWithTag('cdk-v2')}\`          | Yes, with new major versions |
| \`cdk-v1\`    | The latest stable release compatible with AWS CDK v1 | \`${branchWithTag('cdk-v1')}\`          | No                           |`);

// Go does not compile when using older versions with the current constructs requirement
// @TODO remove when releasing v6 and upping the minium CDK requirement
project.tasks.tryFind('package:go')?.env('JSII_BUILD_GO', '0');

// Wordmark images in README
new WordmarkReadme(project, { altText: 'cdk-esbuild' });

// eslint
project.eslint?.addRules({
  '@typescript-eslint/member-ordering': 'off',
});
project.eslint?.addIgnorePattern('examples/');


// VSCode config
const editor = project.vscode!;
editor.settings.addSettings({
  'editor.formatOnSave': true,
  'editor.defaultFormatter': 'esbenp.prettier-vscode',
  'jest.autoRun': 'off',
  'jest.jestCommandLine': './node_modules/.bin/jest',
  'svg.preview.background': 'dark-transparent',
  'python.formatting.provider': 'black',
});
editor.settings.addSetting('editor.defaultFormatter', 'jock.svg', 'svg');
editor.launchConfiguration.addConfiguration(
  {
    type: 'node',
    name: 'vscode-jest-tests.v2',
    request: 'launch',
    internalConsoleOptions: vscode.InternalConsoleOptions.NEVER_OPEN,
    program: '${workspaceFolder}/node_modules/.bin/jest',
    args: [
      '--runInBand',
      '--watchAll=false',
      '--testNamePattern',
      '${jest.testNamePattern}',
      '--runTestsByPath',
      '${jest.testFile}',
    ],
    console: vscode.Console.INTEGRATED_TERMINAL,
    disableOptimisticBPs: true,
    cwd: '${workspaceFolder}',
  });


// esbuild
project.tryFindObjectFile('package.json')?.addOverride('optionalDependencies', {
  [Esbuild.name]: Esbuild.version,
});
project.eslint?.addOverride({
  files: ['src/esbuild-types.ts'],
  rules: { 'max-len': ['off'] },
});

new TypeScriptSourceFile(project, 'src/esbuild-types.ts', {
  source: 'node_modules/esbuild/lib/main.d.ts',
  editGitignore: false,
  transformer: (esbuildTypes: SourceFile) => {
    const property = (interfaceName: string, propertyName: string) =>
      esbuildTypes.getInterface(interfaceName)?.getProperty(propertyName);

    for (const name of ['CommonOptions', 'BuildOptions', 'TransformOptions', 'OutputFile']) {
      esbuildTypes.getInterface(name)?.getProperties().forEach(p => p.setIsReadonly(true));
    }
    for (const name of ['entryPoints', 'stdin', 'plugins']) {
      property('BuildOptions', name)?.remove();
    }
    property('CommonOptions', 'mangleProps')?.setType('any');
    property('CommonOptions', 'reserveProps')?.setType('any');
    property('InitializeOptions', 'wasmModule')?.setType('any');

    const compileOptions = esbuildTypes.addInterface({
      name: 'CompilerOptions',
      isExported: true,
      properties: [
        ['alwaysStrict', 'boolean'],
        ['baseUrl', 'string'],
        ['experimentalDecorators', 'boolean'],
        ['importsNotUsedAsValues', "'remove' | 'preserve' | 'error'"],
        ['jsx', "'preserve' | 'react-native' | 'react' | 'react-jsx' | 'react-jsxdev'"],
        ['jsxFactory', 'string'],
        ['jsxFragmentFactory', 'string'],
        ['jsxImportSource', 'string'],
        ['paths', 'Record<string, string[]>'],
        ['preserveValueImports', 'boolean'],
        ['strict', 'boolean'],
        ['target', 'string'],
        ['useDefineForClassFields', 'boolean'],
        ['verbatimModuleSyntax', 'boolean'],
      ].map(([name, type]) => ({
        name,
        isReadonly: true,
        hasQuestionToken: true,
        type,
      })),
    });

    property('TsconfigRaw', 'compilerOptions')
      ?.setType(compileOptions.getName())
      ?.setIsReadonly(true);
  },
});

// Synth project
project.synth();
