import math
def flip(vals,seed,n=100000):
    import array
    a=seed;c=0;ob=0.0
    for v in vals: ob+=v
    M=0xffffffff;L=len(vals)
    for _ in range(n):
        s=0.0
        for v in vals:
            a=(a+0x6D2B79F5)&M;t=a
            t=((t^(t>>15))*(t|1))&M
            t^=(t+(((t^(t>>7))*(t|61))&M))&M
            s+=-v if (t^(t>>14))&0x80000000==0 else v
        c+=s>=ob
    return (1+c)/(n+1)
def tp(t,df):  # Simpson on the density
    f=lambda x:(1+x*x/df)**(-(df+1)/2)
    c=math.exp(math.lgamma((df+1)/2)-math.lgamma(df/2))/math.sqrt(df*math.pi)
    a=abs(t);n=4000;h=a/n
    s=f(0)+f(a)+sum((4 if i%2 else 2)*f(i*h) for i in range(1,n))
    up=.5-c*s*h/3
    return up if t>=0 else 1-up
def stat(v):
    n=len(v);m=math.fsum(v)/n;sd=math.sqrt(math.fsum((x-m)**2 for x in v)/(n-1)) if n>1 else 0
    if sd<=1e-12*max(1,abs(m)):sd=0
    return m,sd,(m/(sd/math.sqrt(n)) if sd else 0)
def both(v,al,seed):
    m,sd,t=stat(v)
    if sd==0:return dict(mean=m,sd=0,tP=1,pP=1,ok=False)
    a,b=tp(t,len(v)-1),flip(v,seed)
    return dict(mean=m,sd=sd,tP=a,pP=b,ok=m>0 and a<al and b<al)
