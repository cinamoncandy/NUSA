const {DatabaseSync}=require("node:sqlite");const [,,co,f,out,mode]=process.argv;const db=new DatabaseSync(f,{readOnly:true});
const now=Date.parse("2027-01-01T12:30:00Z");const r=mode==="day"?require(co+"/scripts/run-preregistered-studies.js").runAll({db,now}):require(co+"/scripts/run-s5-study.js").runS5({db,now});
require("fs").writeFileSync(out,JSON.stringify(r));
