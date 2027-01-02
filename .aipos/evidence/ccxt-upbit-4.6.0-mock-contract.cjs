const assert = require('node:assert/strict');
const fs = require('node:fs');
const test = require('node:test');
const { createHash } = require('node:crypto');
// Source is the exact CCXT 4.6.0 package/js/src/upbit.js module. Run the companion
// fetch-and-test script, which verifies the npm tarball and supplies this local source path.
const CCXT_UPBIT_SHA256 = '413ced146333fdf530912c9b9e395c3a9ac1d903226cd05a9cc46f122186a329';

class Exchange { describe() { return {}; } }
class ExchangeError extends Error {}
class BadRequest extends Error {}
class AuthenticationError extends Error {}
class InvalidOrder extends Error {}
class InsufficientFunds extends Error {}
class OrderNotFound extends Error {}
class PermissionDenied extends Error {}
class AddressPending extends Error {}
class ArgumentsRequired extends Error {}
const Precise = { stringMul: (a, b) => String(Number(a) * Number(b)), stringMax: (a, b) => String(Math.max(Number(a), Number(b))) };
const TICK_SIZE = {};
const jwt = {};
const sha512 = () => '';
const sha256 = () => '';

const sourcePath = process.env.NUSA_CCXT_UPBIT_SOURCE;
assert.ok(sourcePath, 'run run-ccxt-upbit-4.6.0-mock-contract.sh to verify and supply the pinned CCXT source');
let source = fs.readFileSync(sourcePath, 'utf8');
assert.equal(createHash('sha256').update(source).digest('hex'), CCXT_UPBIT_SHA256, 'unexpected CCXT Upbit source version');
source = source.replace(/^import .*;\s*$/gm, '').replace('export default class upbit', 'class upbit');
const Upbit = new Function('Exchange','ExchangeError','BadRequest','AuthenticationError','InvalidOrder','InsufficientFunds','OrderNotFound','PermissionDenied','AddressPending','ArgumentsRequired','Precise','TICK_SIZE','jwt','sha512','sha256', `${source}\nreturn upbit;`)(Exchange,ExchangeError,BadRequest,AuthenticationError,InvalidOrder,InsufficientFunds,OrderNotFound,PermissionDenied,AddressPending,ArgumentsRequired,Precise,TICK_SIZE,jwt,sha512,sha256);

function client() {
  const x = new Upbit();
  x.id = 'upbit'; x.options = {}; x.deepExtend = (a,b) => Object.assign({}, a, b); x.fees = {trading:{taker:0.0005,maker:0.0005}};
  x.markets = {'BTC/KRW': {id:'KRW-BTC'}};
  x.market = (symbol) => x.markets[symbol];
  x.safeDict = (obj,key) => obj?.[key] && typeof obj[key] === 'object' ? obj[key] : undefined;
  x.safeString = (obj,key) => typeof obj?.[key] === 'string' ? obj[key] : undefined;
  x.safeString2 = (obj,k1,k2) => x.safeString(obj,k1) ?? x.safeString(obj,k2);
  x.safeStringLower2 = (obj,k1,k2) => (x.safeString2(obj,k1,k2) ?? '').toLowerCase() || undefined;
  x.safeBool = (obj,key,fallback=false) => typeof obj?.[key] === 'boolean' ? obj[key] : fallback;
  x.safeNumber = (obj,key,fallback=undefined) => obj?.[key] === undefined ? fallback : Number(obj[key]);
  x.safeCurrencyCode = (v) => v;
  x.safeMarketStructure = (v) => v;
  x.parseNumber = Number;
  x.priceToPrecision = (_s,v) => String(v);
  x.amountToPrecision = (_s,v) => String(v);
  x.costToPrecision = (_s,v) => String(v);
  x.numberToString = String;
  x.omit = (obj, keys) => { const out={...obj}; for (const k of (Array.isArray(keys)?keys:[keys])) delete out[k]; return out; };
  x.extend = (...args) => Object.assign({}, ...args);
  x.isPostOnly = () => false;
  x.parseOrder = (v) => v;
  x.parseOrders = (v) => v;
  x.handleUntilOption = (_k,r,p) => [r,p];
  x.calls = [];
  x.privatePostOrders = async (r) => {x.calls.push(['POST /v1/orders',r]); return {uuid:'mock-uuid',state:'wait',...r};};
  x.privateDeleteOrder = async (r) => {x.calls.push(['DELETE /v1/order',r]); return {uuid:r.uuid,state:'cancel'};};
  x.privateGetOrder = async (r) => {x.calls.push(['GET /v1/order',r]); return {uuid:r.uuid,state:'wait'};};
  x.privateGetOrdersOpen = async (r) => {x.calls.push(['GET /v1/orders/open',r]); return [];};
  x.privateGetOrdersClosed = async (r) => {x.calls.push(['GET /v1/orders/closed',r]); return [];};
  return x;
}

test('4.6.0 public market listing calls Upbit market/all without private authentication', async () => {
  const x=client(); x.publicGetMarketAll=async (r)=>{x.calls.push(['GET /market/all',r]);return [{market:'KRW-BTC'}]}; x.parseMarkets=(r)=>r.map((m)=>m.market);
  assert.deepEqual(await x.fetchMarkets(),['KRW-BTC']); assert.deepEqual(x.calls[0],['GET /market/all',{}]);
});
test('4.6.0 market buy sends quote KRW amount as Upbit price order', async () => {
  const x=client(); await x.createOrder('BTC/KRW','market','buy',15000,undefined,{clientOrderId:'nusa-1'});
  assert.deepEqual(x.calls[0],['POST /v1/orders',{market:'KRW-BTC',side:'bid',ord_type:'price',price:'15000',identifier:'nusa-1'}]);
});
test('4.6.0 market buy cost override maps to the same quote amount field', async () => {
  const x=client(); await x.createOrder('BTC/KRW','market','buy',undefined,undefined,{cost:'24000',clientOrderId:'nusa-2'});
  assert.deepEqual(x.calls[0][1],{market:'KRW-BTC',side:'bid',ord_type:'price',price:'24000',identifier:'nusa-2'});
});
test('4.6.0 LIMIT FOK preserves amount, price and client identifier', async () => {
  const x=client(); await x.createOrder('BTC/KRW','limit','buy',0.001,50000,{timeInForce:'FOK',clientOrderId:'nusa-3'});
  assert.deepEqual(x.calls[0][1],{market:'KRW-BTC',side:'bid',ord_type:'limit',price:'50000',volume:'0.001',identifier:'nusa-3',time_in_force:'fok'});
});
test('4.6.0 market sell maps base quantity and cancellation uses UUID', async () => {
  const x=client(); await x.createOrder('BTC/KRW','market','sell',0.01); await x.cancelOrder('mock-uuid');
  assert.deepEqual(x.calls[0][1],{market:'KRW-BTC',side:'ask',ord_type:'market',volume:'0.01'});
  assert.deepEqual(x.calls[1],['DELETE /v1/order',{uuid:'mock-uuid'}]);
});
test('4.6.0 order lookup and open/closed/canceled methods route to order endpoints', async () => {
  const x=client(); await x.fetchOrder('mock-uuid'); await x.fetchOpenOrders('BTC/KRW',undefined,25); await x.fetchClosedOrders('BTC/KRW',1000,20); await x.fetchCanceledOrders('BTC/KRW',1000,20);
  assert.deepEqual(x.calls.map(c=>c[0]),['GET /v1/order','GET /v1/orders/open','GET /v1/orders/closed','GET /v1/orders/closed']);
  assert.equal(x.calls[2][1].state,'done'); assert.equal(x.calls[3][1].state,'cancel');
});
test('4.6.0 order lookup maps positional id to UUID and passes explicit identifier through params', async () => {
  const x=client(); await x.fetchOrder('mock-uuid'); await x.fetchOrder(undefined,undefined,{identifier:'nusa-4'});
  assert.deepEqual(x.calls[0],['GET /v1/order',{uuid:'mock-uuid'}]);
  assert.deepEqual(x.calls[1],['GET /v1/order',{uuid:undefined,identifier:'nusa-4'}]);
});
test('4.6.0 market metadata has generic 1e-8 precision and no order minima', () => {
  const x=client(); const m=x.parseMarket({market:'KRW-BTC'});
  assert.equal(m.precision.price,1e-8); assert.equal(m.precision.amount,1e-8);
  assert.equal(m.limits.amount.min,undefined); assert.equal(m.limits.cost.min,undefined); assert.equal(m.limits.price.min,undefined);
});
test('4.6.0 private market lookup exposes dynamic cost minima but still omits KRW price-unit precision', async () => {
  const x=client(); x.privateGetOrdersChance=async (r)=>{x.calls.push(['GET /v1/orders/chance',r]);return {bid_fee:'0.0005',ask_fee:'0.0006',market:{id:'KRW-BTC',name:'BTC/KRW',state:'active',bid:{currency:'KRW',price_unit:'100',min_total:5000},ask:{currency:'BTC',price_unit:'100',min_total:5000},max_total:'100000000'}}};
  const m=await x.fetchMarketById('KRW-BTC');
  assert.equal(m.limits.cost.min,5000); assert.equal(m.limits.cost.max,100000000); assert.equal(m.precision.price,1e-8);
  assert.deepEqual(x.calls[0],['GET /v1/orders/chance',{market:'KRW-BTC'}]);
});
test('4.6.0 surfaces no aggregate order/trade-history method; an unknown create response is surfaced after one call', async () => {
  const x=client(); assert.equal(x.describe().has.fetchOrders,false); assert.equal(x.describe().has.fetchMyTrades,false);
  let count=0; x.privatePostOrders=async()=>{count++;throw new Error('mock timeout after send');};
  await assert.rejects(x.createOrder('BTC/KRW','market','buy',15000)); assert.equal(count,1);
});
