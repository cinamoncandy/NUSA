# independent implementation written from RESEARCH_PREREG_2026-11-20_SIGNAL_SCREEN_60M_V2.md (exact ranks by Fraction)
import sqlite3,sys,json,math,datetime
from fractions import Fraction as F
from statistics import stdev
M=60000;H=60*M
ms=lambda s:int(datetime.datetime.fromisoformat(s+'+00:00').timestamp()*1000)
E0=ms('2026-12-11T00:00:00');S0=ms('2026-12-18T00:00:00');S1=ms('2027-01-17T00:00:00')
db=sqlite3.connect(sys.argv[1]); MK=["KRW-BTC","KRW-ETH","KRW-NEAR","KRW-SOL","KRW-XRP"]
C={};V={};A={}
for m in MK:
    C[m]={};V[m]={}
    for t,c,v in db.execute("select close_time_ms,close,volume from research_closed_candles where market=? and interval_ms=60000 and close_time_ms<=?",(m,S1)): C[m][t]=c;V[m][t]=v
    A[m]=set()
    for a,b in db.execute("select first_absent_close_ms,last_absent_close_ms from research_candle_absence where market=? and interval_ms=60000",(m,)): A[m].update(range(a,min(b,S1)+M,M))
dec=lambda c:F(str(c))
comp=lambda m,t:all((t-i*M in C[m]) or (t-i*M in A[m]) for i in range(60))
el=[m for m in MK if sum(comp(m,E0+i*H) for i in range(168))>=152]
assert len(el)>=3
ok={(m,t):comp(m,t) and t in C[m] for m in el for t in range(S0,S1,H)}
def ret(h):
    return lambda m,t: dec(C[m][t])/dec(C[m][t-h*H]) if t-h*H in C[m] else None
def cl(m,t):
    r=[C[m].get(t-i*H) for i in range(24,-1,-1)]; return None if None in r else r
def vol(m,t):
    r=cl(m,t)
    return None if r is None else stdev([math.log(r[i+1]/r[i]) for i in range(24)])
def rng(m,t):
    r=cl(m,t)
    if r is None: return None
    r=[dec(x) for x in r]; lo,hi=min(r),max(r)
    return None if lo==hi else (r[-1]-lo)/(hi-lo)
# volume prefix in 1e-4 units; holes counted
pre={}
for m in el:
    s=0;bad=0;p={};t=S0-25*H
    p[t]=(0,0)
    while t<S1:
        t+=M
        if t in V[m]:
            v=V[m][t]
            if v is None: bad+=1
            else: s+=round(v*10000)
        elif t not in A[m]: bad+=1
        p[t]=(s,bad)
    pre[m]=p
def surge(m,t):
    p=pre[m];a=p[t];b=p[t-24*H];c=p[t-H]
    if a[1]!=b[1] or a[0]==b[0]: return None
    return F(a[0]-c[0],1)/F(a[0]-b[0],24)
def ranks(x): return [F(sum(y<a for y in x)*2+sum(y==a for y in x)+1,2) for a in x]
def spear(x,y):
    a,b=ranks(x),ranks(y);n=len(a);mu=F(n+1,2)
    xx=sum((i-mu)**2 for i in a);yy=sum((i-mu)**2 for i in b)
    return None if xx==0 or yy==0 else float(sum((i-mu)*(j-mu) for i,j in zip(a,b)))/math.sqrt(float(xx*yy))
def series(fn,h):
    o=[];sk=co=ex=0
    for t in range(S0,S1,H):
        if t+h*H>S1: ex+=1;continue
        X=[];Y=[]
        for m in el:
            if not ok[m,t] or t+h*H not in C[m]: continue
            v=fn(m,t)
            if v is None: continue
            X.append(v);Y.append(dec(C[m][t+h*H])/dec(C[m][t]))
        if len(X)<3: sk+=1;continue
        r=spear(X,Y)
        if r is None: co+=1
        else:o.append((t,r,len(X)))
    return o,sk,co,ex
K64=(1<<64)-1
def gen(seed):
    st=seed;s=[]
    for _ in range(4):
        st=(st+0x9e3779b97f4a7c15)&K64;z=st
        z=((z^(z>>30))*0xbf58476d1ce4e5b9)&K64;z=((z^(z>>27))*0x94d049bb133111eb)&K64;s.append(z^(z>>31))
    a,b,c,d=s;rot=lambda x,k:((x<<k)|(x>>(64-k)))&K64
    while 1:
        r=(rot((b*5)&K64,7)*9)&K64;t=(b<<17)&K64
        c^=a;d^=b;b^=c;a^=d;c^=t;d=rot(d,45)
        yield (r>>11)/9007199254740992.0
g=gen(20261120);assert [next(g) for _ in range(3)]==[0.33736467085460264,0.38063347140274995,0.34159181396718497]
g=gen(20261120);NB=30;SG=[next(g)<.5 for _ in range(300000)]
def pval(x,w):
    nb=math.ceil(len(x)/24);S=[math.fsum(x[j]*w[j] for j in range(24*k,min(len(x),24*k+24))) for k in range(nb)];W=sum(w);Mn=math.fsum(S)/W;ge=0;q=0
    for b in range(10000):
        v=0.0
        for k in range(nb): v+=-S[k] if SG[q+k] else S[k]
        q+=nb;ge+=v/W>=Mn-1e-12
    return (1+ge)/10001,Mn
T=[("retSix",ret(6),-1),("retDay",ret(24),1),("retThreeDays",ret(72),1),("volDay",vol,-1),("surge",surge,1),("rangeDay",rng,1)]
R=[];o={"eligible":len(el)}
for k,fn,s in T:
    h,sk,co,_=series(fn,1);x=[s*i[1] for i in h];w=[i[2]-1 for i in h]
    p,mn=pval(x,w) if h else (1,0)
    if len(h)<600:p=1
    f,fs,fc,fe=series(fn,4);fm=math.fsum(s*i[1]*(i[2]-1) for i in f)/sum(i[2]-1 for i in f)
    wk=[[(a,b) for (t,_,_),a,b in zip(h,x,w) if (t-S0)//(7*24*H)==z] for z in range(5)]
    R.append([k,p,mn,len(h)]);o.update({k+"Hours":len(h),k+"SkippedHours":sk,k+"ConstantHours":co,k+"MeanIc":mn,k+"P":p,k+"FourHourMeanIc":fm,k+"FourHourHours":len(f),k+"FourHourSkippedHours":fs,k+"FourHourConstantHours":fc,k+"FourHourExcluded":fe,k+"Insufficient":len(h)<600})
    for z,nm in enumerate(["Zero","One","Two","Three","Four"]):
        q=wk[z];o[k+"WeekHours"+nm]=len(q);o[k+"WeekIc"+nm]=math.fsum(a*b for a,b in q)/sum(b for _,b in q) if q else 0
run=0
for i,r in enumerate(sorted(R,key=lambda r:r[1])):
    run=max(run,(6-i)*r[1]);o[r[0]+"AdjP"]=min(1,run);o[r[0]+"Pass"]=r[3]>=600 and r[2]>0 and min(1,run)<.02
o["status"]="SCREEN_PASS" if any(o[k+"Pass"] for k,_,_ in T) else "SCREEN_FAIL"
js=json.load(open(sys.argv[2]));bad=[]
for k,v in o.items():
    a=js[k]
    if isinstance(v,(bool,str)) or isinstance(v,int): d=a!=v
    elif k.endswith("P"): d=abs(a-v)>.006*max(v,1e-9)
    else: d=abs(a-v)>6e-6
    if d: bad.append((k,a,v))
print(sys.argv[1],"eligible",len(el),o["status"],"fields",len(o),"differences",bad[:6],{k:(o[k+"Hours"],o[k+"ConstantHours"],round(o[k+"P"],4)) for k,_,_ in T})
