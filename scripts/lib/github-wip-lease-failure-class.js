"use strict";

/**
 * Read-only classifier: why can an encrypted WIP/Lease state not be read? It never prints, returns or logs the key or any plaintext; it returns one
 * of a closed set of labels.
 *
 * parseEncryptedState / decryptJson collapse every cause into ENCRYPTED_PAYLOAD_INVALID, so the existing concordance probe can only say
 * STATE_UNREADABLE. The causes are separable with exported parts of the same library, each in a fixed order:
 *   1. ENVELOPE_STRUCTURE_INVALID  the stored text is not a well-formed envelope (key-independent: damaged or foreign ciphertext)
 *   2. KEY_FORMAT_INVALID          the key is missing or not a canonical 32-byte base64 value (state-independent)
 *   3. AUTH_FAILED                 envelope and key are both well-formed but AES-GCM refuses: the key is the wrong one OR the ciphertext/tag was altered.
 *                                  These two cannot be told apart without a key check value stored with the state (see the design note in the WO).
 *   4. PLAINTEXT_INVALID           it decrypted, so the key IS the right one, but the content is not an acceptable state
 *   5. READABLE                    it decrypted and validates: key and state are in concordance
 * Pure and synchronous; it performs no I/O.
 */

const lease = require("./github-wip-lease");

const CLASSES = Object.freeze(["ENVELOPE_STRUCTURE_INVALID", "KEY_FORMAT_INVALID", "AUTH_FAILED", "PLAINTEXT_INVALID", "READABLE"]);

function classifyStateReadFailure(text, rawKey, now) {
  try { lease.parseEnvelope(text, "state"); } catch { return "ENVELOPE_STRUCTURE_INVALID"; }
  try { lease.parseEncryptionKey(rawKey); } catch { return "KEY_FORMAT_INVALID"; }
  // decryptJson also reports a decrypted but non-JSON payload as a failure; a state written by this library is always JSON, so that case is not separated here.
  try { lease.decryptJson(text, rawKey, "state"); } catch { return "AUTH_FAILED"; }
  try { lease.parseEncryptedState(text, now, rawKey); } catch { return "PLAINTEXT_INVALID"; }
  return "READABLE";
}

module.exports = { CLASSES, classifyStateReadFailure };
