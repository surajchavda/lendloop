export function parseEnv(text: string): Record<string, string>;
export function issuerFromPublishableKey(key: string | undefined): string | null;
export function readSettings(
  env: Record<string, string | undefined>,
  overrides?: Record<string, string | undefined>,
): { problems: string[]; issuer: string; needsInit: boolean; agentMode: boolean; appPort: number; n8nPort: number };
