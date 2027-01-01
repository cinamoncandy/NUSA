# make.py SEED OUT.json : invented closes for 56 invented markets, {market:{dayIndex:close}}, day 0 = first signal day
import sys,json,random,math
seed=int(sys.argv[1]);R=random.Random(seed);N=[40,90,160,390][seed%4];K=seed//4%5
# K: 0 plain, 1 many gaps, 2 markets end, 3 planted reversal, 4 few markets and crashes
n=56 if K!=4 else R.choice([19,22,30]);out={}
com=[R.gauss(0,.02) for _ in range(N+31)];prev={}
for i in range(n):
    vol=R.uniform(.01,.06);p=R.uniform(1,5000);r=0;c={};end=N+1
    if K==2 and i<12: end=R.randint(0,N)
    start=-30 if not(K in(1,4) and R.random()<.15) else R.randint(-30,N)
    for t in range(-30,N+1):
        r=com[t+30]+R.gauss(0,vol)+(-.45*r if K==3 else 0)
        if K==4 and R.random()<.004: r=-.7
        p*=math.exp(r)
        if t<start or t>end: continue
        c[t]=round(p,4) if p>1 else p
    if K in(1,4):
        for _ in range(R.randint(0,5)):
            a=R.randint(-30,N)
            for t in range(a,a+R.randint(1,6)): c.pop(t,None)
    out['KRW-X%02d'%R.randint(0,99)+chr(65+i%26)+str(i)]=c
if K==1:  # ties
    a=sorted(out)[:3]; out[a[1]]=dict(out[a[0]])
json.dump({'last':N,'closes':out},open(sys.argv[2],'w'))
