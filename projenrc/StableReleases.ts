import { components } from 'mrpj';
import type { ConstructProject, ConstructProjectOptions } from 'mrpj';

/**
 * A major version branch, with the versions it is built and supported with.
 */
export interface StableReleaseBranch extends Omit<components.MajorVersionBranch, 'supportedUntil'> {
  readonly cdkVersion: string;
  readonly minNodeVersion: string;
  readonly workflowNodeVersion?: string;
  readonly jsiiVersion?: string;
  readonly typescriptVersion?: string;
  readonly syntheticsVersion?: string;
  /**
   * The last day the branch is supported, or `true` if there is no end date yet.
   */
  readonly supportedUntil: Date | true;
}

/**
 * Releases several major versions from their own branches.
 * The settings of the current branch configure the project.
 */
export class StableReleases {
  private readonly current: StableReleaseBranch;

  public constructor(public readonly branch: string, public readonly branches: Record<string, StableReleaseBranch>) {
    const current = branches[branch];
    if (!current) {
      throw new Error(`Current branch must be defined as branch.\nGot: ${branch}\nAvailable: ${Object.keys(branches).sort().join(', ')}`);
    }
    this.current = current;
  }

  public get projectOptions(): Pick<ConstructProjectOptions, 'majorVersions' | 'cdkVersion' | 'jsiiVersion' | 'typescriptVersion' | 'workflowNodeVersion'> {
    return {
      majorVersions: {
        branch: this.branch,
        versionsFile: true,
        branches: Object.fromEntries(Object.entries(this.branches).map(([name, { supportedUntil, ...branch }]) => [name, {
          ...branch,
          supportedUntil: supportedUntil === true ? undefined : supportedUntil.toISOString().slice(0, 10),
        }])),
      },
      cdkVersion: this.current.cdkVersion,
      jsiiVersion: this.current.jsiiVersion,
      typescriptVersion: this.current.typescriptVersion,
      workflowNodeVersion: this.current.workflowNodeVersion ?? components.NodeVersion.specToVersion(this.current.minNodeVersion),
    };
  }

  public bind(project: ConstructProject) {
    project.addDevDeps(`@aws-cdk/aws-synthetics-alpha@${this.current.syntheticsVersion ?? `${this.current.cdkVersion}-alpha.0`}`);

    const versionsFile = components.VersionsFile.of(project);
    versionsFile?.addColumn('AWS CDK', this.column(branch => `^${branch.cdkVersion}`));
    versionsFile?.addColumn('Node.js', this.column(({ minNodeVersion }) => {
      const version = components.NodeVersion.specToVersion(minNodeVersion);
      return version === minNodeVersion ? `>= ${version}` : `${minNodeVersion}\n(currently >= ${version})`;
    }));
  }

  private column(cell: (branch: StableReleaseBranch) => string): Record<string, string> {
    return Object.fromEntries(Object.entries(this.branches).map(([name, branch]) => [name, cell(branch)]));
  }
}
