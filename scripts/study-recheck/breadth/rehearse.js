// node -r ./rehearse.js .../breadth-look.js <command>, with NOW=<ISO time>, GONE=<markets that answer 404>, BLIP=<number of the request that answers 503>.
// Invented prices and a shifted clock; nothing is fetched and nothing is written to GitHub.
const off=Date.parse(process.env.NOW)-Date.now(),RD=Date;globalThis.Date=class extends RD{constructor(...a){a.length?super(...a):super(RD.now()+off)}static now(){return RD.now()+off}};
const st=globalThis.setTimeout;globalThis.setTimeout=(f,ms,...a)=>st(f,ms>10000?ms:0,...a);
const gone=(process.env.GONE||'').split(',');let n=0;
const h=(s)=>{let x=2166136261;for(const c of s)x=Math.imul(x^c.charCodeAt(0),16777619);return((x^(x>>>13))>>>0)/4294967296};
globalThis.fetch=async(u)=>{u=new URL(u);const m=u.searchParams.get('market'),to=Date.parse(u.searchParams.get('to')),c=+u.searchParams.get('count');n++;
 if(process.env.BLIP&&n===+process.env.BLIP)return{ok:false,status:503};
 if(gone.includes(m))return{ok:false,status:404};const out=[];
 for(let d=to-864e5;out.length<c&&d>=RD.UTC(2026,3,1);d-=864e5){const k=(d-RD.UTC(2026,3,1))/864e5;out.push({market:m,candle_date_time_utc:new RD(d).toISOString().slice(0,19),trade_price:+(1000*Math.exp(.25*Math.sin(k/23+h(m)*2)+.05*(h(m+k)-.5)-.001*k)).toFixed(3)})}
 return{ok:true,status:200,json:async()=>out}};
