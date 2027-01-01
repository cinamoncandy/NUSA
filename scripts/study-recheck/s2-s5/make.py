# invented books only
import sqlite3,random,sys,math,os,datetime
seed=int(sys.argv[1]);out=sys.argv[2];mode=sys.argv[3];R=random.Random(seed*1000+ord(mode[0]))
ms=lambda s:int(datetime.datetime.fromisoformat(s+'+00:00').timestamp()*1000)
M=60000;H=60*M;D=24*H
A,Z=(ms('2026-10-13T00:00:00'),ms('2026-12-05T00:00:00')) if mode=='day' else (ms('2026-11-21T23:00:00'),ms('2026-12-20T00:00:00'))
if os.path.exists(out): os.remove(out)
db=sqlite3.connect(out);db.execute("PRAGMA synchronous=OFF")
for t in ("research_orderbook_samples","research_orderbook_study_rows"):
    db.execute(f"CREATE TABLE {t} (market TEXT,captured_at_ms INTEGER,best_bid REAL,best_ask REAL,bid_size_5 REAL,ask_size_5 REAL,PRIMARY KEY(market,captured_at_ms))")
n=66+seed%6; split=Z-14*D
def tick(p):
    for lo,t in ((2e6,1000),(1e6,1000),(5e5,500),(1e5,100),(5e4,50),(1e4,10),(5e3,5),(1e3,1),(1e2,.1),(10,.01),(1,.001)):
        if p>=lo:return t
    return .0001
plant=[0,.5,0,1.1][seed%4]; rev=[0,0,.35,.6][seed%4]; bad=[0,.0004,.004][seed%3]; holes=[.0005,.002,.0][seed%3]
K=seed//100; v=seed%8
if K: plant,rev,bad,holes=[(0,0,0,.055),(0,0,.02,.0),(0,0,0,.21),(2.5,0,.0003,0),(4,0,0,.0005),(0,2.5,.0002,0),(0,1.5,0,.001),(-3,0,0,0)][v]
ar=.985 if K else .9; noise=.0012; J=0; sw=0
if K>=2: plant,rev,bad,holes=[1.6,0,.0001,.0003]if mode=='day' else [0,0,0,0]; noise=.0012 if mode=='day' else .0012; ar=.985 if mode=='day' else .8; J=[.5,-.5,.12,.4][seed%4]; sw=seed%4==2
up=.0006 if K and v in(3,4,5,6) else 0
# common factor per hour
T=list(range(A,Z+2*H,H)); common=[R.gauss([0,-.0002][seed%2],.0035) for _ in T]
mins_all=[58,59,60]; 
for i in range(n+4):
    m=f"KRW-{chr(65+i%26)}{i:02d}"; 
    if i==n: m="BTC-XX"
    p=10**R.uniform(0.3,6); wide=R.random()<.06; lp=math.log(p); prev=0; im=R.gauss(0,.15); rows=[[],[]]; off=R.randrange(0,55000)
    hist=[]; late=(i==n+1); dead=(i==n+2)
    for h,t in enumerate(T):
        hist.append(lp); day=(lp-hist[-25])if h>=25 else 0
        im=ar*im+R.gauss(0,.05 if K else .12)
        sg=(plant*.004*max(-1,min(1,im)) - rev*.02*max(-.1,min(.1,day)) )
        step=up+common[h]*(.6+.02*i)+R.gauss(0,.005)+sg
        want=[(x,t+x*M) for x in ((43,44,45,58,59,60)if mode!='day' else (58,59,60))]
        hr=(t//H)%24
        if mode=='day' and hr%4==0: want=[(x,t+x*M) for x in range(1,11)]+want
        for x,s in want:
            s=s-off%40000 if R.random()<.97 else s
            if s>=Z+15*M: continue
            if late and s<A+12*D: continue
            if dead and s>Z-9*D: continue
            if R.random()<holes: continue
            q=math.exp(lp+step*x/60+ (sg*6*(x-43)/60 if mode!='day' and x>45 else 0)+R.gauss(0,noise)+(R.choice((-1,0,0,1))*.03 if K>=2 and 0<x<10 else 0)+((J*(abs(im)-.065 if sw else im)) if mode!='day' and x>45 else 0))
            k=tick(q); b=math.floor(q/k)*k; a=b+k*(1+(R.random()<.25)+(4 if wide else 0))
            b,a=round(b,6),round(a,6)
            bs=round(R.lognormvariate(5,1 if not sw else .05)*(1+max(-.95,min(.95,im+R.gauss(0,.1 if not sw else .01)))),3); as_=round(R.lognormvariate(5,1 if not sw else .05)*(1-max(-.95,min(.95,im))),3)
            if R.random()<.01: bs=as_=round(bs,0)
            if R.random()<bad:
                c=R.randrange(4)
                if c==0:b,a=a,b
                elif c==1:b=0
                elif c==2:bs=as_=0
                else:a=b
            r=(m,s,b,a,bs,as_)
            live=s>=split
            rows[0 if live else 1].append(r)
            if live and R.random()<.01: rows[1].append(r)
        lp+=step
    for z,tb in enumerate(("research_orderbook_samples","research_orderbook_study_rows")): db.executemany(f"INSERT OR IGNORE INTO {tb} VALUES(?,?,?,?,?,?)",rows[z])
db.commit();print(m,seed,mode,sum(db.execute(f"select count(*) from {t}").fetchone()[0] for t in("research_orderbook_samples","research_orderbook_study_rows")))
