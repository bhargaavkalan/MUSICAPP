/**
 * generate-tracks.js
 * Scans /music (recursively) for audio files (mp3, m4a, wav, ogg, flac),
 * reads ID3v2 / ID3v1 tags (title, artist, album) in pure Node,
 * matches optional cover images in /covers, and writes /tracks.json.
 *
 * Usage: node generate-tracks.js
 */

const fs = require('fs');
const path = require('path');

const ROOT_DIR = __dirname;
const MUSIC_DIR = path.join(ROOT_DIR, 'music');
const COVERS_DIR = path.join(ROOT_DIR, 'covers');
const OUTPUT_FILE = path.join(ROOT_DIR, 'tracks.json');

const AUDIO_EXTS = new Set(['.mp3', '.m4a', '.wav', '.ogg', '.flac']);
const IMAGE_EXTS = new Set(['.jpg', '.jpeg', '.png', '.webp', '.gif']);

function walkDir(dir, fileList = []) {
  if (!fs.existsSync(dir)) return fileList;
  const entries = fs.readdirSync(dir, { withFileTypes: true });
  for (const entry of entries) {
    const fullPath = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      walkDir(fullPath, fileList);
    } else if (entry.isFile()) {
      fileList.push(fullPath);
    }
  }
  return fileList;
}

function buildCoverMap() {
  const map = new Map();
  if (!fs.existsSync(COVERS_DIR)) return map;
  for (const fullPath of walkDir(COVERS_DIR)) {
    const ext = path.extname(fullPath).toLowerCase();
    if (!IMAGE_EXTS.has(ext)) continue;
    const base = path.basename(fullPath, ext).toLowerCase();
    const rel = path.relative(ROOT_DIR, fullPath).replace(/\\/g, '/');
    map.set(base, rel);
  }
  return map;
}

function parseFilename(filename) {
  const ext = path.extname(filename);
  const raw = path.basename(filename, ext).trim();
  const dashIdx = raw.indexOf(' - ');
  if (dashIdx > 0) {
    return {
      artist: raw.slice(0, dashIdx).trim(),
      title: raw.slice(dashIdx + 3).trim(),
    };
  }
  return {
    artist: '',
    title: raw.replace(/_/g, ' ').trim(),
  };
}

function decodeTextFrame(buf) {
  if (!buf || buf.length < 2) return '';
  const enc = buf[0];
  const data = buf.slice(1);
  let text = '';
  if (enc === 0) {
    text = data.toString('latin1');
  } else if (enc === 1) {
    // UTF-16 with BOM
    if (data.length >= 2 && data[0] === 0xff && data[1] === 0xfe) {
      text = data.slice(2).toString('utf16le');
    } else if (data.length >= 2 && data[0] === 0xfe && data[1] === 0xff) {
      const swapped = Buffer.allocUnsafe(data.length - 2);
      for (let i = 2; i + 1 < data.length; i += 2) {
        swapped[i - 2] = data[i + 1];
        swapped[i - 1] = data[i];
      }
      text = swapped.toString('utf16le');
    } else {
      text = data.toString('utf16le');
    }
  } else if (enc === 2) {
    const swapped = Buffer.allocUnsafe(data.length);
    for (let i = 0; i + 1 < data.length; i += 2) {
      swapped[i] = data[i + 1];
      swapped[i + 1] = data[i];
    }
    text = swapped.toString('utf16le');
  } else {
    text = data.toString('utf8');
  }
  return text.replace(/\0/g, '').trim();
}

function readID3Tags(filePath) {
  const result = { title: '', artist: '', album: '' };
  let fd;
  try {
    fd = fs.openSync(filePath, 'r');
    const header = Buffer.alloc(10);
    if (fs.readSync(fd, header, 0, 10, 0) === 10 && header.toString('ascii', 0, 3) === 'ID3') {
      const version = header[3];
      const tagSize =
        ((header[6] & 0x7f) << 21) |
        ((header[7] & 0x7f) << 14) |
        ((header[8] & 0x7f) << 7) |
        (header[9] & 0x7f);

      const readLen = Math.min(tagSize, 262144);
      const buf = Buffer.alloc(readLen);
      fs.readSync(fd, buf, 0, readLen, 10);

      let offset = 0;
      while (offset + 10 <= buf.length) {
        const frameId = buf.toString('ascii', offset, offset + 4);
        if (!/^[A-Z0-9]{4}$/.test(frameId)) break;

        let frameSize;
        if (version >= 4) {
          frameSize =
            ((buf[offset + 4] & 0x7f) << 21) |
            ((buf[offset + 5] & 0x7f) << 14) |
            ((buf[offset + 6] & 0x7f) << 7) |
            (buf[offset + 7] & 0x7f);
        } else {
          frameSize = buf.readUInt32BE(offset + 4);
        }
        if (frameSize <= 0 || offset + 10 + frameSize > buf.length) break;

        const payload = buf.slice(offset + 10, offset + 10 + frameSize);
        if (frameId === 'TIT2' && !result.title) result.title = decodeTextFrame(payload);
        if (frameId === 'TPE1' && !result.artist) result.artist = decodeTextFrame(payload);
        if (frameId === 'TALB' && !result.album) result.album = decodeTextFrame(payload);

        if (result.title && result.artist && result.album) break;
        offset += 10 + frameSize;
      }
    }

    // Fallback to ID3v1 at end of file if needed
    if (!result.title || !result.artist || !result.album) {
      const stat = fs.fstatSync(fd);
      if (stat.size >= 128) {
        const v1 = Buffer.alloc(128);
        fs.readSync(fd, v1, 0, 128, stat.size - 128);
        if (v1.toString('ascii', 0, 3) === 'TAG') {
          if (!result.title) result.title = v1.toString('latin1', 3, 33).replace(/\0/g, '').trim();
          if (!result.artist) result.artist = v1.toString('latin1', 33, 63).replace(/\0/g, '').trim();
          if (!result.album) result.album = v1.toString('latin1', 63, 93).replace(/\0/g, '').trim();
        }
      }
    }
  } catch {
    // Ignore read errors
  } finally {
    if (fd !== undefined) fs.closeSync(fd);
  }
  return result;
}

function main() {
  if (!fs.existsSync(MUSIC_DIR)) {
    fs.mkdirSync(MUSIC_DIR, { recursive: true });
  }

  const coverMap = buildCoverMap();
  const allFiles = walkDir(MUSIC_DIR);
  const tracks = [];

  for (const fullPath of allFiles) {
    const ext = path.extname(fullPath).toLowerCase();
    if (!AUDIO_EXTS.has(ext)) continue;

    const relPath = path.relative(ROOT_DIR, fullPath).replace(/\\/g, '/');
    const baseName = path.basename(fullPath, ext).toLowerCase();
    const parsed = parseFilename(fullPath);
    const tags = ext === '.mp3' ? readID3Tags(fullPath) : { title: '', artist: '', album: '' };
    const cover = coverMap.get(baseName) || '';

    tracks.push({
      file: relPath,
      title: tags.title || parsed.title,
      artist: tags.artist || parsed.artist,
      album: tags.album || '',
      cover,
    });
  }

  tracks.sort((a, b) => a.title.localeCompare(b.title, undefined, { sensitivity: 'base' }));

  fs.writeFileSync(OUTPUT_FILE, JSON.stringify(tracks, null, 2), 'utf8');
  console.log(`Generated ${OUTPUT_FILE} with ${tracks.length} tracks.`);
}

main();
