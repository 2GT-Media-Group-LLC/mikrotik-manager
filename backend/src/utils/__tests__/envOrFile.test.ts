import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { readEnvOrFile, envOrFileVariable } from '../envOrFile';

// A setting given as NAME or as NAME_FILE (a Docker or Kubernetes secret).
describe('readEnvOrFile', () => {
  let dir: string;
  beforeEach(() => { dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mtm-envfile-')); });
  afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = (content: string): string => {
    const p = path.join(dir, 'secret');
    fs.writeFileSync(p, content);
    return p;
  };

  it('is undefined when neither variable is set, or both are empty', () => {
    expect(readEnvOrFile('X', {})).toBeUndefined();
    expect(readEnvOrFile('X', { X: '', X_FILE: '' })).toBeUndefined();
  });

  it('reads the variable as it is', () => {
    expect(readEnvOrFile('X', { X: ' s3cret ' })).toEqual({ value: ' s3cret ', variable: 'X' });
  });

  it('reads the file as UTF-8, without one trailing line break', () => {
    expect(readEnvOrFile('X', { X_FILE: file('s3crét\n') })).toEqual({ value: 's3crét', variable: 'X_FILE' });
    expect(readEnvOrFile('X', { X_FILE: file('s3cret\r\n') })?.value).toBe('s3cret');
    expect(readEnvOrFile('X', { X_FILE: file('s3cret\n\n') })?.value).toBe('s3cret\n');
    expect(readEnvOrFile('X', { X_FILE: file('s3cret') })?.value).toBe('s3cret');
  });

  it('refuses both at once', () => {
    expect(() => readEnvOrFile('X', { X: 'a', X_FILE: file('b') })).toThrow(new Error('Set only one of X and X_FILE'));
  });

  it('says which variable is set without reading the file', () => {
    expect(envOrFileVariable('X', {})).toBeUndefined();
    expect(envOrFileVariable('X', { X: '' })).toBeUndefined();
    expect(envOrFileVariable('X', { X: 'a' })).toBe('X');
    expect(envOrFileVariable('X', { X_FILE: path.join(dir, 'missing') })).toBe('X_FILE');
    expect(() => envOrFileVariable('X', { X: 'a', X_FILE: 'f' })).toThrow(new Error('Set only one of X and X_FILE'));
  });

  it('says which variable named a file it could not read', () => {
    expect(() => readEnvOrFile('X', { X_FILE: path.join(dir, 'missing') }))
      .toThrow(new Error('Could not read the file specified by X_FILE'));
  });
});
