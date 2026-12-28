"""Independent check of killer.json. Shares no code with killer_gen.cpp and uses only the rules of Killer Sudoku
(rows, columns, boxes, cage sums, no repeated digit in a cage) - no Rule of 45, no grading.
Usage: python verify_killer.py [killer.json] [old_pack.json]     exit code 0 = everything passed"""
import json,os,sys,time
from functools import lru_cache
from multiprocessing import Pool
HERE=os.path.dirname(os.path.abspath(__file__))
LEVELS=('easy','medium','hard','expert')
HOUSES=[[9*r+c for c in range(9)] for r in range(9)]+[[9*r+c for r in range(9)] for c in range(9)]+[[9*r+c for r in range(a,a+3) for c in range(b,b+3)] for a in (0,3,6) for b in (0,3,6)]
PEERS=[{y for h in HOUSES if x in h for y in h}-{x} for x in range(81)]
LIMIT=300

@lru_cache(maxsize=400000)
def supports(masks,total):
    """Per cell the digits that occur in some arrangement of different digits with this total."""
    if len(masks)==1:return ((1<<total) & masks[0],) if 0<total<10 else (0,)
    first,rest=masks[0],masks[1:];a=0;b=[0]*len(rest)
    for d in range(1,10):
        if first>>d&1 and d<total:
            s=supports(tuple(m&~(1<<d) for m in rest),total-d)
            if all(s):
                a|=1<<d
                for i,m in enumerate(s):b[i]|=m
    return (a,*b)

def propagate(m,cages):
    again=True
    while again:
        again=False
        for x in range(81):
            v=m[x]
            if not v:return False
            if v&(v-1)==0:
                for y in PEERS[x]:
                    if m[y]&v:
                        m[y]&=~v;again=True
                        if not m[y]:return False
        for h in HOUSES:
            for d in range(1,10):
                spots=[x for x in h if m[x]>>d&1]
                if not spots:return False
                if len(spots)==1:
                    if m[spots[0]]!=1<<d:m[spots[0]]=1<<d;again=True
                elif len(spots)<4:                      # all spots share a second house: clear the rest of it
                    for y in set.intersection(*(PEERS[x] for x in spots)):
                        if m[y]>>d&1:
                            m[y]&=~(1<<d);again=True
                            if not m[y]:return False
        if again:continue
        for t,k in cages:
            s=supports(tuple(m[x] for x in k),t)
            for x,v in zip(k,s):
                if not v:return False
                if v!=m[x]:m[x]=v;again=True
    return True

def solutions(p,limit=2):
    end=time.time()+LIMIT;cages=[(c[0],c[1:]) for c in p['c']];found=[]
    m=[1022]*81
    for x,ch in enumerate(p['g']):
        if ch!='0':m[x]=1<<int(ch)
    def go(m):
        if time.time()>end:raise TimeoutError
        if not propagate(m,cages):return
        x=min((x for x in range(81) if m[x]&(m[x]-1)),key=lambda x:bin(m[x]).count('1'),default=None)
        if x is None:found.append(''.join(str(v.bit_length()-1) for v in m));return
        for d in range(1,10):
            if m[x]>>d&1 and len(found)<limit:
                n=m[:];n[x]=1<<d;go(n)
    go(m);return found

def check(job):
    name,p=job;e=[];s=p['s'];t0=time.time()
    try:
        if set(p)!={'g','c','s','k','d'}:e.append('fields '+str(sorted(p)))
        if len(s)!=81 or set(s)!=set('123456789'):e.append('solution text')
        if any(len({s[x] for x in h})!=9 for h in HOUSES):e.append('solution breaks a row, column or box')
        if p['g'] and (len(p['g'])!=81 or any(a not in('0',b) for a,b in zip(p['g'],s))):e.append('givens do not match')
        if not p['g'].strip('0') and p['g']:e.append('empty givens must be ""')
        if (name.split()[0]=='easy')!=bool(p['g']):e.append('givens only belong to easy')
        cells=[x for c in p['c'] for x in c[1:]]
        if sorted(cells)!=list(range(81)):e.append('cages do not cover each cell once')
        if sum(c[0] for c in p['c'])!=405:e.append('sum is not 405')
        for c in p['c']:
            k=c[1:]
            if sum(int(s[x]) for x in k)!=c[0]:e.append(f'cage {c} sum')
            if len({s[x] for x in k})!=len(k):e.append(f'cage {c} repeats a digit')
            if not 1<=len(k)<=5:e.append(f'cage {c} size')
            seen={k[0]};todo=[k[0]]
            while todo:
                x=todo.pop()
                for y in k:
                    if y not in seen and abs(x//9-y//9)+abs(x%9-y%9)==1:seen.add(y);todo.append(y)
            if len(seen)!=len(k):e.append(f'cage {c} not connected')
        ones=sum(len(c)==2 for c in p['c'])
        if name.startswith('expert') and ones>1:e.append('more than one single-cell cage')
        if not(isinstance(p['k'],str) and p['k'] and type(p['d']) is int and p['d']>0):e.append('k/d')
        f=solutions(p)
        if f!=[s]:e.append(f'{len(f)} solutions found, stored one {"among them" if s in f else "missing"}')
    except TimeoutError:e.append('uniqueness check timed out')
    return name,e,time.time()-t0

def shapes(p):
    """The puzzle in all 8 rotations/reflections; the smallest text identifies it."""
    out=[]
    for f in (lambda r,c:(r,c),lambda r,c:(c,8-r),lambda r,c:(8-r,8-c),lambda r,c:(8-c,r),lambda r,c:(r,8-c),lambda r,c:(8-r,c),lambda r,c:(c,r),lambda r,c:(8-c,8-r)):
        g=lambda x:(lambda q:q[0]*9+q[1])(f(x//9,x%9));t=['']*81
        for x in range(81):t[g(x)]=p['s'][x]
        out.append(''.join(t))
    return min(out)

if __name__=='__main__':
    path=sys.argv[1] if len(sys.argv)>1 else next(f for f in (os.path.join(HERE,'killer.json'),os.path.join(HERE,'..','..','web','play-packs','killer.json')) if os.path.exists(f));raw=open(path,encoding='utf8').read();d=json.loads(raw);bad=0
    def say(ok,t):
        global bad;bad+=not ok;print('ok  ' if ok else 'FAIL',t)
    say(d.get('v')==2 and tuple(d['levels'])==LEVELS,'version 2, levels '+', '.join(d['levels']))
    say(raw==json.dumps(d,separators=(',',':'),ensure_ascii=False),'compact separators')
    say(all(len(d['levels'][l])==40 for l in LEVELS),'40 puzzles per level: '+str({l:len(d['levels'][l]) for l in LEVELS}))
    ps=[p for l in LEVELS for p in d['levels'][l]]
    say(len({p['s'] for p in ps})==len(ps) and len({shapes(p) for p in ps})==len(ps),'no board repeated, also not rotated or mirrored')
    if len(sys.argv)>2:
        o=json.load(open(sys.argv[2]))['levels'];ch=[f'{l}-{i+1}' for l in o for i,p in enumerate(o[l][:30]) if any(p[f]!=d['levels'][l][i][f] for f in 'gcs')]
        print('note puzzles 1-30 that differ from the old pack:',', '.join(ch) or 'none')
    t=time.time()
    with Pool(5) as pool:
        jobs=[(f'{l} {i+1}',p) for l in LEVELS for i,p in enumerate(d['levels'][l])]
        jobs.sort(key=lambda j:(len(j[1]['g']),len(j[1]['c'])))      # few cages = slow, so start with those
        res=pool.map(check,jobs,chunksize=1)
    for n,e,_ in res:
        if e:say(False,n+': '+'; '.join(e))
    say(not any(e for _,e,_ in res),f'{len(res)} puzzles: rules, 405, connected cages, exactly one solution ({time.time()-t:.0f} s, slowest {max(r[2] for r in res):.1f} s)')
    print('PASSED' if not bad else f'{bad} FAILED');sys.exit(bool(bad))
