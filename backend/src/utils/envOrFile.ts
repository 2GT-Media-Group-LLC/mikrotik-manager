import { readFileSync } from 'fs';

/**
 * Which of NAME and NAME_FILE is set, without reading the file. An empty
 * variable counts as not set; setting both is an error.
 */
export function envOrFileVariable(name: string, env: NodeJS.ProcessEnv = process.env): string | undefined {
  const fileVar = `${name}_FILE`;
  const direct = !!env[name];
  const file = !!env[fileVar];
  if (direct && file) throw new Error(`Set only one of ${name} and ${fileVar}`);
  return file ? fileVar : direct ? name : undefined;
}

/**
 * A setting given either as NAME or as NAME_FILE, the path of a file holding
 * it (a Docker or Kubernetes secret). The file is read as UTF-8 with one
 * trailing line break removed, as INITIAL_ADMIN_PASSWORD_FILE is. An empty
 * variable counts as not set. Setting both is an error, as is a file that
 * can't be read; the messages name the variable, never the value.
 */
export function readEnvOrFile(
  name: string, env: NodeJS.ProcessEnv = process.env,
): { value: string; variable: string } | undefined {
  const variable = envOrFileVariable(name, env);
  if (variable === undefined) return undefined;
  const setting = env[variable] as string;
  if (variable === name) return { value: setting, variable };
  let value: string;
  try {
    // The path comes from the operator's own environment, not a request.
    // eslint-disable-next-line security/detect-non-literal-fs-filename
    value = readFileSync(setting, 'utf8');
  } catch {
    throw new Error(`Could not read the file specified by ${variable}`);
  }
  return { value: value.replace(/\r?\n$/, ''), variable };
}
