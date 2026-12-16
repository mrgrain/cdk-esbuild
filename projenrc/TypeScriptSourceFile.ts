import type { FileBaseOptions, Project as ProjenProject, Task } from 'projen';
import { FileBase, javascript } from 'projen';
import type { SourceFile } from 'ts-morph';
import { Project } from 'ts-morph';

interface TypeScriptSourceFileOptions extends Omit<FileBaseOptions, 'readonly'> {
  source: string;
  transformer?: (sourcefile: SourceFile) => void;
}

/**
 * A TypeScript file generated from another TypeScript file, optionally transformed with ts-morph.
 * The result is formatted with eslint.
 */
export class TypeScriptSourceFile extends FileBase {
  private readonly lintTask: Task;

  constructor(project: ProjenProject, filePath: string, private readonly options: TypeScriptSourceFileOptions) {
    super(project, filePath, { ...options, readonly: false });

    this.lintTask = project.tasks.tryFind('lint:ts') ?? project.addTask('lint:ts', {
      exec: 'npx eslint --ext .ts --fix $@',
      receiveArgs: true,
      env: {
        ESLINT_USE_FLAT_CONFIG: 'false',
      },
    });

    javascript.Eslint.of(project)?.addOverride({
      files: [filePath],
      rules: {
        '@stylistic/max-len': 'off',
      },
    });
  }

  protected synthesizeContent(): string {
    const sourceFile = new Project().addSourceFileAtPath(this.options.source);
    this.options.transformer?.(sourceFile);

    return [`// ${this.marker}`, '', sourceFile.getFullText()].join('\n');
  }

  public postSynthesize() {
    super.postSynthesize();

    try {
      this.project.tasks.runTask(this.lintTask.name, [this.absolutePath]);
    } catch (error: any) {
      throw Error(error.stdout?.toString() ?? error.message);
    }
  }
}
