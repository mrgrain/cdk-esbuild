import { createHash } from 'crypto';
import { lstatSync, mkdirSync, readdirSync, readFileSync, realpathSync, statSync, writeFileSync } from 'fs';
import { isAbsolute, join, relative, resolve } from 'path';
import type { ILocalBundling } from 'aws-cdk-lib';
import {
  DockerImage,
  FileSystem,
  Stage,
  SymlinkFollowMode,
} from 'aws-cdk-lib';
import type { Construct } from 'constructs';
import { Node } from 'constructs';
import type { BundlerProps, EntryPoints } from './bundler';
import type { BuildOptions } from './esbuild-types';
import { timer } from './private/timer';
import type { IBuildProvider } from './provider';
import { EsbuildProvider } from './provider';

/**
 * Directory in the cloud assembly output directory that holds the cache files.
 * @internal
 */
export const CACHE_DIR = 'cdk-esbuild-cache';

/**
 * Construct metadata type that records the path of an asset's cache file.
 * @internal
 */
export const CACHE_METADATA_TYPE = '@mrgrain/cdk-esbuild:v5:cache';

/**
 * Recorded instead of a hash for cache inputs that don't exist.
 * @internal
 */
export const MISSING_FILE = 'missing';

/**
 * Asset hashes are SHA-256 hex digests, also when a custom `assetHash` is provided.
 */
const ASSET_HASH = /^[a-f0-9]{64}$/;

/**
 * Resolve `path` relative to `root` and follow all symlinks.
 * Returns the real path if it is strictly inside the real path of `root`, otherwise nothing.
 */
function realPathInside(root: string, path: string): string | undefined {
  try {
    const realRoot = realpathSync(root);
    const realPath = realpathSync(resolve(root, path));
    const fromRoot = relative(realRoot, realPath);
    if (!fromRoot || fromRoot.startsWith('..') || isAbsolute(fromRoot)) return undefined;
    return realPath;
  } catch {
    return undefined;
  }
}

function isSymlink(path: string): boolean {
  try {
    return lstatSync(path).isSymbolicLink();
  } catch {
    return false;
  }
}

/**
 * Everything besides input files that determines the bundle.
 * @internal
 */
export interface ConfigHashProps {
  readonly entryPoints: EntryPoints;
  readonly buildOptions: BuildOptions;
  readonly buildProvider?: IBuildProvider;
  readonly copyDir?: BundlerProps['copyDir'];
  readonly cacheKey?: string;
}

/**
 * Compute a hash of everything besides input files that determines the bundle.
 *
 * The esbuild version is only known for `EsbuildProvider`.
 * @internal
 */
export function configHash(props: ConfigHashProps): string {
  const provider = props.buildProvider ?? EsbuildProvider.defaultBuildProvider();
  const esbuildVersion = provider instanceof EsbuildProvider ? provider.esbuildVersion() : undefined;

  return createHash('sha256').update(stableStringify({
    cacheKey: props.cacheKey,
    entryPoints: props.entryPoints,
    buildOptions: props.buildOptions,
    esbuildVersion,
    copyDir: props.copyDir,
  })).digest('hex');
}

/**
 * List all files in `copyDir` sources, relative to `absWorkingDir`.
 * @internal
 */
export function copyDirFiles(absWorkingDir: string, copyDir: BundlerProps['copyDir']): string[] {
  return copyDirSources(copyDir).flatMap((src) => {
    const dir = resolve(absWorkingDir, src);
    try {
      return readdirSync(dir, { recursive: true, encoding: 'utf-8' })
        .filter((file) => statSync(join(dir, file)).isFile())
        .map((file) => join(src, file));
    } catch {
      return [];
    }
  });
}

function copyDirSources(copyDir: BundlerProps['copyDir']): string[] {
  if (!copyDir) return [];
  if (typeof copyDir === 'string') return [copyDir];
  if (Array.isArray(copyDir)) return copyDir;
  return Object.values(copyDir).flat();
}

/**
 * `JSON.stringify` with object keys sorted, so that the result doesn't depend on property order.
 */
function stableStringify(value: unknown): string {
  return JSON.stringify(value, (_key, val) => {
    if (val && typeof val === 'object' && !Array.isArray(val)) {
      return Object.fromEntries(Object.keys(val).sort().map((k) => [k, val[k]]));
    }
    return val;
  });
}

/**
 * Hash a file for the bundle cache, or return `MISSING_FILE` if it can't be read.
 * @internal
 */
export function hashCacheInput(absWorkingDir: string, file: string): string {
  try {
    return createHash('sha256').update(readFileSync(resolve(absWorkingDir, file))).digest('hex');
  } catch {
    return MISSING_FILE;
  }
}

/**
 * Hash a list of additional cache input files.
 * @internal
 */
export function hashCacheInputs(absWorkingDir: string, files: string[]): Record<string, string> {
  return Object.fromEntries(files.map((file) => [file, hashCacheInput(absWorkingDir, file)]));
}

/**
 * Cached bundle data from a previous build.
 * @internal
 */
export interface BundlingCache {
  readonly assetHash: string;
  readonly configHash: string;
  readonly inputs: Record<string, string>;
}

/**
 * Reads and writes cached bundle state in the output directory of the cloud assembly.
 *
 * Each asset has its own cache file in `CACHE_DIR`.
 * The path of that file is recorded as construct metadata on the asset,
 * and the next synth reads the previous manifest to find it.
 * @internal
 */
export class AssetCache {
  /**
   * Construct metadata from the previous manifest, read at most once per stage.
   * Keyed by stage so that a new app synthesizing into the same output directory reads the latest manifest.
   */
  private static metadataCache = new WeakMap<Stage, Record<string, Array<{ type: string; data?: unknown }>>>();

  /**
   * Read the construct metadata of all artifacts in the previous manifest of a stage.
   *
   * Newer versions of aws-cdk-lib write stack metadata to a separate file referenced by `additionalMetadataFile`.
   */
  private static readMetadata(stage: Stage): Record<string, Array<{ type: string; data?: unknown }>> {
    const cached = this.metadataCache.get(stage);
    if (cached) return cached;

    const metadata: Record<string, Array<{ type: string; data?: unknown }>> = {};
    const readJson = (file: string | undefined) => {
      const path = file && realPathInside(stage.outdir, file);
      return path ? JSON.parse(readFileSync(path, 'utf-8')) : undefined;
    };

    try {
      const manifest = readJson('manifest.json');
      for (const artifact of Object.values<any>(manifest?.artifacts ?? {})) {
        const additional = typeof artifact?.additionalMetadataFile === 'string' ? readJson(artifact.additionalMetadataFile) : undefined;
        for (const source of [artifact?.metadata, additional]) {
          for (const [path, entries] of Object.entries<any>(source ?? {})) {
            if (Array.isArray(entries)) metadata[path] = [...(metadata[path] ?? []), ...entries];
          }
        }
      }
    } catch {
      // Unreadable previous manifest, bundle again
    }

    this.metadataCache.set(stage, metadata);
    return metadata;
  }

  /**
   * Find the cache file recorded for an asset in the previous manifest of its stage.
   *
   * Metadata of constructs in a nested stack is recorded on the parent stack,
   * so all stacks of the stage are searched for the asset's construct path.
   */
  private static recordedCacheFile(stage: Stage, constructPath: string): string | undefined {
    const entries = this.readMetadata(stage)[`${Node.PATH_SEP}${constructPath}`];
    const file = entries?.find((entry) => entry?.type === CACHE_METADATA_TYPE)?.data;
    if (typeof file !== 'string') return undefined;

    // Only accept files inside the output directory, also after following symlinks
    return realPathInside(stage.outdir, file);
  }

  /**
   * Record the cache data of a newly staged asset.
   *
   * The cache file is written to `CACHE_DIR` in the output directory of the asset's stage,
   * named after a hash of the asset's construct path.
   * Its path, relative to the output directory, is added to the asset as construct metadata.
   */
  static save(asset: Construct, bundle: BundlingCache): void {
    const stage = Stage.of(asset);
    if (!stage) return;

    const name = createHash('sha256').update(asset.node.path).digest('hex');
    const file = join(CACHE_DIR, `${name}.json`);
    const cacheDir = join(stage.outdir, CACHE_DIR);
    const absFile = join(stage.outdir, file);

    // Don't write through symlinks, they could point anywhere
    if (isSymlink(cacheDir) || isSymlink(absFile)) return;

    mkdirSync(cacheDir, { recursive: true });
    writeFileSync(absFile, JSON.stringify(bundle));
    asset.node.addMetadata(CACHE_METADATA_TYPE, file);
  }

  /**
   * Attempt to load a cached bundle for the given scope and id.
   *
   * Returns nothing if `CDK_DEBUG` or `SKIP_CACHE` is set.
   * The asset is then bundled again and the new result is cached.
   */
  static for(scope: Construct, id: string): AssetCache | undefined {
    if (process.env.CDK_DEBUG || process.env.SKIP_CACHE) return undefined;

    try {
      const stage = Stage.of(scope);
      if (!stage) return undefined;

      const file = this.recordedCacheFile(stage, `${scope.node.path}${Node.PATH_SEP}${id}`);
      if (!file) return undefined;

      const data = JSON.parse(readFileSync(file, 'utf-8'));
      if (typeof data?.assetHash !== 'string' || !ASSET_HASH.test(data.assetHash) || !data?.configHash || !data?.inputs) {
        return undefined;
      }

      // Staged assets are in the output directory of the root stage, also for nested stages
      const previousOutputDir = realPathInside(stage.assetOutdir, `asset.${data.assetHash}`);
      if (!previousOutputDir) return undefined;

      return new AssetCache(previousOutputDir, {
        assetHash: data.assetHash,
        configHash: data.configHash,
        inputs: data.inputs,
      });
    } catch {
      // Unreadable cache file, bundle again
    }
    return undefined;
  }

  private constructor(
    /** Real path of the previous bundle, inside the asset output directory */
    public readonly previousOutputDir: string,
    public readonly bundle: BundlingCache,
  ) {}

  /**
   * Check if the cached bundle is still fresh.
   *
   * The config hash must match and all recorded input files must be unchanged.
   * Every additional cache input must have been recorded with the previous bundle.
   * Otherwise the list of cache inputs has changed and the bundle is considered stale.
   */
  isFresh(absWorkingDir: string, currentConfigHash: string, additionalInputs: string[] = []): boolean {
    if (currentConfigHash !== this.bundle.configHash) return false;

    if (!additionalInputs.every((file) => file in this.bundle.inputs)) return false;

    return Object.entries(this.bundle.inputs).every(([file, hash]) => hashCacheInput(absWorkingDir, file) === hash);
  }
}

/**
 * A bundler that reuses a previous build output.
 * @internal
 */
export class CachedAssetBundler {
  public readonly local: ILocalBundling;
  public readonly image = DockerImage.fromRegistry('scratch');
  public readonly inputFiles: Record<string, string>;

  constructor(private readonly cache: AssetCache, private readonly assetPath: string) {
    this.inputFiles = cache.bundle.inputs;
    this.local = {
      tryBundle: (outputDir: string): boolean => {
        const t = timer('cached bundling');
        process.stderr.write(`Reusing cached asset ${this.assetPath}...\n`);
        const previousOutputDir = this.cache.previousOutputDir;
        if (previousOutputDir !== realpathSync(outputDir)) {
          // esbuild doesn't create symlinks, so a previous bundle never needs them followed
          FileSystem.copyDirectory(previousOutputDir, outputDir, { follow: SymlinkFollowMode.NEVER });
        }
        t.stop();
        return true;
      },
    };
  }
}
