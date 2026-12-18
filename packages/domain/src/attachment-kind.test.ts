import { err, ok } from 'neverthrow';
import { describe, expect, it } from 'vitest';
import { DEFAULT_DENYLIST, detectKind, parseDenylist } from './attachment-kind';
import type { KindLimits } from './attachment-kind';
import { AttachmentDeniedError, AttachmentTooLargeError } from './errors';

const bytesOf = (...parts: readonly (string | readonly number[])[]): Uint8Array =>
  Uint8Array.from(parts.flatMap((part) => (typeof part === 'string' ? Array.from(part, (char) => char.charCodeAt(0)) : [...part])));

const PNG = bytesOf([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a], [0, 0, 0, 13]);
const JPEG = bytesOf([0xff, 0xd8, 0xff, 0xe0]);
const GIF87 = bytesOf('GIF87a', [1, 0]);
const GIF89 = bytesOf('GIF89a', [1, 0]);
const WEBP = bytesOf('RIFF', [0x10, 0, 0, 0], 'WEBPVP8 ');
const PDF = bytesOf('%PDF-1.7');
const SVG = bytesOf('<svg xmlns="http://www.w3.org/2000/svg"></svg>');
const TEXT = bytesOf('hello');
/** An ISO BMFF `ftyp` box with a major brand and compatible brands. */
const ftyp = (major: string, ...compatible: readonly string[]): Uint8Array => bytesOf([0, 0, 0, 16 + 4 * compatible.length], 'ftyp', major, [0, 0, 2, 0], ...compatible);
/** An EBML header whose DocType element (0x4282) carries `docType`. */
const ebml = (docType: string): Uint8Array => bytesOf([0x1a, 0x45, 0xdf, 0xa3, 0x9f, 0x42, 0x86, 0x81, 0x01, 0x42, 0x82, 0x80 | docType.length], docType, [0x42, 0x87, 0x81, 0x04]);

const limits: KindLimits = { maxImageBytes: 100, maxAttachmentBytes: 1000, denylist: DEFAULT_DENYLIST };

describe('DEFAULT_DENYLIST (design spec §5)', () => {
  it('lists executable types', () => {
    expect(DEFAULT_DENYLIST).toEqual(['exe', 'dll', 'msi', 'bat', 'cmd', 'com', 'scr', 'ps1', 'sh', 'jar', 'apk', 'dmg', 'app']);
  });
});

describe('detectKind', () => {
  it.each<{ name: string; head: Uint8Array; bytes?: number; filename?: string; expected: ReturnType<typeof detectKind> }>([
    { name: 'png is an image', head: PNG, expected: ok({ kind: 'image', mime: 'image/png' }) },
    { name: 'jpeg is an image', head: JPEG, expected: ok({ kind: 'image', mime: 'image/jpeg' }) },
    { name: 'gif87a is an image', head: GIF87, expected: ok({ kind: 'image', mime: 'image/gif' }) },
    { name: 'gif89a is an image', head: GIF89, expected: ok({ kind: 'image', mime: 'image/gif' }) },
    { name: 'webp is an image', head: WEBP, expected: ok({ kind: 'image', mime: 'image/webp' }) },
    { name: 'mp4 (isom) is a video', head: ftyp('isom', 'isom', 'avc1'), expected: ok({ kind: 'video', mime: 'video/mp4' }) },
    { name: 'mp4 (mp42) is a video', head: ftyp('mp42', 'mp41'), expected: ok({ kind: 'video', mime: 'video/mp4' }) },
    { name: 'mp4 (mp41) is a video', head: ftyp('mp41'), expected: ok({ kind: 'video', mime: 'video/mp4' }) },
    { name: 'mp4 (iso2) is a video', head: ftyp('iso2'), expected: ok({ kind: 'video', mime: 'video/mp4' }) },
    { name: 'mp4 (iso4) is a video', head: ftyp('iso4'), expected: ok({ kind: 'video', mime: 'video/mp4' }) },
    { name: 'mp4 (iso5) is a video', head: ftyp('iso5'), expected: ok({ kind: 'video', mime: 'video/mp4' }) },
    { name: 'mp4 (iso6) is a video', head: ftyp('iso6'), expected: ok({ kind: 'video', mime: 'video/mp4' }) },
    { name: 'mp4 (avc1) is a video', head: ftyp('avc1'), expected: ok({ kind: 'video', mime: 'video/mp4' }) },
    { name: 'mp4 (dash) is a video', head: ftyp('dash', 'iso6'), expected: ok({ kind: 'video', mime: 'video/mp4' }) },
    { name: 'm4v is a video', head: ftyp('M4V ', 'M4V ', 'mp42'), expected: ok({ kind: 'video', mime: 'video/mp4' }) },
    { name: 'webm is a video', head: ebml('webm'), expected: ok({ kind: 'video', mime: 'video/webm' }) },
    {
      name: 'webm after another element ending in 0x82',
      head: bytesOf([0x1a, 0x45, 0xdf, 0xa3, 0x42, 0x87, 0x82, 0x00, 0x42, 0x82, 0x84], 'webm'),
      expected: ok({ kind: 'video', mime: 'video/webm' }),
    },
    { name: 'quicktime downloads (Safari only)', head: ftyp('qt  ', 'qt  '), filename: 'clip.mov', expected: ok({ kind: 'file', mime: 'video/quicktime' }) },
    { name: 'matroska downloads', head: ebml('matroska'), filename: 'clip.mkv', expected: ok({ kind: 'file', mime: 'video/x-matroska' }) },
    { name: 'heic is not a video', head: ftyp('heic', 'mif1', 'heic'), expected: ok({ kind: 'file', mime: 'application/octet-stream' }) },
    { name: 'avif is not a video', head: ftyp('avif', 'mif1', 'avif'), expected: ok({ kind: 'file', mime: 'application/octet-stream' }) },
    { name: 'm4a audio is not a video', head: ftyp('M4A ', 'isom'), expected: ok({ kind: 'file', mime: 'application/octet-stream' }) },
    { name: 'an unknown EBML doc type is not a video', head: ebml('foo'), expected: ok({ kind: 'file', mime: 'application/octet-stream' }) },
    { name: 'a video at the file limit is accepted', head: ftyp('isom'), bytes: 1000, expected: ok({ kind: 'video', mime: 'video/mp4' }) },
    { name: 'a video over the image limit stays a video', head: ftyp('isom'), bytes: 101, expected: ok({ kind: 'video', mime: 'video/mp4' }) },
    { name: 'a video over the file limit is rejected', head: ftyp('isom'), bytes: 1001, expected: err(new AttachmentTooLargeError(1001, 1000)) },
    { name: 'a denylisted name is refused even for a video', head: ftyp('isom'), filename: 'a.exe', expected: err(new AttachmentDeniedError('denylisted-extension')) },
    { name: 'the declared name does not make an image', head: TEXT, filename: 'photo.png', expected: ok({ kind: 'file', mime: 'application/octet-stream' }) },
    { name: 'svg is a file', head: SVG, filename: 'logo.svg', expected: ok({ kind: 'file', mime: 'application/octet-stream' }) },
    { name: 'pdf is a file with its type', head: PDF, filename: 'doc.pdf', expected: ok({ kind: 'file', mime: 'application/pdf' }) },
    { name: 'unknown content is a file', head: TEXT, filename: 'notes.txt', expected: ok({ kind: 'file', mime: 'application/octet-stream' }) },
    { name: 'empty content is a file', head: new Uint8Array(), bytes: 0, expected: ok({ kind: 'file', mime: 'application/octet-stream' }) },
    { name: 'an image at the image limit stays an image', head: PNG, bytes: 100, expected: ok({ kind: 'image', mime: 'image/png' }) },
    { name: 'an image over the image limit becomes a file', head: PNG, bytes: 101, expected: ok({ kind: 'file', mime: 'image/png' }) },
    { name: 'a file at the file limit is accepted', head: TEXT, bytes: 1000, expected: ok({ kind: 'file', mime: 'application/octet-stream' }) },
    { name: 'a file over the file limit is rejected', head: TEXT, bytes: 1001, expected: err(new AttachmentTooLargeError(1001, 1000)) },
    { name: 'an image over the file limit is rejected', head: PNG, bytes: 1001, expected: err(new AttachmentTooLargeError(1001, 1000)) },
    { name: 'a denylisted extension', head: TEXT, filename: 'setup.exe', expected: err(new AttachmentDeniedError('denylisted-extension')) },
    { name: 'a denylisted extension in upper case', head: TEXT, filename: 'RUN.BAT', expected: err(new AttachmentDeniedError('denylisted-extension')) },
    { name: 'a denylisted extension hidden by a trailing dot', head: TEXT, filename: 'run.bat.', expected: err(new AttachmentDeniedError('denylisted-extension')) },
    { name: 'a denylisted extension hidden by a trailing space', head: TEXT, filename: 'run.bat ', expected: err(new AttachmentDeniedError('denylisted-extension')) },
    { name: 'a denylisted extension hidden by dots and spaces', head: TEXT, filename: 'run.exe. .', expected: err(new AttachmentDeniedError('denylisted-extension')) },
    { name: 'a denylisted extension hidden by a trailing NUL', head: TEXT, filename: 'run.bat\u0000', expected: err(new AttachmentDeniedError('denylisted-extension')) },
    { name: 'a denylisted extension split by a control character', head: TEXT, filename: 'run.b\u0001at', expected: err(new AttachmentDeniedError('denylisted-extension')) },
    { name: 'a denylisted extension split by a zero-width space', head: TEXT, filename: 'run.b\u200bat', expected: err(new AttachmentDeniedError('denylisted-extension')) },
    { name: 'a denylisted extension bared by the cut (dot)', head: TEXT, filename: `${'A'.repeat(250)}.bat.${'z'.repeat(20)}`, expected: err(new AttachmentDeniedError('denylisted-extension')) },
    { name: 'a denylisted extension bared by the cut (space)', head: TEXT, filename: `${'A'.repeat(250)}.bat ${'z'.repeat(20)}`, expected: err(new AttachmentDeniedError('denylisted-extension')) },
    { name: 'a denylisted extension behind leading dots and spaces', head: TEXT, filename: 'x/. .bat.exe', expected: err(new AttachmentDeniedError('denylisted-extension')) },
    { name: 'a denylisted extension behind a path', head: TEXT, filename: 'dir/run.sh', expected: err(new AttachmentDeniedError('denylisted-extension')) },
    { name: 'a PE executable (MZ)', head: bytesOf('MZ', [0x90, 0]), filename: 'a.bin', expected: err(new AttachmentDeniedError('denylisted-content')) },
    { name: 'an ELF executable', head: bytesOf([0x7f], 'ELF', [2]), filename: 'a.bin', expected: err(new AttachmentDeniedError('denylisted-content')) },
    { name: 'a 32-bit Mach-O', head: bytesOf([0xfe, 0xed, 0xfa, 0xce]), filename: 'a.bin', expected: err(new AttachmentDeniedError('denylisted-content')) },
    { name: 'a 64-bit Mach-O', head: bytesOf([0xfe, 0xed, 0xfa, 0xcf]), filename: 'a.bin', expected: err(new AttachmentDeniedError('denylisted-content')) },
    { name: 'a little-endian 32-bit Mach-O', head: bytesOf([0xce, 0xfa, 0xed, 0xfe]), filename: 'a.bin', expected: err(new AttachmentDeniedError('denylisted-content')) },
    { name: 'a little-endian 64-bit Mach-O', head: bytesOf([0xcf, 0xfa, 0xed, 0xfe]), filename: 'a.bin', expected: err(new AttachmentDeniedError('denylisted-content')) },
    { name: 'a universal binary', head: bytesOf([0xca, 0xfe, 0xba, 0xbe]), filename: 'a.bin', expected: err(new AttachmentDeniedError('denylisted-content')) },
    { name: 'a script with a shebang', head: bytesOf('#!/bin/sh\n'), filename: 'run.txt', expected: err(new AttachmentDeniedError('denylisted-content')) },
    { name: 'the extension is checked before the size', head: TEXT, bytes: 5000, filename: 'a.exe', expected: err(new AttachmentDeniedError('denylisted-extension')) },
    { name: 'the content is checked before the size', head: bytesOf('MZ'), bytes: 5000, filename: 'a.bin', expected: err(new AttachmentDeniedError('denylisted-content')) },
  ])('$name', ({ head, bytes, filename, expected }) => {
    expect(detectKind({ head, bytes: bytes ?? head.length, filename: filename ?? 'upload' }, limits)).toEqual(expected);
  });

  it.each<{ name: string; head: Uint8Array }>([
    { name: 'a truncated png signature', head: PNG.slice(0, 7) },
    { name: 'a png signature with one wrong byte', head: Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0b]) },
    { name: 'two jpeg bytes', head: Uint8Array.from([0xff, 0xd8]) },
    { name: 'GIF88a', head: bytesOf('GIF88a') },
    { name: 'RIFF without WEBP', head: bytesOf('RIFF', [0, 0, 0, 0], 'WAVE') },
    { name: 'WEBP without RIFF', head: bytesOf('RIFX', [0, 0, 0, 0], 'WEBP') },
    { name: 'M alone', head: bytesOf('M') },
    { name: '0x7f without ELF', head: bytesOf([0x7f], 'ELX') },
    { name: '%PDF without the dash', head: bytesOf('%PDF') },
    { name: 'a video brand without ftyp', head: bytesOf([0, 0, 0, 16], 'moov', 'isom', [0, 0, 2, 0]) },
    { name: 'EBML whose DocType ends the head', head: bytesOf([0x1a, 0x45, 0xdf, 0xa3, 0x42, 0x82]) },
    { name: 'ftyp at the wrong offset', head: bytesOf([0, 0, 0, 16, 0], 'ftypisom') },
    { name: 'ftyp without a brand', head: bytesOf([0, 0, 0, 8], 'ftyp') },
    { name: 'a 3-byte EBML magic', head: bytesOf([0x1a, 0x45, 0xdf, 0x42, 0x82, 0x84], 'webm') },
    { name: 'EBML without a DocType', head: bytesOf([0x1a, 0x45, 0xdf, 0xa3, 0x84], 'webm') },
    { name: 'EBML with a DocType of a wrong length', head: bytesOf([0x1a, 0x45, 0xdf, 0xa3, 0x42, 0x82, 0x85], 'webm') },
    { name: 'EBML with an unsized DocType', head: bytesOf([0x1a, 0x45, 0xdf, 0xa3, 0x42, 0x82, 0x04], 'webm') },
    { name: 'webm text without the EBML magic', head: bytesOf([0, 0, 0, 0, 0x42, 0x82, 0x84], 'webm') },
  ])('$name is an opaque file', ({ head }) => {
    expect(detectKind({ head, bytes: head.length, filename: 'x' }, limits)).toEqual(ok({ kind: 'file', mime: 'application/octet-stream' }));
  });

  it('uses the given denylist', () => {
    expect(detectKind({ head: TEXT, bytes: 5, filename: 'a.exe' }, { ...limits, denylist: ['txt'] })).toEqual(ok({ kind: 'file', mime: 'application/octet-stream' }));
    expect(detectKind({ head: TEXT, bytes: 5, filename: 'a.txt' }, { ...limits, denylist: ['txt'] })).toEqual(err(new AttachmentDeniedError('denylisted-extension')));
  });

  it('a name without an extension is not denylisted', () => {
    expect(detectKind({ head: TEXT, bytes: 5, filename: 'exe' }, limits)).toEqual(ok({ kind: 'file', mime: 'application/octet-stream' }));
  });
});

describe('parseDenylist (ATTACHMENT_DENYLIST, design spec §14)', () => {
  it.each<{ raw: string | undefined; expected: readonly string[] }>([
    { raw: undefined, expected: DEFAULT_DENYLIST },
    { raw: '', expected: DEFAULT_DENYLIST },
    { raw: '  ', expected: DEFAULT_DENYLIST },
    { raw: 'exe', expected: ['exe'] },
    { raw: ' EXE , .Bat,,sh ', expected: ['exe', 'bat', 'sh'] },
    { raw: '..ps1', expected: ['ps1'] },
    { raw: ' .tar.gz ', expected: ['tar.gz'] },
    { raw: 'tar.gz', expected: ['tar.gz'] },
  ])('$raw → $expected', ({ raw, expected }) => {
    expect(parseDenylist(raw)).toEqual(expected);
  });
});
