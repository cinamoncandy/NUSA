# ind.py IN.json OUT.json : second calculation from the registration text, compared with the recorder's own rows
import sys,json,math,statistics as st,datetime as dt
j=json.load(open(sys.argv[1]));o=json.load(open(sys.argv[2]));C={m:{int(d):p for d,p in x.items()} for m,x in j['closes'].items()};N=j['last'];bad=[]
def sig(k,c,t):
    if t not in c:return None
    if k=='V':
        if any(t-i not in c for i in range(21)):return None
        return -st.stdev([math.log(c[t-i]/c[t-i-1]) for i in range(20)])
    b=28 if k=='L' else 1
    return None if t-b not in c else 1-c[t]/c[t-b]
class Leg:
    # fixed quantities bought at one close; every value is price times quantity
    def __init__(s,ms,t): s.q={m:1/len(ms)/C[m][t] for m in ms};s.t0=t
    def px(s,m,t):
        u=t
        while u not in C[m]:u-=1          # last close at or before t
        return C[m][u],t-u
    def val(s,t): return {m:s.q[m]*s.px(m,t)[0] for m in s.q}
def near(a,b,e=2e-8):return abs(a-b)<=e*max(1,abs(a),abs(b))
for hid,k,H in(('C1_LOWVOL20_H20','V',20),('C1_REV28_H20','L',20),('C1_STR1_H5','S',5)):
    R=o[hid]['rows'];T=B=None;age=0;xs=[];miss=0;G=Dn=0;ws=wb=1
    if len(R)!=N:bad.append((hid,'rows',len(R),N))
    for t in range(N):
        r=R[t];to=0;reb=False
        if r['day']!=str(dt.date(2026,12,6)+dt.timedelta(t)):bad.append((hid,t,'day'))
        if T is None or age>=H:
            sc=sorted(((-v,m) for m,v in((m,sig(k,c,t)) for m,c in C.items()) if v is not None))
            if len(sc)>=20:
                top=[m for _,m in sc[:math.floor(len(sc)/3+.5)]];old={}
                if T:
                    v=T.val(t);s=sum(v.values());old={m:x/s for m,x in v.items()} if s else {}
                new={m:1/len(top) for m in top};to=sum(abs(new.get(m,0)-old.get(m,0)) for m in {*old,*new})
                T=Leg(top,t);B=Leg([m for _,m in sc],t);age=0;reb=True
        age+=1
        if T is None:
            miss+=1
            if r['status']!='NO_DATA':bad.append((hid,t,'nodata'))
            continue
        ret=[];g=d=0
        for L in(T,B):
            a=sum(L.val(t).values());dead=[m for m in L.q if L.px(m,t+1)[1]>3];g+=sum(t+1 not in C[m] for m in L.q);d+=len(dead)
            for m in dead:del L.q[m]
            ret.append(sum(L.val(t+1).values())/a-1 if a else 0)
        x=ret[0]-ret[1]-.0015*to;xs.append(x);G+=g;Dn+=d;ws*=1+ret[0]-.0015*to;wb*=1+ret[1]
        for f,v in(('net',x),('gross',ret[0]-ret[1]),('turnover',to),('strategyNet',ret[0]-.0015*to),('benchmarkReturn',ret[1]),('gapMarkets',g),('droppedMarkets',d)):
            if not near(r[f],v,2e-6 if f=='turnover' else 2e-8):bad.append((hid,t,f,r[f],v))
        if r['rebalance']!=reb or r['holdings']!=sorted(T.q) or r['basketSize']!=len(B.q):bad.append((hid,t,'book'))
    ys=[max(-1,x/.1) for x in xs];best=None;E=1
    for i in range(20,len(ys)):
        if i==20:g5=[1]*5;ad=1
        p=ys[:i];m=sum(p)/i;q=sum(y*y for y in p)/i;lam=min(1,max(0,m/q)) if q>0 else 0
        ad*=1+lam*ys[i];g5=[w*(1+l*ys[i]) for w,l in zip(g5,(.1,.25,.5,.75,1))];E=.5*ad+.1*sum(g5)
        if best is None and E>=80:best=i
    s=o[hid]['sum'];V='OPEN' if best is None else 'PASS_PENDING_REVIEW'
    exp=dict(okDays=len(xs),noDataDays=miss,evaluatedDays=max(0,len(xs)-20),verdict=V,threshold=80,flooredDays=sum(x/.1<-1 for x in xs),gapMarketDays=G,droppedMarkets=Dn,
      strategyNetReturn=ws-1 if xs and not miss else None,benchmarkReturn=wb-1 if xs and not miss else None,excessReturn=ws-wb if xs and not miss else None)
    for f,v in exp.items():
        ok=s[f]==v if v is None or isinstance(v,str) else s[f] is not None and near(s[f],v,1e-7)
        if not ok:bad.append((hid,f,s[f],v))
    if abs(s['eValue']-E)>1e-5*max(1,E):bad.append((hid,'e',s['eValue'],E))
    print(hid,V,'floored' if exp['flooredDays'] else '','drops' if Dn else '','nodata' if miss else '','DIFF '+str(bad[:3]) if bad else 'SAME',sys.argv[1]);bad=[]
