const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const { spawnSync } = require("node:child_process");

function normalizeHelperLineEndings(source) {
  return source.replace(/\r\n/g, "\n");
}

const helper = normalizeHelperLineEndings(fs.readFileSync("deploy/oracle/nusa-release-step.sh", "utf8"));
const blockPredicate = helper.match(/^backup_device_is_block\(\) \{[\s\S]*?^\}/m)?.[0];
const directDiskPredicate = helper.match(/^backup_device_is_direct_disk_name\(\) \{[\s\S]*?^\}/m)?.[0];
const directoryPredicate = helper.match(/^backup_path_is_directory\(\) \{[\s\S]*?^\}/m)?.[0];
const resolver = helper.match(/^backup_block_device_for_paths\(\) \{[\s\S]*?^\}/m)?.[0];
const bandwidthConstants = helper.match(/^readonly BACKUP_IO_BANDWIDTH_[A-Z_]+=\d+$/gm)?.join("\n");
const bandwidthValidator = helper.match(/^backup_io_bandwidth_is_valid\(\) \{[\s\S]*?^\}/m)?.[0];
assert.ok(blockPredicate, "root-owned helper must define the block-device predicate");
assert.ok(directDiskPredicate, "root-owned helper must define the strict direct-disk predicate");
assert.ok(directoryPredicate, "root-owned helper must define the backup-directory predicate");
assert.ok(resolver, "root-owned helper must contain the canonical backup topology resolver");
assert.ok(bandwidthConstants, "root-owned helper must define the bounded backup bandwidth constants");
assert.ok(bandwidthValidator, "root-owned helper must validate the backup bandwidth constant");

function runResolver({ mounts, devices, blocks = ["/dev/sda1", "/dev/sda"] }) {
  const quote = (value) => `'${String(value).replaceAll("'", "'\\''")}'`;
  const mountCases = Object.entries(mounts).map(([key, value]) => `${quote(key)}) printf '%s\\n' ${quote(value)} ;;`).join("\n");
  const deviceCases = Object.entries(devices).map(([key, value]) => `${quote(key)}) printf '%s\\n' ${quote(value)} ;;`).join("\n");
  const allowedBlocks = new Set(blocks);
  const blockOverride = `backup_device_is_block() { case "$1" in ${[...allowedBlocks].map((item) => `${item}) return 0 ;;`).join(" ")} *) return 1 ;; esac; }`;
  const script = `set -uo pipefail
die() { printf '%s\\n' "$*" >&2; return 1; }
${blockPredicate}
${directDiskPredicate}
${directoryPredicate}
${blockOverride}
backup_device_is_direct_disk_name() { case "$1" in /dev/sda|/dev/sdb|/dev/nvme0n1) return 0 ;; *) return 1 ;; esac; }
backup_path_is_directory() { return 0; }
findmnt() {
  local output="" target="" previous="" arg
  for arg in "$@"; do
    if [[ "$previous" == --output ]]; then output="$arg"; fi
    if [[ "$previous" == --target ]]; then target="$arg"; fi
    previous="$arg"
  done
  case "$output:$target" in
${mountCases}
    *) return 2 ;;
  esac
}
lsblk() {
  local output="" device="" previous="" arg
  for arg in "$@"; do
    if [[ "$previous" == --output ]]; then output="$arg"; fi
    device="$arg"
    previous="$arg"
  done
  case "$output:$device" in
${deviceCases}
    *) return 2 ;;
  esac
}
${resolver}
backup_block_device_for_paths "$@"`;
  // Pass the multiline harness over stdin. Windows CreateProcess quoting can
  // corrupt a large `bash -c <script>` argument before Git Bash receives it.
  return spawnSync("bash", ["-s", "--", "/var/lib/nusa/state.sqlite", "/var/backups/nusa"], {
    encoding: "utf8",
    input: script,
  });
}

function singleDisk({ stateSource = "/dev/sda1", backupSource = stateSource, stateFs = "ext4", backupFs = stateFs } = {}) {
  const mounts = {
    "SOURCE:/var/lib/nusa/state.sqlite": stateSource,
    "FSTYPE:/var/lib/nusa/state.sqlite": stateFs,
    "SOURCE:/var/backups/nusa": backupSource,
    "FSTYPE:/var/backups/nusa": backupFs,
  };
  const devices = {
    [`TYPE:${stateSource}`]: stateSource === "/dev/sda" ? "disk" : "part",
    [`PKNAME:${stateSource}`]: stateSource === "/dev/sda" ? "" : "sda",
    [`TYPE:${backupSource}`]: backupSource === "/dev/sda" ? "disk" : "part",
    [`PKNAME:${backupSource}`]: backupSource === "/dev/sda" ? "" : "sda",
    "TYPE:/dev/sda": "disk",
  };
  return { mounts, devices };
}

function runBandwidthValidator(source, value) {
  const constants = source.match(/^readonly BACKUP_IO_BANDWIDTH_[A-Z_]+=\d+$/gm)?.join("\n") ?? "";
  const validator = source.match(/^backup_io_bandwidth_is_valid\(\) \{[\s\S]*?^\}/m)?.[0] ?? "";
  return spawnSync("bash", ["-s", "--", String(value)], {
    encoding: "utf8",
    input: `set -uo pipefail\n${constants}\n${validator}\nbackup_io_bandwidth_is_valid \"$1\"\n`,
  });
}

function assertBandwidthBoundaries(source) {
  const values = Object.fromEntries([...source.matchAll(/^readonly (BACKUP_IO_BANDWIDTH_[A-Z_]+)=(\d+)$/gm)].map((match) => [match[1], Number(match[2])]));
  const minimum = values.BACKUP_IO_BANDWIDTH_MIN_BYTES_PER_SECOND;
  const maximum = values.BACKUP_IO_BANDWIDTH_MAX_BYTES_PER_SECOND;
  const cap = values.BACKUP_IO_BANDWIDTH_BYTES_PER_SECOND;
  assert.equal(minimum, 1024 * 1024);
  assert.equal(maximum, 64 * 1024 * 1024);
  assert.equal(cap, 16 * 1024 * 1024);
  for (const accepted of [minimum, cap, maximum]) {
    const result = runBandwidthValidator(source, accepted);
    assert.equal(result.status, 0, `${accepted} B/s should be accepted: ${result.stderr}`);
  }
  for (const refused of [minimum - 1, maximum + 1, 0, "", "NaN", "1.5", "010", "999999999999999999"]) {
    const result = runBandwidthValidator(source, refused);
    assert.notEqual(result.status, 0, `${String(refused)} must be refused`);
  }
}

function assertBackupIoContract(source) {
  const backupStart = source.indexOf("  backup)");
  const backupEnd = source.indexOf("\n\n  preflight)", backupStart);
  const backupCase = source.slice(backupStart, backupEnd);
  const resolverBody = source.match(/^backup_block_device_for_paths\(\) \{[\s\S]*?^\}/m)?.[0] ?? "";
  assert.match(source, /readonly BACKUP_IO_BANDWIDTH_BYTES_PER_SECOND=16777216/);
  assert.match(source, /readonly BACKUP_IO_BANDWIDTH_MIN_BYTES_PER_SECOND=1048576/);
  assert.match(source, /readonly BACKUP_IO_BANDWIDTH_MAX_BYTES_PER_SECOND=67108864/);
  assert.match(backupCase, /backup_io_bandwidth_is_valid "\$BACKUP_IO_BANDWIDTH_BYTES_PER_SECOND"/);
  assert.match(backupCase, /IOReadBandwidthMax=\$\{backup_device\} \$\{BACKUP_IO_BANDWIDTH_BYTES_PER_SECOND\}/);
  assert.match(backupCase, /IOWriteBandwidthMax=\$\{backup_device\} \$\{BACKUP_IO_BANDWIDTH_BYTES_PER_SECOND\}/);
  assert.doesNotMatch(backupCase, /IO(?:Read|Write)BandwidthMax=\$\{backup_device\} 1048576/);
  assert.match(backupCase, /systemd-run --quiet --collect --scope/);
  assert.match(backupCase, /nice -n 19 runuser -u "\$SERVICE_USER"/);
  assert.match(resolverBody, /\[\[ "\$state_disk" == "\$backup_disk" \]\]/);
  assert.match(resolverBody, /backup directory and state database are on different backing disks/);
}

test("backup helper contract and mutation fixtures handle CRLF checkouts", () => {
  const crlfHelper = helper.replace(/\n/g, "\r\n");
  const normalizedHelper = normalizeHelperLineEndings(crlfHelper);
  assert.notEqual(crlfHelper, normalizedHelper, "CRLF fixture must contain carriage returns");
  assertBandwidthBoundaries(normalizedHelper);
  assertBackupIoContract(normalizedHelper);

  const topologyGuard = /  \[\[ "\$state_disk" == "\$backup_disk" \]\] \\\n    \|\| \{ die "backup directory and state database are on different backing disks"; return 1; \}/;
  const withoutTopologyGuard = normalizedHelper.replace(topologyGuard, "  true");
  assert.notEqual(withoutTopologyGuard, normalizedHelper, "CRLF topology mutation fixture must alter the normalized helper");
  assert.throws(() => assertBackupIoContract(withoutTopologyGuard), "CRLF checkout topology guard removal must be detected");
});

test("backup bandwidth stays shared, bounded and mutation-checked without changing backup isolation", () => {
  assertBandwidthBoundaries(helper);
  assertBackupIoContract(helper);

  const validator = helper.match(/^backup_io_bandwidth_is_valid\(\) \{[\s\S]*?^\}/m)?.[0];
  assert.ok(validator);
  const minimumGuard = "numeric >= BACKUP_IO_BANDWIDTH_MIN_BYTES_PER_SECOND && ";
  const maximumGuard = " && numeric <= BACKUP_IO_BANDWIDTH_MAX_BYTES_PER_SECOND";
  const withoutMinimum = helper.replace(validator, validator.replace(minimumGuard, ""));
  const withoutMaximum = helper.replace(validator, validator.replace(maximumGuard, ""));
  assert.notEqual(withoutMinimum, helper, "minimum-bound mutation fixture must alter the validator");
  assert.notEqual(withoutMaximum, helper, "maximum-bound mutation fixture must alter the validator");
  assert.throws(() => assertBandwidthBoundaries(withoutMinimum), "removing the minimum guard must be detected");
  assert.throws(() => assertBandwidthBoundaries(withoutMaximum), "removing the maximum guard must be detected");

  const differentWriteCap = helper.replace(
    "IOWriteBandwidthMax=${backup_device} ${BACKUP_IO_BANDWIDTH_BYTES_PER_SECOND}",
    "IOWriteBandwidthMax=${backup_device} ${BACKUP_IO_BANDWIDTH_MIN_BYTES_PER_SECOND}",
  );
  assert.throws(() => assertBackupIoContract(differentWriteCap), "read and write caps must use the same constant");
  assert.throws(() => assertBackupIoContract(helper.replace("systemd-run --quiet --collect --scope", "systemd-run --quiet --collect")), "scope removal must be detected");
  assert.throws(() => assertBackupIoContract(helper.replace("nice -n 19 runuser", "runuser")), "nice 19 removal must be detected");

  const topologyGuard = /  \[\[ "\$state_disk" == "\$backup_disk" \]\] \\\n    \|\| \{ die "backup directory and state database are on different backing disks"; return 1; \}/;
  const withoutTopologyGuard = helper.replace(topologyGuard, "  true");
  assert.notEqual(withoutTopologyGuard, helper, "topology mutation fixture must alter the helper");
  assert.throws(() => assertBackupIoContract(withoutTopologyGuard), "removing the single-disk guard must be detected");
});

test("the installed root-owned helper resolves the first backup without reading a resolver from the old release", () => {
  const helperDefinition = helper.indexOf("backup_block_device_for_paths() {");
  const dispatch = helper.indexOf('case "$verb" in');
  const backupStart = helper.indexOf("  backup)");
  const backupCase = helper.slice(backupStart, helper.indexOf("\n\n  preflight)", backupStart));
  assert.ok(helperDefinition >= 0 && helperDefinition < dispatch);
  assert.match(backupCase, /backup_block_device_for_paths "\$state_db" "\$backup_dir"/);
  assert.doesNotMatch(backupCase, /script_in .*oracle-backup-device/);
  assert.match(backupCase, /IOReadBandwidthMax=\$\{backup_device\} \$\{BACKUP_IO_BANDWIDTH_BYTES_PER_SECOND\}/);
  assert.match(backupCase, /IOWriteBandwidthMax=\$\{backup_device\} \$\{BACKUP_IO_BANDWIDTH_BYTES_PER_SECOND\}/);

  const fixture = singleDisk();
  const result = runResolver(fixture);
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stdout, "/dev/sda");
});

test("the verified database and backup directory can share a single ext4 or xfs disk", () => {
  for (const filesystem of ["ext4", "xfs"]) {
    const result = runResolver(singleDisk({ stateFs: filesystem, backupFs: filesystem }));
    assert.equal(result.status, 0, result.stderr);
    assert.equal(result.stdout, "/dev/sda");
  }
});

test("multi-device and unsupported filesystems fail closed", () => {
  const btrfs = singleDisk({ stateFs: "btrfs", backupFs: "btrfs" });
  const btrfsResult = runResolver(btrfs);
  assert.notEqual(btrfsResult.status, 0);
  assert.match(btrfsResult.stderr, /filesystem type is not supported/);

  const bindMount = singleDisk({ stateSource: "/dev/sda1[/var/lib/nusa]" });
  const bindResult = runResolver({ ...bindMount, blocks: [] });
  assert.notEqual(bindResult.status, 0);
  assert.match(bindResult.stderr, /verified local block device/);
});

test("backup data on a different disk fails closed instead of leaving writes uncapped", () => {
  const fixture = singleDisk({ backupSource: "/dev/sdb1" });
  Object.assign(fixture.devices, {
    "TYPE:/dev/sdb1": "part",
    "PKNAME:/dev/sdb1": "sdb",
    "TYPE:/dev/sdb": "disk",
  });
  const result = runResolver({ ...fixture, blocks: ["/dev/sda1", "/dev/sda", "/dev/sdb1", "/dev/sdb"] });
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /different backing disks/);
});

test("direct disk device names are validated and ambiguous parent chains fail closed", () => {
  const direct = {
    mounts: {
      "SOURCE:/var/lib/nusa/state.sqlite": "/dev/sda",
      "FSTYPE:/var/lib/nusa/state.sqlite": "ext4",
      "SOURCE:/var/backups/nusa": "/dev/sda",
      "FSTYPE:/var/backups/nusa": "ext4",
    },
    devices: { "TYPE:/dev/sda": "disk", "PKNAME:/dev/sda": "" },
  };
  const directResult = runResolver({ ...direct, blocks: ["/dev/sda"] });
  assert.equal(directResult.status, 0, directResult.stderr);
  assert.equal(directResult.stdout, "/dev/sda");

  const badName = runResolver({
    mounts: { ...direct.mounts, "SOURCE:/var/lib/nusa/state.sqlite": "/dev/sda[bad]" },
    devices: direct.devices,
    blocks: ["/dev/sda[bad]", "/dev/sda"],
  });
  assert.notEqual(badName.status, 0);
  assert.match(badName.stderr, /verified local block device/);

  const singleParentLayered = {
    ...singleDisk({ stateSource: "/dev/mapper/nusa" }),
    devices: {
      "TYPE:/dev/mapper/nusa": "lvm",
      "PKNAME:/dev/mapper/nusa": "sda",
      "TYPE:/dev/sda": "disk",
    },
  };
  const layered = runResolver({ ...singleParentLayered, blocks: ["/dev/mapper/nusa", "/dev/sda"] });
  assert.notEqual(layered.status, 0);
  assert.match(layered.stderr, /topology is ambiguous/);

  const multipleParents = {
    ...singleDisk({ stateSource: "/dev/mapper/nusa" }),
    devices: {
      "TYPE:/dev/mapper/nusa": "lvm",
      "PKNAME:/dev/mapper/nusa": "sda2\\nsdb2",
      "TYPE:/dev/sda": "disk",
    },
  };
  const ambiguous = runResolver({ ...multipleParents, blocks: ["/dev/mapper/nusa", "/dev/sda"] });
  assert.notEqual(ambiguous.status, 0);
  assert.match(ambiguous.stderr, /topology is ambiguous/);
});
