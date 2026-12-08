"use strict";

const fs = require("node:fs");
const path = require("node:path");
const { randomUUID } = require("node:crypto");

const DIRECTORY_SYNC_UNSUPPORTED = new Set(["EINVAL", "ENOTSUP", "EOPNOTSUPP"]);

function syncParentDirectory(directoryPath) {
  // Node does not expose a portable directory-flush operation on Windows.
  if (process.platform === "win32") return false;

  let directoryFd;
  try {
    directoryFd = fs.openSync(directoryPath, "r");
    fs.fsyncSync(directoryFd);
    return true;
  } catch (error) {
    if (DIRECTORY_SYNC_UNSUPPORTED.has(error?.code)) return false;
    throw error;
  } finally {
    if (directoryFd != null) fs.closeSync(directoryFd);
  }
}

/**
 * Write and fsync a sibling temporary file, then publish it with an atomic hard link.
 * linkSync fails with EEXIST instead of replacing an existing result, and readers see
 * either no destination or the complete, already-synced file. The temporary file is
 * removed on success and on every pre-publication failure.
 */
function writeExclusiveOutput(filePath, contents) {
  const directoryPath = path.dirname(filePath);
  const tempPath = path.join(directoryPath, `.${path.basename(filePath)}.${process.pid}.${randomUUID()}.tmp`);
  let fd;
  let tempCreated = false;
  let operationError;

  try {
    fd = fs.openSync(tempPath, "wx", 0o600);
    tempCreated = true;
    fs.writeFileSync(fd, contents);
    fs.fsyncSync(fd);
    fs.closeSync(fd);
    fd = undefined;

    fs.linkSync(tempPath, filePath);
    // On POSIX filesystems this makes the new directory entry durable. Windows and
    // filesystems without directory fsync still get atomic publication/no-overwrite,
    // but the directory entry's crash durability cannot be guaranteed here.
    syncParentDirectory(directoryPath);
  } catch (error) {
    operationError = error;
    throw error;
  } finally {
    let cleanupError;
    if (fd != null) {
      try { fs.closeSync(fd); } catch (error) { cleanupError = error; }
    }
    if (tempCreated) {
      try { fs.unlinkSync(tempPath); } catch (error) {
        if (error?.code !== "ENOENT" && !cleanupError) cleanupError = error;
      }
    }
    if (!operationError && cleanupError) throw cleanupError;
  }
}

module.exports = { writeExclusiveOutput, syncParentDirectory };
