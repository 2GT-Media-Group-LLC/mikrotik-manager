import { describe, expect, it } from 'vitest';
import { blobErrorMessage } from './saveBlob';

const failed = (body: string) => Object.assign(new Error('Request failed with status code 429'), { response: { data: new Blob([body]) } });

describe('blobErrorMessage', () => {
  it("reads the server's reason out of the file it came as", async () => {
    expect(await blobErrorMessage(failed('{"error":"Several searches are running already."}'), 'The export failed')).toBe('Several searches are running already.');
  });
  it('says what happened when there is none', async () => {
    expect(await blobErrorMessage(failed('<html>'), 'The export failed')).toBe('The export failed: Request failed with status code 429');
    expect(await blobErrorMessage(null, 'The export failed')).toBe('The export failed.');
  });
});
