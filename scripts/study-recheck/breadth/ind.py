# Written from the two registration documents, not from the code.
import json,sys,datetime as dt
D=lambda s:dt.date.fromisoformat(s)
one=dt.timedelta(days=1)
def mdd(c):
    worst=0.0
    for j in range(len(c)):
        top=max([1.0]+c[:j+1]); worst=max(worst,1-c[j]/top)
    return worst
def run(case):
    held=case['held']; px={m:{D(a):b for a,b in rows} for m,rows in case['data'].items()}; out=set(); rows=[]
    for i in range(held):
        sig=D('2026-12-05')+i*one; nxt=sig+one; el=[]
        for m,p in px.items():
            if m in out or sig not in p: continue
            if sum(1 for d in p if d<=sig)<90: continue
            last=[p.get(sig-k*one) for k in range(50)]
            if any(v is None for v in last): continue
            el.append((m,p[sig]>sum(reversed(last))/50))
        up=sum(a for _,a in el); ok=len(el)>=10
        ret=sum((px[m][nxt]/px[m][sig]-1) if nxt in px[m] else 0.0 for m,_ in el)/len(el) if ok else 0.0
        rows.append((len(el),ok,ok and 2*up>=len(el),ret)); out|={m for m,_ in el if nxt not in px[m]}
    def curve(cost,bench):
        e,pos,c=1.0,0,[]
        for i,(n,ok,on,ret) in enumerate(rows):
            want=1 if ok and (bench or on) else 0
            if bench: e*=(1-cost) if i==0 else 1
            elif want!=pos: e*=1-cost
            pos=want
            if want: e*=1+ret
            c.append(e)
        return c
    f,b,fs,bs=curve(.0015,0),curve(.0015,1),curve(.003,0),curve(.003,1); F,B=mdd(f),mdd(b); act=sum(on for _,_,on,_ in rows)/held
    res={'rows':rows,'F':F,'B':B,'act':act,'nf':f[-1]-1,'nb':b[-1]-1,'sf':fs[-1]-1,'sb':bs[-1]-1,'n_ok':sum(ok for _,ok,_,_ in rows),'sw':sum(1 for i in range(held) if rows[i][2]!=(rows[i-1][2] if i else False))}
    if case['look'] in('L30','L60'):
        res['out']='NO_INFORMATION_YET' if B<.1 else 'FAIL_EARLY' if F>=B-1e-12 or (case['look']=='L60' and act<.1) else 'CONTINUE'
    else:
        nf,nb=res['nf'],res['nb']; rf=nf/F if F>0 else (float('inf') if nf>0 else None)
        res['cond']=[F<=.7*B, nf>=.5*nb if nb>0 else nf>=nb, (rf is not None and B>0 and rf>nb/B) if nf>0 and nb>0 else nf>=nb, res['sf']>=res['sb'], None, .2<=act<=.9, nb>=0 or nf>-.5*abs(nb)]
        res['ni']=B<.2 or res['n_ok']<(75 if case['look']=='L90' else 150)
    return res
tot={};maxd=0;bad=0;ties=0
for line in open(sys.argv[1]):
    c=json.loads(line); assert c['err'] is None,c['err']; r=run(c); k=c['look']
    for x,y in zip(r['rows'],c['days']):
        if x[0]!=y['eligibleCount'] or x[1]!=y['available'] or x[2]!=y['invested']: bad+=1; print('ROW',k,x,y)
        maxd=max(maxd,abs(x[3]-y['dailyReturn']))
    if 'out' in r:
        tot[k+' '+r['out']]=tot.get(k+' '+r['out'],0)+1
        if r['out']!=c['res']['outcome']: bad+=1; print('OUT',k,r['out'],c['res']['outcome'],r['F'],r['B'])
    else:
        q=c['res']; M=q['metrics']; cd=list(q['conditions'].values()); tot[k+' '+q['outcome']]=tot.get(k+' '+q['outcome'],0)+1
        for a,b in [(r['F'],M['filter']['maxDrawdown']),(r['B'],M['benchmark']['maxDrawdown']),(r['nf'],M['filter']['netReturn']),(r['nb'],M['benchmark']['netReturn']),(r['sf'],M['stress']['filterNetReturn']),(r['sb'],M['stress']['benchmarkNetReturn']),(r['act'],M['activity'])]: maxd=max(maxd,abs(a-b))
        if r['sw']!=M['switches']: bad+=1; print('SW')
        for i in range(7):
            if i!=4 and bool(r['cond'][i])!=cd[i]: bad+=1; print('COND',i+1,r['cond'],cd)
        if r['ni']!=(q['outcome']=='NOT_INFORMATIVE'): bad+=1; print('NI')
print(sys.argv[1].split('/')[-1],'differences',bad,'largest number gap',maxd,tot)
