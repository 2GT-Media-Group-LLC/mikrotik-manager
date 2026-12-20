import { describe, it, expect, vi } from 'vitest';
import { COPY_REFUSED, NO_CLIPBOARD, REVOKE_AFTER_MS, copyScript, downloadScript, type DownloadEnv } from './remoteSiteScriptSave';

/** Copying and downloading the site script (#567): a failure is said, never swallowed. */
describe('copyScript', () => {
  it('copies to the clipboard', async () => {
    const writeText = vi.fn(async () => undefined);
    expect(await copyScript('script', { writeText })).toEqual({ ok: true });
    expect(writeText).toHaveBeenCalledWith('script');
  });

  it('says so when the browser has no clipboard here (plain http on the LAN), pointing to Ctrl+C', async () => {
    expect(await copyScript('script', undefined)).toEqual({ ok: false, message: NO_CLIPBOARD });
    expect(NO_CLIPBOARD).toBe("This browser won't let MikroTik Manager copy here: the clipboard needs HTTPS or localhost. "
      + 'The script is selected below instead: press Ctrl+C (⌘C on a Mac) to copy it.');
  });

  it('says so when the clipboard refuses', async () => {
    const writeText = vi.fn(async () => { throw new Error('NotAllowedError'); });
    expect(await copyScript('script', { writeText })).toEqual({ ok: false, message: COPY_REFUSED });
    expect(COPY_REFUSED).toBe("Couldn't copy the script to the clipboard. The script is selected below instead: press Ctrl+C (⌘C on a Mac) to copy it.");
  });
});

describe('downloadScript', () => {
  const env = () => {
    const events: string[] = [];
    const later: { f: () => void; ms: number }[] = [];
    const anchor = {
      href: '', download: '', rel: '', style: { display: '' },
      click: vi.fn(() => { events.push(`click (${anchor.isConnected ? 'in' : 'out of'} the page)`); }),
      remove: vi.fn(() => { anchor.isConnected = false; events.push('remove'); }),
      isConnected: false,
    };
    const blobs: Blob[] = [];
    const e: DownloadEnv = {
      createAnchor: () => anchor,
      attach: (a) => { (a as typeof anchor).isConnected = true; events.push('attach'); },
      createObjectURL: (b) => { blobs.push(b); return 'blob:x'; },
      revokeObjectURL: (u) => events.push(`revoke ${u}`),
      later: (f, ms) => { later.push({ f, ms }); },
    };
    return { e, events, later, anchor, blobs };
  };

  it('clicks a link that is in the page, and frees the file only later', async () => {
    const { e, events, later, anchor, blobs } = env();
    expect(downloadScript('/interface wireguard', 'mtm-remote-site-shop.rsc', e)).toEqual({ ok: true });
    expect(anchor).toMatchObject({ href: 'blob:x', download: 'mtm-remote-site-shop.rsc' });
    expect(events).toEqual(['attach', 'click (in the page)', 'remove']);
    expect(await blobs[0].text()).toBe('/interface wireguard');
    expect(later.map((l) => l.ms)).toEqual([REVOKE_AFTER_MS]);
    later[0].f();
    expect(events[events.length - 1]).toBe('revoke blob:x');
  });

  it('says so when the browser refuses to make the file', () => {
    const { e, later } = env();
    e.createObjectURL = () => { throw new Error('Blob URLs are blocked'); };
    expect(downloadScript('x', 'a.rsc', e)).toEqual({
      ok: false,
      message: "Couldn't download the script (Blob URLs are blocked). Copy it instead, or select it below and press Ctrl+C (⌘C on a Mac).",
    });
    expect(later).toEqual([]);
  });

  it('frees the file and takes the link out even when the click fails', () => {
    const { e, events, later, anchor } = env();
    anchor.click.mockImplementation(() => { throw new Error('blocked'); });
    expect(downloadScript('x', 'a.rsc', e)).toMatchObject({ ok: false });
    expect(events).toEqual(['attach', 'remove']);
    later[0].f();
    expect(events[events.length - 1]).toBe('revoke blob:x');
  });
});
