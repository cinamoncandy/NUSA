# SQLite Control Plane v0.2

## Scope

This slice persists mobile control decisions without adding live trading, private exchange APIs, credentials, or withdrawal capability.

## Transaction boundary

A control command is handled inside one `BEGIN IMMEDIATE` transaction:

1. load persisted runtime state;
2. load and replay the complete audit ledger;
3. verify runtime mode, kill-switch state, and ledger hash;
4. validate and decide the command;
5. append one hash-chained audit record;
6. update the singleton runtime state;
7. commit.

Any failure rolls back both the audit append and runtime update.

## Tables

- `control_runtime_state`: singleton runtime mode, health, kill switch, ordering timestamp, and latest ledger hash.
- `control_audit_records`: append-only sequence, previous hash, canonical event JSON, and record hash.

## Fail-closed conditions

- storage not initialized;
- audit replay failure;
- runtime/audit mode mismatch;
- runtime/audit kill-switch mismatch;
- ledger hash mismatch;
- sequence or previous-hash conflict;
- persistence failure.

## Restart semantics

On restart, the service replays the stored audit records and compares the result with the persisted runtime snapshot. A mismatch prevents further command execution.

## Safety boundary

Supported commands remain `PAUSE`, `EMERGENCY_STOP`, and strongly authenticated `RESUME_PAPER`. Live activation and exchange order execution are intentionally absent.

## Datascale offline candidate, PAPER only

The operator reported a matching dashboard database without control tables and nine inspected backups without recognized control objects. Retention limits prevent concluding that control history never existed. Investigate any prior stop or missing history before considering first installation.

The offline tool is for a trusted standalone snapshot in a private directory on the same host. Build the reviewed commit first. Use synthetic data for development. Processing a production backup requires separate authorization. Never send a backup to a developer machine. Keep the existing host I/O limits and ensure room for a second database and temporary SQLite files.

```sh
node scripts/paper-control-offline.js "$ABSOLUTE_SNAPSHOT" "$NEW_PRIVATE_DIRECTORY" "$EXPECTED_SHA256"
```

Use an independently recorded digest from the approved backup run. The adjacent manifest alone does not authenticate a backup. The tool requires a new directory, verifies the copied bytes, rejects residual control objects, runs integrity and foreign key checks, and reopens the stopped copy for canonical replay. The output contains the full sensitive database. Treat interrupted directories as unverified and keep them private. Never reuse an output directory.

`STOPPED_COPY_VERIFIED` covers only that snapshot. The control singleton starts STOPPED with healthy false, no accepted timestamp and an empty audit chain. The dashboard can report FAULTED until independent health is established. No stop is fabricated and no resume is authorized. The candidate may already lag the writer. Never substitute it for the live database. Cutover, writer fencing, history reconciliation, independent approval and rollback remain separate decisions.
