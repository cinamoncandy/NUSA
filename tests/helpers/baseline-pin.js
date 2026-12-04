"use strict";
// CP8: the owner baseline strategy pin as the cloud code defines it (the compiled module), for tests that need a grant naming the baseline.
const mod = require("../../dist/apps/cloud/src/ownerBaselinePaperStrategy.js");
module.exports = { BASELINE_ID: mod.OWNER_BASELINE_CANDIDATE_ID, BASELINE_HASH: mod.OWNER_BASELINE_SPECIFICATION_HASH };
