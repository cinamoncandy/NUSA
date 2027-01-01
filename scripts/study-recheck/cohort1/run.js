// run.js CHECKOUT IN.json OUT.json
const fs=require('fs');const c=require(process.argv[2]+'/scripts/alpha-lab/cohort1.js');const j=JSON.parse(fs.readFileSync(process.argv[3]));
const D=864e5,F=c.FIRST_SIGNAL_DAY;const M=new Map(Object.entries(j.closes).map(([m,x])=>[m,new Map(Object.entries(x).map(([d,p])=>[F+d*D,p]))]));
const rows=c.buildRows([...M.keys()].sort(),M,F+j.last*D);fs.writeFileSync(process.argv[4],JSON.stringify(Object.fromEntries(Object.entries(rows).map(([k,r])=>[k,{rows:r,sum:c.summarizeRows(r,'x')}]))));
