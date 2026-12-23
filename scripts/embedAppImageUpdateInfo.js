// Embeds AppImage update information into the .upd_info ELF section in-place
// without modifying surrounding bytes or the appended SquashFS payload, and
// optionally generates a .zsync file using zsyncmake.
const { execFileSync } = require('child_process');
const fs = require('fs');
const path = require('path');

const UPDATE_INFO_SECTION = '.upd_info';

function escapeRegExp(str) {
  return str.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function parseSectionInfo(readelfOutput, sectionName = UPDATE_INFO_SECTION) {
  const pattern = new RegExp(
    `^\\s*\\[\\s*\\d+\\]\\s+${escapeRegExp(sectionName)}\\s+\\S+\\s+[0-9a-fA-F]+\\s+([0-9a-fA-F]+)\\s+([0-9a-fA-F]+)`,
    'm'
  );
  const match = readelfOutput.match(pattern);
  if (!match) {
    throw new Error(`Section ${sectionName} not found in readelf output`);
  }
  return {
    offset: parseInt(match[1], 16),
    size: parseInt(match[2], 16)
  };
}

function getSectionInfo(filePath, sectionName = UPDATE_INFO_SECTION) {
  const output = execFileSync('readelf', ['-S', '-W', filePath], {
    encoding: 'utf8'
  });
  return parseSectionInfo(output, sectionName);
}

function embedUpdateInfo(appImagePath, updateInfo, options = {}) {
  if (typeof updateInfo !== 'string' || updateInfo.length === 0) {
    throw new Error('updateInfo must be a non-empty string');
  }

  const sectionName = options.sectionName || UPDATE_INFO_SECTION;
  const resolveSection = options.getSectionInfo || getSectionInfo;
  const { offset, size } = resolveSection(appImagePath, sectionName);

  const encoded = Buffer.from(updateInfo, 'utf8');
  if (encoded.length + 1 > size) {
    throw new Error(
      `updateInfo length (${encoded.length} bytes + null terminator) exceeds ${sectionName} section size (${size} bytes)`
    );
  }

  const buf = Buffer.alloc(size);
  encoded.copy(buf);

  const fd = fs.openSync(appImagePath, 'r+');
  try {
    fs.writeSync(fd, buf, 0, size, offset);
  } finally {
    fs.closeSync(fd);
  }
}

function readUpdateInfo(appImagePath, options = {}) {
  const sectionName = options.sectionName || UPDATE_INFO_SECTION;
  const resolveSection = options.getSectionInfo || getSectionInfo;
  const { offset, size } = resolveSection(appImagePath, sectionName);

  const buf = Buffer.alloc(size);
  const fd = fs.openSync(appImagePath, 'r');
  try {
    fs.readSync(fd, buf, 0, size, offset);
  } finally {
    fs.closeSync(fd);
  }

  const nullIndex = buf.indexOf(0x00);
  const slice = nullIndex === -1 ? buf : buf.subarray(0, nullIndex);
  return slice.toString('utf8');
}

function generateZsync(appImagePath, zsyncPath, assetName, options = {}) {
  if (typeof zsyncPath !== 'string' || zsyncPath.length === 0) {
    throw new Error('zsyncPath must be a non-empty string');
  }
  if (typeof assetName !== 'string' || assetName.length === 0) {
    throw new Error('assetName must be a non-empty string');
  }

  const runExecFile = options.execFile || execFileSync;
  runExecFile('zsyncmake', ['-u', assetName, '-o', zsyncPath, appImagePath], {
    stdio: 'pipe'
  });
}

function printUsage() {
  console.error(
    'Usage:\n' +
      '  node scripts/embedAppImageUpdateInfo.js <appImagePath> <updateInfo> [--zsync <zsyncPath>] [--asset-name <assetName>]\n' +
      '  node scripts/embedAppImageUpdateInfo.js --verify <appImagePath> <expectedUpdateInfo>'
  );
}

function main(argv) {
  if (argv[0] === '--verify') {
    if (argv.length !== 3) {
      printUsage();
      process.exit(1);
    }
    const [, appImagePath, expected] = argv;
    const actual = readUpdateInfo(appImagePath);
    if (actual !== expected) {
      console.error(
        `Update info mismatch in ${appImagePath}: expected "${expected}", got "${actual}"`
      );
      process.exit(1);
    }
    return;
  }

  if (argv.length < 2) {
    printUsage();
    process.exit(1);
  }

  const [appImagePath, updateInfo, ...rest] = argv;
  let zsyncPath = null;
  let assetName = null;

  for (let i = 0; i < rest.length; i += 1) {
    const flag = rest[i];
    if (flag === '--zsync' && i + 1 < rest.length) {
      zsyncPath = rest[i + 1];
      i += 1;
    } else if (flag === '--asset-name' && i + 1 < rest.length) {
      assetName = rest[i + 1];
      i += 1;
    } else {
      printUsage();
      process.exit(1);
    }
  }

  embedUpdateInfo(appImagePath, updateInfo);
  const actual = readUpdateInfo(appImagePath);
  if (actual !== updateInfo) {
    throw new Error(
      `Verification failed after embedding: expected "${updateInfo}", got "${actual}"`
    );
  }

  if (zsyncPath) {
    generateZsync(
      appImagePath,
      zsyncPath,
      assetName || path.basename(appImagePath)
    );
  }
}

if (require.main === module) {
  try {
    main(process.argv.slice(2));
  } catch (err) {
    console.error(err.message);
    process.exit(1);
  }
}

module.exports = {
  embedUpdateInfo,
  generateZsync,
  getSectionInfo,
  parseSectionInfo,
  readUpdateInfo
};
