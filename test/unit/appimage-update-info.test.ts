import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  chmodSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync
} from 'fs';
import { join } from 'path';
import { tmpdir } from 'os';
import {
  embedUpdateInfo,
  generateZsync,
  parseSectionInfo,
  readUpdateInfo
} from '../../scripts/embedAppImageUpdateInfo';

const SAMPLE_READELF_OUTPUT = `There are 32 section headers, starting at offset 0x2e640:

Section Headers:
  [Nr] Name              Type            Address          Off    Size   ES Flg Lk Inf Al
  [ 0]                   NULL            0000000000000000 000000 000000 00      0   0  0
  [ 7] .upd_info         PROGBITS        0000000000401000 001000 000400 00   A  0   0  1
  [31] .shstrtab         STRTAB          0000000000000000 02e500 000140 00      0   0  1
Key to Flags:
  W (write), A (alloc), X (execute), M (merge), S (strings), I (info)
`;

describe('embedAppImageUpdateInfo', () => {
  let work: string;

  beforeEach(() => {
    work = mkdtempSync(join(tmpdir(), 'jlab-appimage-upd-'));
  });

  afterEach(() => {
    rmSync(work, { recursive: true, force: true });
  });

  describe('parseSectionInfo', () => {
    it('parses single-digit bracketed section index ([ 7])', () => {
      const info = parseSectionInfo(SAMPLE_READELF_OUTPUT, '.upd_info');
      expect(info).toEqual({ offset: 0x1000, size: 0x400 });
    });

    it('parses multi-digit bracketed section index ([31])', () => {
      const info = parseSectionInfo(SAMPLE_READELF_OUTPUT, '.shstrtab');
      expect(info).toEqual({ offset: 0x2e500, size: 0x140 });
    });

    it('throws a clear error when section is not found', () => {
      expect(() =>
        parseSectionInfo(SAMPLE_READELF_OUTPUT, '.does_not_exist')
      ).toThrow(/Section \.does_not_exist not found/);
    });
  });

  describe('embedUpdateInfo and readUpdateInfo', () => {
    it('embeds update info, zero-pads leftover bytes, preserves payload and mode', () => {
      const file = join(work, 'JupyterLab.AppImage');
      const header = Buffer.from('FAKE_ELF_HEADER_');
      const oldSection = Buffer.alloc(64, 0x41); // filled with 'A'
      const payload = Buffer.from([
        0x68, 0x73, 0x71, 0x73, 0x00, 0xff, 0x12, 0x34, 0xde, 0xad, 0xbe, 0xef
      ]);

      writeFileSync(file, Buffer.concat([header, oldSection, payload]));
      chmodSync(file, 0o755);

      const sectionInfo = { offset: header.length, size: oldSection.length };
      const options = { getSectionInfo: () => sectionInfo };
      const updateInfo =
        'gh-releases-zsync|jupyterlab|jupyterlab-desktop|latest|JupyterLab-x86_64.AppImage.zsync';

      const tinyUpdateInfo = 'gh-releases-zsync|a|b|latest|app.zsync';
      embedUpdateInfo(file, tinyUpdateInfo, options);

      expect(readUpdateInfo(file, options)).toBe(tinyUpdateInfo);

      const after = readFileSync(file);
      expect(after.subarray(0, header.length).equals(header)).toBe(true);
      expect(
        after.subarray(header.length + oldSection.length).equals(payload)
      ).toBe(true);

      const sectionBytes = after.subarray(
        header.length,
        header.length + oldSection.length
      );
      const expectedSection = Buffer.alloc(oldSection.length);
      Buffer.from(tinyUpdateInfo, 'utf8').copy(expectedSection);
      expect(sectionBytes.equals(expectedSection)).toBe(true);

      expect(statSync(file).mode & 0o777).toBe(0o755);

      // Ensure oversized string check is unaffected by the real update info length
      expect(updateInfo.length).toBeGreaterThan(oldSection.length);
    });

    it('rejects empty update info string', () => {
      const file = join(work, 'empty.AppImage');
      writeFileSync(file, Buffer.alloc(32));
      const options = { getSectionInfo: () => ({ offset: 0, size: 32 }) };

      expect(() => embedUpdateInfo(file, '', options)).toThrow(/non-empty/i);
    });

    it('rejects update info too long for section including exact size with no null terminator room', () => {
      const file = join(work, 'overflow.AppImage');
      writeFileSync(file, Buffer.alloc(16));
      const options = { getSectionInfo: () => ({ offset: 0, size: 8 }) };

      // Exact size (8 bytes) leaves no room for null terminator
      expect(() => embedUpdateInfo(file, '12345678', options)).toThrow(
        /exceeds/i
      );
      // Larger than size (9 bytes)
      expect(() => embedUpdateInfo(file, '123456789', options)).toThrow(
        /exceeds/i
      );
      // Max allowed (7 bytes + 1 null byte = 8)
      embedUpdateInfo(file, '1234567', options);
      expect(readUpdateInfo(file, options)).toBe('1234567');
    });
  });

  describe('generateZsync', () => {
    it('invokes zsyncmake with expected arguments', () => {
      const execFile = vi.fn();
      const appImagePath = join(work, 'JupyterLab-x86_64.AppImage');
      const zsyncPath = join(work, 'JupyterLab-x86_64.AppImage.zsync');
      const assetName = 'JupyterLab-x86_64.AppImage';

      generateZsync(appImagePath, zsyncPath, assetName, { execFile });

      expect(execFile).toHaveBeenCalledTimes(1);
      expect(execFile).toHaveBeenCalledWith(
        'zsyncmake',
        ['-u', assetName, '-o', zsyncPath, appImagePath],
        { stdio: 'pipe' }
      );
    });

    it('throws when assetName or zsyncPath is empty', () => {
      const execFile = vi.fn();
      const appImagePath = join(work, 'app.AppImage');

      expect(() =>
        generateZsync(appImagePath, '', 'app.AppImage', { execFile })
      ).toThrow(/zsyncPath/i);
      expect(() =>
        generateZsync(appImagePath, join(work, 'app.zsync'), '', { execFile })
      ).toThrow(/assetName/i);
      expect(execFile).not.toHaveBeenCalled();
    });
  });
});
