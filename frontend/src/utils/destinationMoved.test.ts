import { describe, expect, it } from 'vitest';
import { destinationMoved } from './destinationMoved';

describe('destinationMoved', () => {
  const sftp = { host: 'backup.example', port: 22, username: 'mtm', hostKey: 'abc' };
  it('sees another host, port or host key, and a forgotten key', () => {
    expect(destinationMoved('sftp', sftp, { ...sftp, host: 'other.example' })).toBe(true);
    expect(destinationMoved('sftp', sftp, { ...sftp, port: 2222 })).toBe(true);
    expect(destinationMoved('sftp', sftp, { ...sftp, hostKey: 'def' })).toBe(true);
    expect(destinationMoved('sftp', sftp, { ...sftp, hostKey: '' })).toBe(true);
  });
  it('leaves other edits, the default port and a first host key alone', () => {
    expect(destinationMoved('sftp', sftp, { ...sftp, port: '', username: 'x', directory: 'y' })).toBe(false);
    expect(destinationMoved('sftp', { ...sftp, hostKey: null }, sftp)).toBe(false);
  });
  it('sees another S3 endpoint only', () => {
    const s3 = { endpoint: 'https://s3.example', bucket: 'a' };
    expect(destinationMoved('s3', s3, { ...s3, endpoint: 'https://other.example' })).toBe(true);
    expect(destinationMoved('s3', s3, { ...s3, bucket: 'b' })).toBe(false);
    expect(destinationMoved('email', { channelId: 1 }, { channelId: 2 })).toBe(false);
  });
});
