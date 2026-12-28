"""Select the final Classic pack: keep the published puzzles in place, append new ones sorted by effort.
usage: build_classic.py OLD_PACK.json OUT_DIR   (reads raw_LEVEL_*.jsonl, runs classic_gen for grading)"""
import json,sys,subprocess,glob,statistics as S,collections as C
old=json.load(open(sys.argv[1]))['levels'];out=sys.argv[2]
LV=['easy','medium','hard','expert','master','extreme'];N=60;OLD=30
def grade(gs):
    r=subprocess.run(['./classic_gen.exe','grade'],input='\n'.join(gs),capture_output=True,text=True,check=True).stdout
    return [json.loads(l) for l in r.splitlines()]
pack={};meta={};seen=set()
for l in LV:
    keep=grade([x['g'] for x in old.get(l,[])[:OLD]]) if l in old else []
    seen|={x['s'] for x in keep}
    raw=[json.loads(a) for f in sorted(glob.glob(f'raw_{l}_*.jsonl')) for a in open(f)]
    raw=[x for x in raw if x['s'] not in seen];need=N-len(keep)
    # spread the hardest technique: take the rarest technique first, round robin
    by=C.defaultdict(list)
    for x in sorted(raw,key=lambda x:x['d']):by[x['k']].append(x)
    pick=[]
    while len(pick)<need and any(by.values()):
        for k in sorted(by,key=lambda k:len(by[k])):
            if by[k] and len(pick)<need:pick.append(by[k].pop(len(by[k])//2))
    assert len(pick)==need,(l,len(pick),need)
    seen|={x['s'] for x in pick}
    v=keep+sorted(pick,key=lambda x:x['d'])
    pack[l]=[{'g':x['g'],'s':x['s'],'k':x['k'],'d':x['d']} for x in v]
    meta[l]={'count':len(v),'givens':[min(x['n'] for x in v),max(x['n'] for x in v)],'techniques':dict(C.Counter(x['k'] for x in v).most_common()),
      'effort':[min(x['d'] for x in v),S.median(x['d'] for x in v),max(x['d'] for x in v)],'open_moves_median':round(S.median(x['open'] for x in v),1),'longest_chain':max(x['chain'] for x in v),'tier':sorted({x['tier'] for x in v})}
    print(l,meta[l])
json.dump({'v':2,'levels':pack},open(out+'/classic.json','w'),separators=(',',':'));json.dump(meta,open(out+'/meta.json','w'),indent=1)
