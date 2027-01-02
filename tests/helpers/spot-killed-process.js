"use strict";
// The process that is killed. It has a database file and a line to the venue, which lives in the process of the test, and nothing else.
const { rest, storage, krw, A, Venue, Kept, say, answersAt, LATE, result } = require("./spot-invented-account.js");
const [, , file, start] = process.argv, asked = new Map(), venue = new Venue(krw(1)); let rows = [], next = 0, account = null;
venue.accounts = () => rows; venue.request = (path, query, _signal, method, body) => new Promise((done, failed) => { next += 1; asked.set(next, { done, failed }); process.send({ id: next, ask: [path, query, null, method, body] }); });
const work = { start: async () => { account = await new Kept(venue, ["S", "T"], { db: new storage.SqliteDatabase(file), closeUnknown: true }).start(); return { lost: account.lost, neverArrived: account.neverArrived }; }, round: async ({ round }) => { await account.round(answersAt(round, venue.now), LATE); return {}; },
  sell: async () => { await account.settle(); await account.round(() => say("SELL", venue.now)); return {}; }, end: async ({ lost, coins }) => { await account.settle(); return result(account, BigInt(start), lost, BigInt(coins)); } };
process.on("message", async (message) => {
  if (message.id !== undefined) { const { done, failed } = asked.get(message.id); asked.delete(message.id); if (message.error) failed(rest.mapUpbitError(message.error[0], { error: { name: message.error[1], message: "synthetic" } }, "refused")); else done(message.value); return; }
  venue.now = message.now; venue.price.set(A, message.price); rows = message.rows; let said; try { said = await work[message.do](message); } catch (error) { said = { failed: `${message.do}: ${error.stack}` }; } process.send(said);
});
process.on("disconnect", () => process.exit());
