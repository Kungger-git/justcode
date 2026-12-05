export function tuiExecutableName(platform?: NodeJS.Platform): string;

export interface FindTuiOptions {
  root: string;
  env?: Record<string, string | undefined>;
  platform?: NodeJS.Platform;
  pathEnv?: string;
}

export function findTui(options: FindTuiOptions): string | undefined;
