import { readFileSync, statSync } from 'fs';
import { join } from 'path';

const CONTENT_DIR = 'MKI01';
const MAC_VOLUME = '/Volumes/FABA-BOX';
const FAT_TYPES = new Set(['vfat', 'exfat', 'msdos']);

function isDirectory(path) {
  try {
    return statSync(path).isDirectory();
  } catch {
    return false;
  }
}

// /proc/mounts writes spaces and other special characters as octal escapes (\040)
function decodeMountPath(path) {
  return path.replace(/\\([0-7]{3})/g, (_, octal) => String.fromCharCode(parseInt(octal, 8)));
}

// Returns { volume, contentDir, device } for the connected FABA, or null.
// On Linux the mount path depends on the distro and user, so the FABA is
// recognised as a mounted FAT volume that contains the MKI01 folder.
export function findFaba(
  platform = process.platform,
  readMounts = () => readFileSync('/proc/mounts', 'utf8')
) {
  let candidates = [{ volume: MAC_VOLUME, device: null }];

  if (platform === 'linux') {
    candidates = readMounts()
      .split('\n')
      .map(line => line.split(' '))
      .filter(([, , type]) => FAT_TYPES.has(type))
      .map(([device, path]) => ({ volume: decodeMountPath(path), device }));
  }

  for (const { volume, device } of candidates) {
    const contentDir = join(volume, CONTENT_DIR);
    if (isDirectory(contentDir)) return { volume, contentDir, device };
  }
  return null;
}

export function unmountCommand(faba, platform = process.platform) {
  return platform === 'linux'
    ? ['udisksctl', ['unmount', '-b', faba.device]]
    : ['diskutil', ['unmount', faba.volume]];
}
