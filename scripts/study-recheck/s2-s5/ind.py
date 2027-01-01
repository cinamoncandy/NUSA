# independent S2-S5, written from the two design files
import sqlite3,sys,json,math,datetime,bisect,os
sys.path.insert(0,os.path.dirname(os.path.abspath(__file__)))
from fractions import Fraction as F
from st import both,stat,tp
f,js,mode=sys.argv[1:4]
ms=lambda s:int(datetime.datetime.fromisoformat(s+'+00:00').timestamp()*1000)
M=60000;H=60*M;D=24*H
db=sqlite3.connect(f);B={}
for m,t,b,a,x,y in db.execute("select * from research_orderbook_samples union select * from research_orderbook_study_rows order by 1,2"):
    if m.startswith("KRW-"):
        q=B.setdefault(m,([],[]));q[0].append(t);q[1].append((t,b,a,x,y))
def last(m,lo,hi,openlo=True):
    T,V=B[m];i=bisect.bisect_right(T,hi)-1
    return V[i] if i>=0 and (T[i]>lo if openlo else T[i]>=lo) else None
def okp(r):return r is not None and r[1]>0 and r[2]>=r[1]
C={}
def book(m,t):
    k=(m,t)
    if k not in C:
        r=last(m,t-2*M,t);C[k]=r if okp(r) else None
    return C[k]
dq=lambda v:F(repr(v))
mid=lambda r:(r[1]+r[2])/2
xm=lambda r:dq(r[1])+dq(r[2])
spr=lambda r:(dq(r[2])-dq(r[1]))/xm(r)*20000
mean=lambda v:math.fsum(v)/len(v) if v else 0.0
net=lambda ask,bid,ci,co:bid*(1-co/1e4)/(ask*(1+ci/1e4))-1
J=json.load(open(js));out=[];MK=sorted(B)
def cmp(j,e):
    bad=[]
    for k,v in e.items():
        a=j.get(k)
        if isinstance(v,(str,bool,int,dict)):d=a!=v
        else:d=a is None or abs(a-v)>1e-7*max(1,abs(v))
        if d:bad.append((k,a,v))
    out.append((j["study"],e["status"],len(e),bad[:5]))
def elig(ts,hold):
    u=[]
    for m in MK:
        s=sorted(spr(book(m,t)) for t in ts if book(m,t) and book(m,t+hold))
        if 10*len(s)>=9*len(ts) and s[len(s)//2]<=20:u.append(m)
    return u
def exitbid(m,x):
    b=book(m,x)
    if b:return b[1],mid(b),True
    r=last(m,x-H,x,False)
    return (r[1],r[1],False) if okp(r) else None
def sig(u,t):
    k=[]
    for m in u:
        n,p=book(m,t),book(m,t-D)
        if not n or not p:continue
        I=[F(0) if b[3]+b[4]<=0 else (dq(b[3])-dq(b[4]))/(dq(b[3])+dq(b[4])) for b in (book(m,t-h*H) for h in range(5)) if b]
        if len(I)<3:continue
        r=xm(n)/xm(p);i=sum(I)/len(I)
        if r>1 and i>0:k.append((m,r,i))
    rk=lambda v,a:2*sum(x<v for x in a)+sum(x==v for x in a)
    R=[x[1] for x in k];I=[x[2] for x in k]
    return [x[0] for x in sorted(k,key=lambda x:(-(rk(x[1],R)+rk(x[2],I)),x[0]))[:3]]
def rev(u,t):
    k=[(xm(book(m,t))/xm(book(m,t-D)),m) for m in u if book(m,t) and book(m,t-D)]
    return [m for _,m in sorted(k)[:5]]
def taker(m,t,h,c):
    e=exitbid(m,t+h);return None if e is None else net(book(m,t)[2],e[0],c,c)
AL=.05/3;SD=20261021
if mode=="day":
    T0,T1,H0,H1=map(ms,('2026-10-15T00:00:00','2026-11-01T00:00:00','2026-11-05T00:00:00','2026-12-05T00:00:00'))
    cov=sum(sum(1 for m in MK if book(m,t))>=60 for t in range(T0,T1,D))>=12
    def daily(name,pick):
        u=elig(range(T0,T1,D),D);Co=[];st=dict(p=0,mk=0,g=0,bk=0,be=0,bg=0,cv=0)
        for t in range(H0,H1,D):
            W=[m for m in u if book(m,t)];st['cv']+=len(W)>=60;st['be']+=len(W);st['bg']+=sum(taker(m,t,D,10) is None for m in W)
            P=pick(u,t);st['p']+=len(P)
            for m in P:
                e=exitbid(m,t+D)
                if e is None:st['g']+=1
                elif e[2]:st['bk']+=1
                else:st['mk']+=1
            if len(W)<60:continue
            q={}
            for c in(10,20):
                b=mean([v for v in(taker(m,t,D,c) for m in W) if v is not None]);p=[-1. if v is None else v for v in(taker(m,t,D,c) for m in P)]
                q[c]=(p,b,mean(p)-b if P else 0.)
            Co.append((P,q))
        e=dict(eligibleMarkets=len(u),picks=st['p'],cohorts=len(Co),marked=st['mk'],dataGaps=st['g'])
        ins=lambda r:dict(e,status="INSUFFICIENT_DATA",reasonCode=r)
        if 10*st['cv']<270 or 10*st['bk']<9*st['p']:return ins("DATA_HOLDOUT_COVERAGE")
        if 20*st['g']>st['p']:return ins("DATA_GAPS")
        if 20*st['bg']>st['be']:return ins("DATA_BENCHMARK_GAPS")
        if len(Co)<27:return ins("DATA_COHORTS")
        if name=="S2" and sum(bool(c[0]) for c in Co)<20:return ins("DATA_PICK_DAYS")
        dn=[c[1][10][2] for c in Co if c[0] and c[1][10][1]<0]
        if len(dn)<8:return ins("DATA_DOWN_DAYS")
        r=both([c[1][10][2] for c in Co],AL,SD);s=mean([c[1][20][2] for c in Co]);a=mean([x for c in Co for x in c[1][10][0]]);a2=mean([x for c in Co for x in c[1][20][0]])
        dm,ds,dt=stat(dn);dp=tp(dt,len(dn)-1) if ds else 1
        ck=dict(excessBothTests=r['ok'],stressExcessPositive=s>0,absoluteBasePositive=a>0,absoluteStressPositive=a2>0,downDaysPositive=dm>0 and dp<.1)
        return dict(e,status="HOLDOUT_PASS" if all(ck.values()) else "HOLDOUT_FAIL",checks=ck,meanExcessBp=r['mean']*1e4,sdBp=r['sd']*1e4,tP=float(r['tP']),permP=r['pP'],stressExcessBp=s*1e4,absoluteNetPerPickBp=a*1e4,absoluteStressPerPickBp=a2*1e4,downDays=len(dn),downP=float(dp))
    def s3():
        h=4*H;u=elig(range(T0,T1,h),h);days={};st=dict(p=0,g=0,bk=0,be=0,bg=0,cv=0)
        def win(m,x):
            T,V=B[m];return [V[i] for i in range(bisect.bisect_left(T,x+1000),bisect.bisect_left(T,x+10*M)) if okp(V[i])]
        def one(m,t):
            e=exitbid(m,t+h);b=book(m,t);w=win(m,t)
            if len(w)<5 or e is None:return None
            tk=[net(b[2],e[0],c,c) for c in(10,20)]
            if not any(r[2]<b[1] for r in w):return 0,[0.,0.],tk,e[2]
            x=book(m,t+h);sold=False
            if x:
                w=win(m,t+h)
                if len(w)<5:return None
                sold=any(r[1]>x[2] for r in w)
            if sold:return 1,[net(b[1],x[2],c,c) for c in(5,10)],tk,e[2]
            l=book(m,t+h+10*M)
            if not l:return None
            return 1,[net(b[1],l[1],c,d) for c,d in((5,10),(10,20))],tk,e[2]
        def gr(m,t):
            e=exitbid(m,t+h);return None if e is None else e[1]/mid(book(m,t))-1
        for t in range(H0,H1,h):
            dd=days.setdefault(t//D,[]);W=[m for m in u if book(m,t)];st['cv']+=len(W)>=60
            if len(W)<60:continue
            P=sig(u,t);st['p']+=len(P);mk=[[],[]];tk=[[],[]];fl=[];g=[]
            for m in P:
                o=one(m,t);q=gr(m,t);g.append(-1. if q is None else q)
                if o is None:
                    st['g']+=1
                    for z in mk+tk:z.append(-1.)
                else:
                    st['bk']+=o[3];fl.append(o[0])
                    for z in(0,1):mk[z].append(o[1][z] if o[0] else 0.);tk[z].append(o[2][z])
            BW=[m for m in W if exitbid(m,t+h)];st['be']+=len(W);st['bg']+=len(W)-len(BW)
            b=[mean([taker(m,t,h,c) for m in BW]) for c in(10,20)];bg=mean([gr(m,t) for m in BW]);ff=mean(fl)
            dd.append(dict(n=len(P),b=b[0],fl=fl,mk=mk,ex=[mean(mk[z])-ff*b[z] if P else 0. for z in(0,1)],im=mean(mk[0])-mean(tk[0]) if P else 0.,g=mean(g)-bg if P else 0.))
        e=dict(eligibleMarkets=len(u),picks=st['p'],dataGaps=st['g']);ins=lambda r:dict(e,status="INSUFFICIENT_DATA",reasonCode=r)
        if 10*st['cv']<9*180 or 10*st['bk']<9*st['p']:return ins("DATA_HOLDOUT_COVERAGE")
        if 20*st['g']>st['p']:return ins("DATA_GAPS")
        if 20*st['bg']>st['be']:return ins("DATA_BENCHMARK_GAPS")
        Q=[d for d in days.values() if len(d)>=5];e['days']=len(Q)
        if len(Q)<27:return ins("DATA_COHORTS")
        act=lambda d:any(c['n'] for c in d)
        if sum(act(d) for d in Q)<20:return ins("DATA_PICK_DAYS")
        v=lambda k,z=None:[mean([c[k] if z is None else c[k][z] for c in d]) for d in Q]
        ex=v('ex',0);dn=[x for x,d in zip(ex,Q) if act(d) and mean([c['b'] for c in d])<0]
        if len(dn)<8:return ins("DATA_DOWN_DAYS")
        r,i,g=both(ex,AL,SD),both(v('im'),.05,SD),both(v('g'),AL,SD);fl=[x for d in Q for c in d for x in c['fl']];fr=mean(fl)
        a,a2=[mean([x for d in Q for c in d for x in c['mk'][z]]) for z in(0,1)];dm,ds,dt=stat(dn);dp=tp(dt,len(dn)-1) if ds else 1
        ck=dict(signalEdgeGrossBothTests=g['ok'],excessBothTests=r['ok'],executionImprovementBothTests=i['ok'],fillRateAtLeast30=10*sum(fl)>=3*len(fl)>0,stressExcessPositive=mean(v('ex',1))>0,absoluteBasePositive=a>0,absoluteStressPositive=a2>0,downDaysPositive=dm>0 and dp<.1)
        return dict(e,status="HOLDOUT_PASS" if all(ck.values()) else "HOLDOUT_FAIL",checks=ck,fillRate=float(fr),meanExcessBp=r['mean']*1e4,sdBp=r['sd']*1e4,tP=float(r['tP']),permP=r['pP'],grossSignalEdgeBp=g['mean']*1e4,grossSignalEdgePermP=g['pP'],improvementBp=i['mean']*1e4,improvementPermP=i['pP'],improvementTP=float(i['tP']),absoluteNetPerPickBp=a*1e4,absoluteStressPerPickBp=a2*1e4,downDays=len(dn),downP=float(dp))
    if not cov:
        for j in J:cmp(j,dict(status="INSUFFICIENT_DATA",reasonCode="DATA_TRAINING_COVERAGE"))
    else:cmp(J[0],daily("S2",sig));cmp(J[1],s3());cmp(J[2],daily("S4",rev))
else:
    T0,T1,T2=map(ms,('2026-11-22T00:00:00','2026-12-06T00:00:00','2026-12-20T00:00:00'))
    def g5(m,lo,hi):
        r=last(m,lo,hi);return r if okp(r) and r[3]+r[4]>0 else None
    en=lambda m,t:g5(m,t-2*M,t);xt=lambda m,t:g5(m,t+13*M,t+15*M)
    u=[]
    for m in MK:
        s=sorted(spr(en(m,t)) for t in range(T0+45*M,T1,H) if en(m,t) and xt(m,t))
        if len(s)>=303 and s[len(s)//2]<=20:u.append(m)
    Co=[]
    for t in range(T1+45*M,T2,H):
        R=[(m,en(m,t),xt(m,t)) for m in u if en(m,t)]
        if len(R)<60 or not any(r[2] for r in R):Co.append(None);continue
        g=lambda r:mid(r[2])/mid(r[1])-1
        b=mean([g(r) for r in R if r[2]]);k=-(-len(R)//10);c=dict(n=len(R),bg=sum(not r[2] for r in R),b=b)
        im=lambda r:(dq(r[1][3])-dq(r[1][4]))/(dq(r[1][3])+dq(r[1][4]))
        for z,s in(("S5H",-1),("S5L",1)):
            P=sorted(R,key=lambda r:(s*im(r),r[0]))[:k]
            nt=lambda q:mean([net(r[1][2],r[2][1],q,q) if r[2] else -1. for r in P])
            c[z]=(k,sum(not r[2] for r in P),mean([g(r) if r[2] else -1. for r in P])-b,nt(10),nt(20))
        Co.append(c)
    L=[c for c in Co if c];e0=dict(eligibleMarkets=len(u),nonEmptyCohorts=len(L),benchmarkGaps=sum(c['bg'] for c in L),rankedTotal=sum(c['n'] for c in L));E={}
    for z in("S5H","S5L"):
        x=[c[z][2] if c else 0. for c in Co];bl=[mean(x[i:i+4]) for i in range(0,336,4)]
        dn=[bl[i//4] for i in range(0,336,4) if any(Co[i:i+4]) and mean([c['b'] for c in Co[i:i+4] if c])<0]
        r=both(bl,.025,20261022);mm=mean(bl);va=math.fsum((q-mm)**2 for q in bl);r1=math.fsum((bl[i]-mm)*(bl[i-1]-mm) for i in range(1,84))/va if va else 0.
        dm,ds,dt=stat(dn) if dn else(0,0,0);dp=tp(dt,len(dn)-1) if ds else 1
        E[z]=dict(ok=r['ok'],o=dict(grossPass=r['ok'],grossMeanBp=r['mean']*1e4,tP=float(r['tP']),permP=r['pP'],blockSdBp=r['sd']*1e4,r1=r1,picks=sum(c[z][0] for c in L),pickGaps=sum(c[z][1] for c in L),netBaseBp=sum(c[z][3] for c in L)/336*1e4,netStressBp=sum(c[z][4] for c in L)/336*1e4,downBlocks=len(dn),downP=float(dp)),dpass=dm>0 and dp<.1)
    for j in J:
        z=E[j["study"]];o=z['o']
        if len(L)<303:cmp(j,dict(e0,status="INSUFFICIENT_DATA",reasonCode="DATA_COHORTS"));continue
        if E["S5H"]['ok'] and E["S5L"]['ok']:s="BOTH_TAILS_AMBIGUOUS"
        elif o['pickGaps']*100>o['picks'] or e0['benchmarkGaps']*20>e0['rankedTotal']:s="INSUFFICIENT_DATA"
        elif not z['ok']:s="SIGNAL_NOT_FOUND"
        elif o['downBlocks']<8:s="INSUFFICIENT_DATA"
        elif o['r1']>.3:s="INCONCLUSIVE_DEPENDENCE"
        else:s="HOLDOUT_PASS" if o['netBaseBp']>0 and o['netStressBp']>0 and z['dpass'] else "SIGNAL_EXISTS_NOT_TRADABLE"
        cmp(j,dict(e0,**o,status=s))
for s,a,n,b in out:print(f,s,a,"fields",n,"SAME" if not b else "DIFF "+str(b))
