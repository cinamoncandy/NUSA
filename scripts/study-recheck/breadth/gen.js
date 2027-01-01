// Invented candles only. Writes the cases and the answers of the registered code.
const B=require(process.argv[2]+"/scripts/alpha-lab/breadth-look.js"),fs=require("fs");Date.now=()=>Date.parse("2027-07-01T00:00:00Z");
let z=Number(process.argv[3]);const r=()=>{z=(z+0x6D2B79F5)|0;let t=Math.imul(z^z>>>15,1|z);t=t+Math.imul(t^t>>>7,61|t)^t;return((t^t>>>14)>>>0)/2**32},g=()=>Math.sqrt(-2*Math.log(1-r()))*Math.cos(2*Math.PI*r());
fs.writeFileSync(process.argv[4],"");const out={write:t=>fs.appendFileSync(process.argv[4],t),end(){}},looks=["L30","L60"],full=process.argv[5]==="full";const end=Date.now;const n=full?6:160;
for(let c=0;c<n;c++){const look=full?["L90","L183"][c%2]:looks[c%2],held=B.LOOKS[look].heldDays,drift=(r()-.55)*.02,vol=r()*.05,miss=[0,0,.002,.01,.05][Math.floor(r()*5)],few=r()<.15,turn=Math.floor(r()*held);const m=new Map(),data={},mk=Array.from({length:400},()=>g());
 for(const k of B.MARKETS){const start=r()<.1?Math.floor(r()*90):-20,gone=r()<.05?120+Math.floor(r()*held):1e9,o=new Map(),hide=few&&r()<.8;let p=Math.exp(g()*3+3);data[k]=[];for(let i=0;i<120+held;i++){const d=B.addDays(B.FIRST_HELD_DAY,i-120);p*=Math.exp((i-120>turn?-1:1)*drift+vol*mk[i]);p*=Math.exp(vol*g());if(i<start||i>=gone||hide||r()<miss)continue;o.set(d,p);data[k].push([d,p])}m.set(k,o)}
 let days,res,err=null;try{days=B.buildSeries(m,look);res=B.evaluateLook(days,look)}catch(e){err=e.message}
 out.write(JSON.stringify({look,held,data,days,res,err},(k,v)=>v===Infinity?"inf":v===-Infinity?"-inf":v)+"\n")}out.end();
