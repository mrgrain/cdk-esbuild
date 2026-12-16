import { existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join, relative } from 'path';
import { App, AssetStaging, NestedStack, Stack, Stage } from 'aws-cdk-lib';
import type { TypeScriptAssetProps } from '../src/asset';
import { TypeScriptAsset } from '../src/asset';
import { EsbuildProvider } from '../src/provider';

describe('bundle cache', () => {
  let workDir: string;
  let outdir: string;
  let buildProvider: EsbuildProvider;
  let buildSync: jest.SpyInstance;
  let currentApp: App;

  beforeEach(() => {
    workDir = mkdtempSync(join(tmpdir(), 'cdk-esbuild-cache-src-'));
    outdir = mkdtempSync(join(tmpdir(), 'cdk-esbuild-cache-out-'));
    writeFileSync(join(workDir, 'handler.ts'), 'export const handler = () => "one";');
    writeFileSync(join(workDir, 'tsconfig.json'), '{}');
    buildProvider = new EsbuildProvider();
    buildSync = jest.spyOn(buildProvider, 'buildSync');
  });

  afterEach(() => {
    delete process.env.SKIP_CACHE;
    rmSync(workDir, { recursive: true, force: true });
    rmSync(outdir, { recursive: true, force: true });
  });

  const synth = (props: Partial<TypeScriptAssetProps> = {}) => {
    // Every CLI synth is a new process, so CDK's in-memory staging cache would be empty
    AssetStaging.clearAssetHashCache();
    const app = new App({ outdir });
    const stack = new Stack(app, 'Stack');
    new TypeScriptAsset(stack, 'Asset', {
      entryPoints: 'handler.ts',
      buildOptions: { absWorkingDir: workDir, ...props.buildOptions },
      buildProvider,
      cache: true,
      ...props,
    });
    app.synth();
  };

  it('reuses the previous bundle when nothing changed', () => {
    synth();
    synth();

    expect(buildSync).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['a nested stack', (stack: Stack) => new NestedStack(stack, 'Nested')],
    ['a stack in a stage', () => new Stack(new Stage(currentApp, 'MyStage'), 'Staged')],
    ['a nested stack in a stage', () => new NestedStack(new Stack(new Stage(currentApp, 'MyStage'), 'Staged'), 'Nested')],
  ])('reuses the previous bundle in %s', (_name, makeScope) => {
    const synthIn = () => {
      AssetStaging.clearAssetHashCache();
      currentApp = new App({ outdir });
      const scope = makeScope(new Stack(currentApp, 'Stack'));
      new TypeScriptAsset(scope, 'Asset', {
        entryPoints: 'handler.ts',
        buildOptions: { absWorkingDir: workDir },
        buildProvider,
        cache: true,
      });
      currentApp.synth();
    };

    synthIn();
    synthIn();

    expect(buildSync).toHaveBeenCalledTimes(1);
  });

  it('bundles every time when cache is not enabled', () => {
    synth({ cache: false });
    synth({ cache: false });

    expect(buildSync).toHaveBeenCalledTimes(2);
    expect(buildSync).toHaveBeenCalledWith(expect.not.objectContaining({ metafile: expect.anything() }));
  });

  it('requests a metafile from the provider when enabled', () => {
    synth();

    expect(buildSync).toHaveBeenCalledWith(expect.objectContaining({ metafile: true }));
  });

  it('bundles again when an input file changed', () => {
    synth();
    writeFileSync(join(workDir, 'handler.ts'), 'export const handler = () => "two";');
    synth();

    expect(buildSync).toHaveBeenCalledTimes(2);
  });

  it('bundles again when SKIP_CACHE is set, and caches the new bundle', () => {
    synth();
    process.env.SKIP_CACHE = '1';
    synth();
    delete process.env.SKIP_CACHE;
    synth();

    expect(buildSync).toHaveBeenCalledTimes(2);
  });

  describe('cache file lookup', () => {
    // Newer versions of aws-cdk-lib write stack metadata to a separate file
    const metadataFile = () => {
      const manifest = JSON.parse(readFileSync(join(outdir, 'manifest.json'), 'utf-8'));
      const file = manifest.artifacts.Stack.additionalMetadataFile;
      return file ? { path: join(outdir, file), manifest: undefined } : { path: join(outdir, 'manifest.json'), manifest };
    };
    const readMetadata = () => {
      const { path, manifest } = metadataFile();
      return manifest ? manifest.artifacts.Stack.metadata : JSON.parse(readFileSync(path, 'utf-8'));
    };
    const writeMetadata = (metadata: any) => {
      const { path, manifest } = metadataFile();
      if (manifest) manifest.artifacts.Stack.metadata = metadata;
      writeFileSync(path, JSON.stringify(manifest ?? metadata));
    };
    const cacheEntry = (metadata: any) => metadata['/Stack/Asset']
      .find((entry: any) => entry.type === '@mrgrain/cdk-esbuild:v5:cache');

    it('reads the cache file recorded in the previous manifest', () => {
      synth();

      const metadata = readMetadata();
      const entry = cacheEntry(metadata);
      renameSync(join(outdir, entry.data), join(outdir, 'moved.json'));
      entry.data = 'moved.json';
      writeMetadata(metadata);
      synth();

      expect(buildSync).toHaveBeenCalledTimes(1);
    });

    it('bundles again when the previous manifest has no cache entry', () => {
      synth();
      rmSync(join(outdir, 'manifest.json'));
      synth();

      expect(buildSync).toHaveBeenCalledTimes(2);
    });

    it('ignores cache files outside the output directory', () => {
      synth();

      const metadata = readMetadata();
      const entry = cacheEntry(metadata);
      const outside = join(workDir, 'outside.json');
      renameSync(join(outdir, entry.data), outside);
      entry.data = relative(outdir, outside);
      writeMetadata(metadata);
      synth();

      expect(buildSync).toHaveBeenCalledTimes(2);
    });

    it('fails when the previous bundle was modified', () => {
      synth();

      const data = JSON.parse(readFileSync(join(outdir, cacheEntry(readMetadata()).data), 'utf-8'));
      const previousBundle = join(outdir, `asset.${data.assetHash}`);
      writeFileSync(join(previousBundle, 'index.js'), 'modified');

      expect(() => synth()).toThrow(/The cached bundle in .* has been modified since it was created/);
      expect(buildSync).toHaveBeenCalledTimes(1);
    });

    it('can bundle again with SKIP_CACHE after the previous bundle was modified', () => {
      synth();

      const data = JSON.parse(readFileSync(join(outdir, cacheEntry(readMetadata()).data), 'utf-8'));
      writeFileSync(join(outdir, `asset.${data.assetHash}`, 'index.js'), 'modified');
      process.env.SKIP_CACHE = '1';
      synth();

      expect(buildSync).toHaveBeenCalledTimes(2);
    });

    it('ignores cache files that are symlinks to outside the output directory', () => {
      synth();

      const cacheFile = join(outdir, cacheEntry(readMetadata()).data);
      const outside = join(workDir, 'outside.json');
      renameSync(cacheFile, outside);
      symlinkSync(outside, cacheFile);
      synth();

      expect(buildSync).toHaveBeenCalledTimes(2);
    });

    it('ignores an asset hash that is not a SHA-256 hash', () => {
      synth();

      const cacheFile = join(outdir, cacheEntry(readMetadata()).data);
      const data = JSON.parse(readFileSync(cacheFile, 'utf-8'));
      const previousBundle = `asset.${data.assetHash}`;
      mkdirSync(join(workDir, 'secret'));
      writeFileSync(join(workDir, 'secret', 'index.js'), 'secret');
      data.assetHash = `${data.assetHash}/../../${relative(outdir, join(workDir, 'secret'))}`;
      writeFileSync(cacheFile, JSON.stringify(data));
      synth();

      expect(buildSync).toHaveBeenCalledTimes(2);
      expect(existsSync(join(outdir, previousBundle))).toBe(true);
    });

    it('ignores a previous bundle that is a symlink to outside the output directory', () => {
      synth();

      const data = JSON.parse(readFileSync(join(outdir, cacheEntry(readMetadata()).data), 'utf-8'));
      const previousBundle = join(outdir, `asset.${data.assetHash}`);
      const outside = join(workDir, 'outside-bundle');
      renameSync(previousBundle, outside);
      symlinkSync(outside, previousBundle);
      synth();

      expect(buildSync).toHaveBeenCalledTimes(2);
    });

    it('does not follow symlinks in the previous bundle', () => {
      synth();

      const data = JSON.parse(readFileSync(join(outdir, cacheEntry(readMetadata()).data), 'utf-8'));
      const previousBundle = join(outdir, `asset.${data.assetHash}`);
      writeFileSync(join(workDir, 'secret.txt'), 'secret');
      symlinkSync(join(workDir, 'secret.txt'), join(previousBundle, 'secret.txt'));
      AssetStaging.clearAssetHashCache();
      const app = new App({ outdir });
      expect(() => new TypeScriptAsset(new Stack(app, 'Stack'), 'Asset', {
        entryPoints: 'handler.ts',
        buildOptions: { absWorkingDir: workDir },
        buildProvider,
        cache: true,
      })).toThrow(/has been modified/);

      expect(buildSync).toHaveBeenCalledTimes(1);
      // The modified bundle was staged before the check, but the symlink was copied as a link
      const copies = readdirSync(outdir)
        .filter((dir) => dir.startsWith('asset.') && dir !== `asset.${data.assetHash}`)
        .map((dir) => join(outdir, dir, 'secret.txt'))
        .filter((file) => existsSync(file));
      expect(copies.length).toBeGreaterThan(0);
      copies.forEach((file) => expect(lstatSync(file).isSymbolicLink()).toBe(true));
    });

    it('does not write the cache file through a symlinked cache directory', () => {
      const outside = mkdtempSync(join(tmpdir(), 'cdk-esbuild-cache-outside-'));
      symlinkSync(outside, join(outdir, 'cdk-esbuild-cache'));
      synth();

      expect(readdirSync(outside)).toEqual([]);
      rmSync(outside, { recursive: true, force: true });
    });
  });

  describe('cache key', () => {
    it('bundles again when build options changed', () => {
      synth();
      synth({ buildOptions: { absWorkingDir: workDir, minify: true } });

      expect(buildSync).toHaveBeenCalledTimes(2);
    });

    it('does not depend on the order of build options', () => {
      synth({ buildOptions: { absWorkingDir: workDir, minify: true, sourcemap: true } });
      synth({ buildOptions: { sourcemap: true, minify: true, absWorkingDir: workDir } });

      expect(buildSync).toHaveBeenCalledTimes(1);
    });

    it('bundles again when entry points changed', () => {
      writeFileSync(join(workDir, 'other.ts'), 'export const handler = () => "other";');
      synth();
      synth({ entryPoints: { index: 'handler.ts', other: 'other.ts' } });

      expect(buildSync).toHaveBeenCalledTimes(2);
    });

    it('bundles again when the esbuild version changed', () => {
      synth();
      jest.spyOn(buildProvider, 'esbuildVersion').mockReturnValue('0.0.0-other');
      synth();

      expect(buildSync).toHaveBeenCalledTimes(2);
    });

    it('bundles again when the cacheKey changed', () => {
      synth({ cacheKey: 'one' });
      synth({ cacheKey: 'one' });
      synth({ cacheKey: 'two' });

      expect(buildSync).toHaveBeenCalledTimes(2);
    });

    describe('copyDir', () => {
      beforeEach(() => {
        mkdirSync(join(workDir, 'static'));
        writeFileSync(join(workDir, 'static', 'a.txt'), 'a');
      });

      it('reuses the previous bundle when copyDir sources are unchanged', () => {
        synth({ copyDir: 'static' });
        synth({ copyDir: 'static' });

        expect(buildSync).toHaveBeenCalledTimes(1);
      });

      it('bundles again when a copyDir file changed', () => {
        synth({ copyDir: 'static' });
        writeFileSync(join(workDir, 'static', 'a.txt'), 'changed');
        synth({ copyDir: 'static' });

        expect(buildSync).toHaveBeenCalledTimes(2);
      });

      it('bundles again when a copyDir file was added', () => {
        synth({ copyDir: 'static' });
        mkdirSync(join(workDir, 'static', 'nested'));
        writeFileSync(join(workDir, 'static', 'nested', 'b.txt'), 'b');
        synth({ copyDir: 'static' });

        expect(buildSync).toHaveBeenCalledTimes(2);
      });

      it('bundles again when a copyDir file was removed', () => {
        writeFileSync(join(workDir, 'static', 'b.txt'), 'b');
        synth({ copyDir: 'static' });
        rmSync(join(workDir, 'static', 'b.txt'));
        synth({ copyDir: 'static' });

        expect(buildSync).toHaveBeenCalledTimes(2);
      });

      it('bundles again when the copyDir option changed', () => {
        synth({ copyDir: 'static' });
        synth({ copyDir: { assets: 'static' } });

        expect(buildSync).toHaveBeenCalledTimes(2);
      });
    });
  });

  describe('cacheInputs', () => {
    it('reuses the previous bundle when cache inputs are unchanged', () => {
      synth({ cacheInputs: ['tsconfig.json'] });
      synth({ cacheInputs: ['tsconfig.json'] });

      expect(buildSync).toHaveBeenCalledTimes(1);
    });

    it('bundles again when a cache input changed', () => {
      synth({ cacheInputs: ['tsconfig.json'] });
      writeFileSync(join(workDir, 'tsconfig.json'), '{ "compilerOptions": {} }');
      synth({ cacheInputs: ['tsconfig.json'] });

      expect(buildSync).toHaveBeenCalledTimes(2);
    });

    it('bundles again when a missing cache input is created', () => {
      synth({ cacheInputs: ['package-lock.json'] });
      synth({ cacheInputs: ['package-lock.json'] });
      writeFileSync(join(workDir, 'package-lock.json'), '{}');
      synth({ cacheInputs: ['package-lock.json'] });

      expect(buildSync).toHaveBeenCalledTimes(2);
    });

    it('bundles again when a cache input is added to the list', () => {
      synth();
      synth({ cacheInputs: ['tsconfig.json'] });

      expect(buildSync).toHaveBeenCalledTimes(2);
    });

    it('includes buildOptions.tsconfig', () => {
      const props = { buildOptions: { absWorkingDir: workDir, tsconfig: 'tsconfig.json' } };
      synth(props);
      writeFileSync(join(workDir, 'tsconfig.json'), '{ "compilerOptions": {} }');
      synth(props);
      synth(props);

      expect(buildSync).toHaveBeenCalledTimes(2);
    });
  });
});
