export function writeScenarioFiles(dir: string): void;
export function seed(out?: string): Promise<{
  root: string;
  repo: string;
  merging: string;
  origin: string;
  worktrees: string[];
  branch: string;
  devServerPort: number;
}>;
