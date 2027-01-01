const fs=require('fs'),os=require('os'),path=require('path');const C=process.argv[2];const c=require(C+'/scripts/alpha-lab/cohort1.js');
const D=864e5,F=c.FIRST_SIGNAL_DAY,U=Array.from({length:56},(_,i)=>'KRW-M'+String(i).padStart(2,'0'));
const day=s=>Date.parse(s+'T00:00:00Z');let seed=5;const R=()=>(seed=(seed*1103515245+12345)%2147483648)/2147483648;
const px=new Map(U.map(m=>{const x=new Map();let p=100;for(let t=F-30*D;t<=F+80*D;t+=D){p*=1+(R()-.5)*.06;x.set(t,p)}return[m,x]}));
// invented prices; only the two calendar end dates are real
for(const[m,e]of[['KRW-M10','2027-01-11'],['KRW-M20','2027-01-18']])for(const t of[...px.get(m).keys()])if(t>day(e))px.get(m).delete(t);
const rows=c.buildRows(U,px,F+70*D);
for(const id in rows)console.log(id,'drops:',rows[id].filter(r=>r.droppedMarkets).map(r=>r.day+'x'+r.droppedMarkets).join(' ')||'none','| gap rows',rows[id].filter(r=>r.gapMarkets).map(r=>r.day).join(' '),'| rebalances',rows[id].filter(r=>r.rebalance).map(r=>r.day).slice(5,10).join(' '));
(async()=>{const dir=fs.mkdtempSync(path.join(os.tmpdir(),'c1-'));const rf=dir+'/r.json';fs.writeFileSync(rf,JSON.stringify({schemaVersion:1,evaluation:'S2-S4',firstDayUtc:'2026-11-05',lastDayUtc:'2026-12-05',status:'FINALIZED_AND_RELEASED',resultSha256:'a'.repeat(64),reviewSha256:'b'.repeat(64),releasedAtUtc:'2026-12-20T00:00:00.000Z'}));
 const log=console.log;const run=async(d,bad)=>{const now=day(d)+40*6e4;const f=async(u,through,_i,from)=>{const o=new Map();o.errors=[];for(const m of u){if(bad&&m===bad){o.errors.push({m,error:'HTTP_500'});o.set(m,new Map());continue}o.set(m,new Map([...px.get(m)].filter(([t])=>t>=from(m)&&t<=through)))}return o};
  console.log=()=>{};try{const r=await c.record(dir+'/d',{now,receiptFile:rf,loadMarkets:()=>U,fetchMarkets:f});console.log=log;const s=JSON.parse(fs.readFileSync(dir+'/d/status.json'));log(d,r||'recorded','errors',s.fetchErrorsThisRun)}catch(e){console.log=log;log(d,'FAILED',e.message)}};
 for(const[d,b]of[['2027-01-08'],['2027-01-09','KRW-M03'],['2027-01-10'],['2027-01-11'],['2027-01-20']])await run(d,b);
 fs.rmSync(dir,{recursive:true})})();
