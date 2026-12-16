import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { findFaba, unmountCommand } from '../device.js';

function makeVolume(t, name, withContent = true) {
  const root = mkdtempSync(join(tmpdir(), 'faba-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const volume = join(root, name);
  mkdirSync(withContent ? join(volume, 'MKI01') : volume, { recursive: true });
  return volume;
}

const mountLine = (volume, type = 'vfat') =>
  `/dev/sda1 ${volume.replaceAll(' ', '\\040')} ${type} rw 0 0\n`;

test('linux: finds the volume wherever it is mounted', (t) => {
  const volume = makeVolume(t, 'FABA-BOX');
  const mounts = `/dev/root / btrfs rw 0 0\n${mountLine(volume)}`;
  assert.deepEqual(findFaba('linux', () => mounts), {
    volume, contentDir: join(volume, 'MKI01'), device: '/dev/sda1'
  });
});

test('linux: decodes escaped spaces in mount paths', (t) => {
  const volume = makeVolume(t, 'FABA BOX');
  assert.equal(findFaba('linux', () => mountLine(volume))?.volume, volume);
});

test('linux: ignores FAT volumes without MKI01', (t) => {
  const volume = makeVolume(t, 'EFI', false);
  assert.equal(findFaba('linux', () => mountLine(volume)), null);
});

test('linux: ignores an MKI01 backup on a non-FAT filesystem', (t) => {
  const volume = makeVolume(t, 'backup');
  assert.equal(findFaba('linux', () => mountLine(volume, 'ext4')), null);
});

test('unmount command matches the platform', () => {
  const faba = { volume: '/Volumes/FABA-BOX', device: '/dev/sda1' };
  assert.deepEqual(unmountCommand(faba, 'linux'), ['udisksctl', ['unmount', '-b', '/dev/sda1']]);
  assert.deepEqual(unmountCommand(faba, 'darwin'), ['diskutil', ['unmount', '/Volumes/FABA-BOX']]);
});
