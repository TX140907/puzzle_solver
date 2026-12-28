"""Independent check of nonogram.json. Shares no code with nono_grade: its own line solver (arrangement by arrangement
recursion on tuples with memo) and its own search for a second solution.   python verify_nono.py [pack.json]"""
import sys,json,os
from functools import lru_cache
from itertools import groupby
from collections import deque
from concurrent.futures import ProcessPoolExecutor
H=os.path.dirname(os.path.abspath(__file__));REPO=os.path.dirname(os.path.dirname(H))
LV=['easy','medium','hard','expert','insane'];MAXSTEP=14
def clue(s):return tuple(len(list(g)) for k,g in groupby(s) if k=='1')
@lru_cache(maxsize=400000)
def line(known,cl):
    """known: string of 0 1 ?  -> merged string, or None if nothing fits. Counts nothing, merges all arrangements by position."""
    n=len(known)
    @lru_cache(None)
    def fit(i,j):                       # can cells i.. hold blocks j.. ?
        if i>=n:return j==len(cl)
        return (known[i]!='1' and fit(i+1,j)) or (j<len(cl) and place(i,j) and fit(min(n,i+cl[j]+1),j+1))
    def place(i,j):
        e=i+cl[j];return e<=n and '0' not in known[i:e] and (e==n or known[e]!='1')
    if not fit(0,0):return None
    one=[False]*n;zero=[False]*n;seen={(0,0)};q=[(0,0)]
    while q:
        i,j=q.pop()
        if i>=n:continue
        nx=[]
        if known[i]!='1' and fit(i+1,j):zero[i]=True;nx.append((i+1,j))
        if j<len(cl) and place(i,j) and fit(min(n,i+cl[j]+1),j+1):
            e=i+cl[j]
            for x in range(i,e):one[x]=True
            if e<n:zero[e]=True
            nx.append((min(n,e+1),j+1))
        for s in nx:
            if s not in seen:seen.add(s);q.append(s)
    return ''.join('?' if a and b else '1' if a else '0' for a,b in zip(one,zero))
class Board:
    def __init__(s,R,C):s.R,s.C=R,C;s.g=[['?']*len(C) for _ in R]
    def copy(s):
        b=Board.__new__(Board);b.R,b.C=s.R,s.C;b.g=[r[:] for r in s.g];return b
    def unknown(s):return [(r,c) for r in range(len(s.R)) for c in range(len(s.C)) if s.g[r][c]=='?']
    def run(s,start,limit=10**9):
        """line logic, first in first out; returns (contradiction, lines read)"""
        q=deque(start);inq=set(start);st=0
        while q and st<limit:
            l=q.popleft();inq.discard(l);st+=1;ax,i=l
            cur=''.join(s.g[i]) if ax=='r' else ''.join(r[i] for r in s.g)
            new=line(cur,s.R[i] if ax=='r' else s.C[i])
            if new is None:return True,st
            for k,(a,b) in enumerate(zip(cur,new)):
                if a!=b:
                    if ax=='r':s.g[i][k]=b;o=('c',k)
                    else:s.g[k][i]=b;o=('r',k)
                    if o not in inq:inq.add(o);q.append(o)
        return False,st
class Budget(Exception):pass
def exists(b,start,bud):
    """is there any solution of this partly filled board? plain depth first search, line logic only as pruning"""
    bud[0]-=1
    if bud[0]<0:raise Budget
    if b.run(start)[0]:return False
    u=b.unknown()
    if not u:return True
    rc=[x.count('?') for x in b.g];cc=[sum(x[c]=='?' for x in b.g) for c in range(len(b.C))]
    r,c=min(u,key=lambda x:rc[x[0]]+cc[x[1]])
    for v in '10':
        d=b.copy();d.g[r][c]=v
        if exists(d,[('r',r),('c',c)],bud):return True
    return False
def second(R,C,p,al):
    """A second solution must differ from the picture somewhere. For every cell: put the OTHER value and search for any
    solution; none -> the cell is proved. Returns True if a second solution exists. Complete: cells are only skipped while
    the node budget is small, and the budget grows until every cell is settled."""
    b=Board(R,C);assert not b.run(al)[0];bud=4
    while b.unknown():
        prog=False
        for r,c in b.unknown():
            if b.g[r][c]!='?':continue
            d=b.copy();d.g[r][c]='0' if p[r][c]=='1' else '1'
            try:
                if exists(d,[('r',r),('c',c)],[bud]):return True
            except Budget:continue
            prog=True;b.g[r][c]=p[r][c];b.run([('r',r),('c',c)])
        if not prog:bud*=4
    return [''.join(r) for r in b.g]!=p
def check(a):
    lv,i,x=a;p=x['p'];h,w=len(p),len(p[0]);e=[]
    if any(len(r)!=w or set(r)-set('01') for r in p):e.append('bad rows')
    R=tuple(map(clue,p));C=tuple(clue(''.join(r[c] for r in p)) for c in range(w))
    al=[('r',r) for r in range(h)]+[('c',c) for c in range(w)]
    b=Board(R,C);b.run(al);line_only=not b.unknown();look=0;longest=0
    while b.unknown():
        best=None
        for r,c in b.unknown():
            for v in '01':
                t=b.copy();t.g[r][c]=v;bad,st=t.run([('r',r),('c',c)],(best[0]-1) if best else 60)
                if bad and (best is None or st<best[0]):best=(st,r,c,v)
        if not best:e.append('one-cell lookahead gets stuck');break
        look+=1;longest=max(longest,best[0]);_,r,c,v=best;b.g[r][c]='0' if v=='1' else '1';b.run([('r',r),('c',c)])
    if not e and [''.join(r) for r in b.g]!=p:e.append('logic result differs from the picture')
    if second(R,C,p,al):e.append('more than one solution')
    if (lv in('easy','medium','hard'))!=line_only:e.append('tier claim wrong')
    if (x['k']=='Lookahead')==line_only:e.append('k wrong')
    if lv=='expert' and not 1<=look<=6:e.append('expert lookaheads %d'%look)
    if lv=='insane' and look<12:e.append('insane lookaheads %d'%look)
    if longest>MAXSTEP:e.append('contradiction of %d lines'%longest)
    return lv,i,x['t'],'%dx%d'%(w,h),x['d'],look,longest,e
if __name__=='__main__':
    P=json.load(open(sys.argv[1] if len(sys.argv)>1 else REPO+'/web/play-packs/nonogram.json'));L=P['levels'];err=[]
    if P['v']!=2 or list(L)!=LV:err.append('format')
    for l in LV:
        if len(L[l])!=24:err.append('%s has %d'%(l,len(L[l])))
        for x in L[l]:
            if set(x)!=set('tpkd') or type(x['d'])!=int:err.append('keys %s'%x['t'])
        if [x['d'] for x in L[l]]!=sorted(x['d'] for x in L[l]):err.append(l+' not sorted by d')
    al=[x for l in LV for x in L[l]];nm=[x['t'].lower() for x in al]
    if len(set(nm))!=len(nm):err.append('duplicate names %s'%sorted({n for n in nm if nm.count(n)>1}))
    key=lambda p:tuple(p)
    if len({key(x['p']) for x in al})!=len(al):err.append('duplicate picture')
    def norm(p):                                       # trimmed picture and its mirror image
        p=[r for r in p];
        while '1' not in p[0]:p=p[1:]
        while '1' not in p[-1]:p=p[:-1]
        a=min(r.index('1') for r in p if '1' in r);b=max(r.rindex('1') for r in p if '1' in r);p=[r[a:b+1] for r in p];return min(tuple(p),tuple(r[::-1] for r in p))
    if len({norm(x['p']) for x in al})!=len(al):err.append('duplicate picture after trimming / mirroring')
    old=json.loads(__import__('subprocess').run(['git','-C',REPO,'show','811f672:web/play-packs/nonogram.json'],capture_output=True,text=True).stdout)['levels'];used=[]
    if set(P['alias'])!=set(old):err.append('alias sizes')
    for s,v in old.items():
        if len(P['alias'][s])!=len(v):err.append('alias length '+s)
        for a,x in zip(P['alias'][s],v):
            l,n=a.split('-');used.append(a)
            if L[l][int(n)-1]['p']!=x['p']:err.append('alias %s wrong picture'%a)
    if len(set(used))!=72 or {u.split('-')[0] for u in used}!={'easy','medium','hard'}:err.append('alias coverage')
    with ProcessPoolExecutor(5) as ex:res=list(ex.map(check,[(l,i+1,x) for l in LV for i,x in enumerate(L[l])]))
    for r in res:
        if r[7]:err.append('%s-%d %s: %s'%(r[0],r[1],r[2],'; '.join(r[7])))
    md=lambda v:(sorted(v)[(len(v)-1)//2]+sorted(v)[len(v)//2])/2;meds=[]
    for l in LV:
        q=[r for r in res if r[0]==l];d=[r[4] for r in q];k=[r[5] for r in q];meds.append(md(d));sz={}
        for r in q:sz[r[3]]=sz.get(r[3],0)+1
        print('%-7s %d d %d/%g/%d lookaheads %d/%g/%d longest %d %s'%(l,len(q),min(d),md(d),max(d),min(k),md(k),max(k),max(r[6] for r in q),sz))
    if meds!=sorted(set(meds)):err.append('median d not ascending')
    print('ERRORS' if err else 'ALL OK: %d puzzles'%len(res));[print(' -',e) for e in err];sys.exit(bool(err))
