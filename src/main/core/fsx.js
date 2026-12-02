'use strict';

const fs = require('node:fs');
const fsp = require('node:fs/promises');
const path = require('node:path');

let tmpSeq = 0;

function tmpName(file) {
  return path.join(path.dirname(file), `.${path.basename(file)}.${process.pid}-${++tmpSeq}.tmp`);
}

async function writeJsonAtomic(file, data) {
  const dir = path.dirname(file);
  await fsp.mkdir(dir, { recursive: true });
  const tmp = tmpName(file);
  try {
    await fsp.writeFile(tmp, JSON.stringify(data), 'utf8');
    await fsp.rename(tmp, file);
  } catch (err) {
    try {
      await fsp.unlink(tmp);
    } catch {

    }
    throw err;
  }
}

function writeJsonAtomicSync(file, data) {
  writeTextAtomicSync(file, JSON.stringify(data));
}

function writeTextAtomicSync(file, text) {
  const dir = path.dirname(file);
  fs.mkdirSync(dir, { recursive: true });
  const temp = tmpName(file);
  try {
    fs.writeFileSync(temp, text, 'utf8');
    fs.renameSync(temp, file);
  } catch (err) {
    try {
      fs.unlinkSync(temp);
    } catch {

    }
    throw err;
  }
}

async function writeFileAtomic(filePath, data, encoding) {
  await fsp.mkdir(path.dirname(filePath), { recursive: true });
  const tmp = tmpName(filePath);
  try {
    await fsp.writeFile(tmp, data, encoding);
    await fsp.rename(tmp, filePath);
  } catch (err) {
    try {
      await fsp.unlink(tmp);
    } catch {

    }
    throw err;
  }
}

async function copyDir(fromDir, toDir) {
  await fsp.mkdir(toDir, { recursive: true });
  for (const entry of await fsp.readdir(fromDir, { withFileTypes: true })) {
    const src = path.join(fromDir, entry.name);
    const dst = path.join(toDir, entry.name);
    if (entry.isDirectory()) await copyDir(src, dst);
    else await fsp.copyFile(src, dst);
  }
}

async function rm(dir) {
  await fsp.rm(dir, { recursive: true, force: true });
}

module.exports = { writeJsonAtomic, writeJsonAtomicSync, writeTextAtomicSync, writeFileAtomic, copyDir, rm, tmpName };
