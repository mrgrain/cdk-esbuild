import { existsSync, readdirSync, readFileSync } from 'fs';
import { join, resolve } from 'path';
import {
  Canary,
  Runtime as SyntheticsRuntime,
  Test,
} from '@aws-cdk/aws-synthetics-alpha';
import { App, Stack, Stage } from 'aws-cdk-lib';
import { Function, Runtime as LambdaRuntime } from 'aws-cdk-lib/aws-lambda';
import { TypeScriptCode } from '../src/code';
import { EsbuildProvider } from '../src/provider';

const buildProvider = new EsbuildProvider();
const buildSyncSpy = jest.spyOn(buildProvider, 'buildSync');

describe('code', () => {
  describe('entrypoint is an absolute path', () => {
    describe('outside of the esbuild working dir', () => {
      it('should throw an exception', () => {
        expect(() => {
          const stack = new Stack();

          const code = new TypeScriptCode('/project/index.js');

          new Function(stack, 'MyFunction', {
            runtime: LambdaRuntime.NODEJS_14_X,
            handler: 'index.handler',
            code,
          });
        }).toThrow(
          /MyFunction\/TypeScriptCode: Entry points must be part of the working directory/,
        );
      });
    });

    describe('within the esbuild working dir', () => {
      it('should be fine and rewrite the entrypoint', () => {
        expect(() => {
          const stack = new Stack();

          // require.resolve() will return an absolute path
          const code = new TypeScriptCode(require.resolve('./fixtures/handlers/ts-handler'), {
            buildProvider,
          });

          new Function(stack, 'MyFunction', {
            runtime: LambdaRuntime.NODEJS_14_X,
            handler: 'index.handler',
            code,
          });
        }).not.toThrow();

        expect(buildSyncSpy).toHaveBeenCalledWith(
          expect.objectContaining({
            entryPoints: ['test/fixtures/handlers/ts-handler.ts'],
          }),
        );
      });
    });
  });

  describe('using a custom hash', () => {
    it('does not throw', () => {
      expect(() => {
        const stack = new Stack();

        const assetHash = 'abcdefghij1234567890';
        const code = new TypeScriptCode('fixtures/handlers/ts-handler.ts', {
          assetHash,
          buildOptions: { absWorkingDir: resolve(__dirname) },
        });

        new Function(stack, 'MyFunction', {
          runtime: LambdaRuntime.NODEJS_14_X,
          handler: 'index.handler',
          code,
        });
      }).not.toThrow();
    });
  });

  describe('TypeScriptCode can be used', () => {
    it('should not throw', () => {
      expect(() => {
        const stack = new Stack();

        const code = new TypeScriptCode('fixtures/handlers/js-handler.js', {
          buildOptions: { absWorkingDir: resolve(__dirname) },
        });

        new Function(stack, 'MyFunction', {
          runtime: LambdaRuntime.NODEJS_14_X,
          handler: 'index.handler',
          code,
        });
      }).not.toThrow();
    });
  });

  describe('Map can be used for entry points', () => {
    it('should not throw', () => {
      expect(() => {
        const stack = new Stack();

        const code = new TypeScriptCode(
          { handler: 'fixtures/handlers/js-handler.js' },
          {
            buildOptions: { absWorkingDir: resolve(__dirname) },
          },
        );

        new Function(stack, 'MyFunction', {
          runtime: LambdaRuntime.NODEJS_14_X,
          handler: 'index.handler',
          code,
        });
      }).not.toThrow();
    });
  });

  describe('Given a custom build function', () => {
    it('should call my build function', () => {
      expect(() => {
        const stack = new Stack();

        const code = new TypeScriptCode('fixtures/handlers/ts-handler.ts', {
          buildOptions: { absWorkingDir: resolve(__dirname) },
          buildProvider,
        });

        new Function(stack, 'MyFunction', {
          runtime: LambdaRuntime.NODEJS_14_X,
          handler: 'index.handler',
          code,
        });
      }).not.toThrow();

      expect(buildSyncSpy).toHaveBeenCalledWith(
        expect.objectContaining({
          entryPoints: ['fixtures/handlers/ts-handler.ts'],
        }),
      );
    });
  });

  describe('Given an incorrect entrypoint', () => {
    it('will report build failures', () => {
      expect(() => {
        const code = new TypeScriptCode('fixtures/handlers/invalid-handler.js', {
          buildOptions: { absWorkingDir: resolve(__dirname) },
        });

        new Function(new Stack(), 'MyFunction', {
          runtime: LambdaRuntime.NODEJS_14_X,
          handler: 'index.handler',
          code,
        });
      }).toThrow('Esbuild failed to bundle fixtures/handlers/invalid-handler.js');
    });
  });
});

describe('AWS Lambda', () => {
  describe('TypeScriptCode can be used in Lambda Function', () => {
    it('should not throw', () => {
      expect(() => {
        const stack = new Stack();

        const code = new TypeScriptCode('fixtures/handlers/ts-handler.ts', {
          buildOptions: { absWorkingDir: resolve(__dirname) },
        });

        new Function(stack, 'MyFunction', {
          runtime: LambdaRuntime.NODEJS_14_X,
          handler: 'index.handler',
          code,
        });
      }).not.toThrow();
    });
  });
});

describe('Amazon CloudWatch Synthetics', () => {
  describe('TypeScriptCode can be used in Synthetics Test', () => {
    it('should not throw', () => {
      expect(() => {
        const stack = new Stack();

        const code = new TypeScriptCode('fixtures/handlers/ts-handler.ts', {
          buildOptions: { absWorkingDir: resolve(__dirname) },
        });

        const test = Test.custom({
          code,
          handler: 'index.handler',
        });

        new Canary(stack, 'MyCanary', {
          test,
          runtime: SyntheticsRuntime.SYNTHETICS_NODEJS_PUPPETEER_3_2,
        });
      }).not.toThrow();
    });
  });
});

describe('multiple Code in the same scope', () => {
  it('does not throw', () => {
    const stack = new Stack();

    const codeOne = new TypeScriptCode('fixtures/handlers/ts-handler.ts', {
      buildOptions: { absWorkingDir: resolve(__dirname) },
    });

    const codeTwo = new TypeScriptCode('fixtures/handlers/ts-handler.ts', {
      buildOptions: { absWorkingDir: resolve(__dirname) },
    });

    codeOne.bind(stack);
    codeTwo.bind(stack);
  });
});

describe('bundle cache', () => {
  const readCacheFiles = (stack: Stack) => {
    const dir = join(Stage.of(stack)!.outdir, 'cdk-esbuild-cache');
    return existsSync(dir) ? readdirSync(dir).map((file) => JSON.parse(readFileSync(join(dir, file), 'utf-8'))) : [];
  };

  const addFunction = (stack: Stack, cache?: boolean) => new Function(stack, 'MyFunction', {
    runtime: LambdaRuntime.NODEJS_14_X,
    handler: 'index.handler',
    code: new TypeScriptCode('fixtures/handlers/ts-handler.ts', {
      buildOptions: { absWorkingDir: resolve(__dirname) },
      cache,
    }),
  });

  it('should not record cache data by default', () => {
    const stack = new Stack();
    addFunction(stack);

    expect(readCacheFiles(stack)).toEqual([]);
  });

  it('should record input files when enabled', () => {
    const stack = new Stack();
    addFunction(stack, true);

    const [data] = readCacheFiles(stack);
    expect(data.assetHash).toBeDefined();
    expect(data.inputs['fixtures/handlers/ts-handler.ts']).toMatch(/^[a-f0-9]{64}$/);
  });

  it('should not write cache data into the cloud assembly manifest', () => {
    const app = new App();
    const stack = new Stack(app, 'Stack');
    addFunction(stack, true);

    const manifest = readFileSync(join(app.synth().directory, 'manifest.json'), 'utf-8');
    expect(manifest).not.toContain('ts-handler.ts');
  });

  it('should record the cache file path as metadata', () => {
    const app = new App();
    const stack = new Stack(app, 'Stack');
    addFunction(stack, true);

    const assembly = app.synth();
    const entries = Object.values(assembly.getStackArtifact(stack.artifactId).manifest.metadata ?? {}).flat();
    const entry = entries.find((m) => m.type === '@mrgrain/cdk-esbuild:v5:cache');
    expect(entry?.data).toMatch(/^cdk-esbuild-cache\/[a-f0-9]{64}\.json$/);
    expect(existsSync(join(assembly.directory, entry!.data as string))).toBe(true);
  });
});
