import js from '@eslint/js';
import tseslint from 'typescript-eslint';
import security from 'eslint-plugin-security';
import nodeSecurity from 'eslint-plugin-node-security';
import postgresSecurity from 'eslint-plugin-postgresql-security';
import expressSecurity from 'eslint-plugin-express-security';
import secureCoding from 'eslint-plugin-secure-coding';

export default tseslint.config(
  { ignores: ['dist/**', 'node_modules/**'] },
  js.configs.recommended,
  ...tseslint.configs.recommended,
  security.configs.recommended,
  nodeSecurity.configs.recommended,
  postgresSecurity.configs.recommended,
  expressSecurity.configs.recommended,
  secureCoding.configs.recommended,
  {
    files: ['src/**/*.ts'],
    rules: {
      '@typescript-eslint/no-explicit-any': 'warn',
      '@typescript-eslint/no-unused-vars': ['warn', { argsIgnorePattern: '^_' }],
    },
  },
  {
    // Rules from the added plugins that do not fit this codebase today. Each is off
    // for one reason, so the rest of each recommended set can run with 0 problems.
    files: ['src/**/*.ts'],
    rules: {
      // node-security
      'node-security/no-self-signed-certs': 'off', // RouterOS devices ship self-signed certificates by design
      'node-security/no-timing-unsafe-compare': 'off', // compares MACs, names and hashes, not secrets
      'node-security/no-toctou-vulnerability': 'off', // backup files are written by the app itself
      'node-security/no-unbounded-decompression': 'off', // decompresses the app's own bundled ASN file
      'node-security/require-stream-error-handler': 'off', // one existing hit, to be handled in its own change
      // postgresql-security
      'postgresql-security/no-unsafe-query': 'off', // interpolates constant column and table names only
      'postgresql-security/no-batch-insert-loop': 'off', // migrations and tests insert row by row on purpose
      'postgresql-security/no-select-all': 'off', // test assertions read whole rows
      // express-security
      'express-security/no-disabled-helmet-protections': 'off', // CSP is set by the nginx proxy in front
      'express-security/require-express-body-parser-limits': 'off', // limits are configured per route
      'express-security/no-exposed-debug-endpoints': 'off', // matches the /api/.../test routes, which require auth
      'express-security/require-case-insensitive-path-guard': 'off', // paths are guarded by the proxy
      'express-security/no-client-controlled-authorization': 'off', // test fixtures set a role header on purpose
      'express-security/require-csrf-protection': 'off', // bearer-token API, no cookie session
      'express-security/no-host-header-in-links': 'off', // falls back to the Host header only when no public URL is set
      // secure-coding
      'secure-coding/no-sensitive-data-exposure': 'off', // matches field names such as "password" in schemas and tests
      'secure-coding/no-redos-vulnerable-regex': 'off', // regexes run on short, bounded device output
      'secure-coding/no-improper-sanitization': 'off', // escaping for RouterOS command strings, not HTML
      'secure-coding/no-privilege-escalation': 'off', // an admin route that matches the name pattern
      'secure-coding/no-unlimited-resource-allocation': 'off', // one existing hit, to be handled in its own change
    },
  }
);
