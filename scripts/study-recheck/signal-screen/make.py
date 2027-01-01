# invented candles only
import sqlite3,random,sys,math,os
seed=int(sys.argv[1]); out=sys.argv[2]; R=random.Random(seed)
M=60000;H=60*M;D=24*H
import datetime
ms=lambda s:int(datetime.datetime.fromisoformat(s+'+00:00').timestamp()*1000)
E0=ms('2026-12-11T00:00:00');S0=ms('2026-12-18T00:00:00');S1=ms('2027-01-17T00:00:00')
if os.path.exists(out): os.remove(out)
db=sqlite3.connect(out); db.execute("PRAGMA synchronous=OFF")
db.execute("CREATE TABLE research_closed_candles (market TEXT NOT NULL, interval_ms INTEGER NOT NULL, close_time_ms INTEGER NOT NULL, open REAL, high REAL, low REAL, close REAL NOT NULL, checksum TEXT, volume REAL, PRIMARY KEY (market, interval_ms, close_time_ms))")
db.execute("CREATE TABLE research_candle_absence (market TEXT, interval_ms INTEGER, first_absent_close_ms INTEGER, last_absent_close_ms INTEGER)")
mk=["KRW-BTC","KRW-ETH","KRW-NEAR","KRW-SOL","KRW-XRP","KRW-DOGE"]
px={"KRW-BTC":(140000000,1000),"KRW-ETH":(4200000,1000),"KRW-NEAR":(2400,1),"KRW-SOL":(210000,100),"KRW-XRP":(3100,1),"KRW-DOGE":(200,.1)}
coarse=seed%3==0    # many ties
plant=[0,0,.25,-.2,.12][seed%5]
gapm=R.choice(mk[:5]) if seed%4==1 else None
t0=E0-3*H; n=(S1-t0)//M+3*60
N=int(n)
for m in mk:
    p,tick=px[m]
    if coarse: tick*=R.choice([5,20,50])
    lp=math.log(p); hist=[]; drift=0; rows=[]; ab=[]; skip=set()
    k=0
    while k<N:
        if k%60==0:
            hist.append(lp); d=(hist[-1]-hist[-25]) if len(hist)>25 else 0
            drift=plant*d/24/60*3
        lp+=drift+R.gauss(0,.0006)
        k+=1
        c=round(math.exp(lp)/tick)*tick
        if tick<1: c=round(c,1)
        t=t0+k*M
        u=R.random()
        if u<.0006:  # a hole of 1..90 minutes, proven or not
            L=R.choice([1,2,5,30,90]); proven=R.random()<.6
            if m==gapm: L*=6
            if proven: ab.append((t,t+(L-1)*M))
            skip.update(range(t,t+L*M,M))
        if t in skip: continue
        v=None if R.random()<.00001 else (0.0 if R.random()<.05 else round(R.lognormvariate(0,1.2),4))
        rows.append((m,M,t,c,c,c,c,'x',v))
        if k%97==0: rows.append((m,5*M,t,1,1,1,1,'x',1))
    db.executemany("INSERT INTO research_closed_candles VALUES (?,?,?,?,?,?,?,?,?)",rows)
    db.executemany("INSERT INTO research_candle_absence VALUES (?,?,?,?)",[(m,M,a,b) for a,b in ab])
db.commit()
