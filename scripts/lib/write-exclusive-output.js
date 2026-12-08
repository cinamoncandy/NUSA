"use strict";

const fs = require("node:fs");

function writeExclusiveOutput(filePath, contents) {
  let fd;
  let created = false;
  try {
    fd = fs.openSync(filePath, "wx", 0o600);
    created = true;
    fs.writeFileSync(fd, contents);
    fs.fsyncSync(fd);
  } catch (error) {
    if (fd != null) {
      fs.closeSync(fd);
      fd = undefined;
    }
    if (created) fs.unlinkSync(filePath);
    throw error;
  } finally {
    if (fd != null) fs.closeSync(fd);
  }
}

module.exports = { writeExclusiveOutput };
