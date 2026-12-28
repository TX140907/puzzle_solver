"""Independent check of a classic pack (own bitmask solver, shares no code with the generator). usage: verify_classic.py PACK.json [OLD.json]"""
import json,sys
from multiprocessing import Pool
def count(g):
    R=[0]*9;C=[0]*9;B=[0]*9;e=[]
    for i,ch in enumerate(g):
        if ch=='0':e.append(i);continue
        b=1<<int(ch);r,c=divmod(i,9);k=r//3*3+c//3
        if (R[r]|C[c]|B[k])&b:return 0
        R[r]|=b;C[c]|=b;B[k]|=b
    def go(e,lim):
        if not e:return 1
        best=None
        for i in e:
            r,c=divmod(i,9);m=1022&~(R[r]|C[c]|B[r//3*3+c//3]);n=bin(m).count('1')
            if best is None or n<best[0]:
                best=(n,i,m)
                if n<2:break
        n,i,m=best
        if not n:return 0
        r,c=divmod(i,9);k=r//3*3+c//3;rest=[x for x in e if x!=i];t=0
        while m:
            b=m&-m;m^=b;R[r]|=b;C[c]|=b;B[k]|=b;t+=go(rest,lim-t);R[r]^=b;C[c]^=b;B[k]^=b
            if t>=lim:break
        return t
    return go(e,2)
def chk(a):
    l,i,x=a;s=x['s'];U=[[r*9+c for c in range(9)] for r in range(9)]+[[r*9+c for r in range(9)] for c in range(9)]+[[(b//3*3+j//3)*9+b%3*3+j%3 for j in range(9)] for b in range(9)]
    ok=len(x['g'])==81 and all(len({s[j] for j in u})==9 for u in U) and all(p in('0',q) for p,q in zip(x['g'],s)) and isinstance(x['d'],int) and x['k']
    return l,i,bool(ok),count(x['g'])
if __name__=='__main__':
    P=json.load(open(sys.argv[1]))['levels'];J=[(l,i,x) for l,v in P.items() for i,x in enumerate(v,1)]
    with Pool(5) as p:r=p.map(chk,J,chunksize=8)
    bad=[a for a in r if not a[2] or a[3]!=1];print({l:len(v) for l,v in P.items()},'bad',bad,'distinct',len({x['s'] for _,_,x in J}),'of',len(J))
    if len(sys.argv)>2:
        O=json.load(open(sys.argv[2]))['levels'];print('old positions kept',all(P[l][i]['g']==x['g'] for l,v in O.items() for i,x in enumerate(v)))
