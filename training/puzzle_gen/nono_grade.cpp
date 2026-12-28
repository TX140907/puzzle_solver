// Nonogram grader and picture tuner.
//   nono_grade grade < puzzles.txt          one line per puzzle:  id|row,row,...      -> one JSON object per line
//   nono_grade tune LO HI ITER SEED < imgs  one block per image (see readImg)         -> best tuned grid per image
//
// Human model
//   * Line logic: one row or column at a time, every arrangement that fits the clue and the known cells is compared;
//     a cell that is the same in all of them is filled in. Exact (nothing a single line can give is missed).
//   * Lookahead: only when no line gives anything. Assume ONE unknown cell, follow line logic only (breadth first, the same
//     queue as _probeNonogramAssumption in the site's app.js), and if some line becomes impossible the cell has the other value.
//     Never a second assumption inside the first. "steps" = lines read until the impossible line, counted as app.js counts them.
#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <cstdint>
#include <cmath>
#include <string>
#include <vector>
#include <array>
#include <iostream>
#include <sstream>
#include <algorithm>
#include <random>
using namespace std;
typedef uint64_t u64;
const int MX=32;
struct Clue{int k=0;int b[MX/2+1];};
struct Puz{int h,w;Clue r[MX],c[MX];};
struct Grid{u64 rf[MX],re[MX],cf[MX],ce[MX];       // filled / empty masks, by row and by column
  void clear(){memset(this,0,sizeof *this);}
  void set(int r,int c,int v){if(v){rf[r]|=1ull<<c;cf[c]|=1ull<<r;}else{re[r]|=1ull<<c;ce[c]|=1ull<<r;}}};
static inline u64 flood(u64 S,u64 M){return (((S&M)+M)^M)|S;}   // S spreads upward over bits of M
static inline u64 rev(u64 x,int n){x=((x>>1)&0x5555555555555555ull)|((x&0x5555555555555555ull)<<1);x=((x>>2)&0x3333333333333333ull)|((x&0x3333333333333333ull)<<2);x=((x>>4)&0x0F0F0F0F0F0F0F0Full)|((x&0x0F0F0F0F0F0F0F0Full)<<4);return __builtin_bswap64(x)>>(64-n);}
static inline u64 fitStarts(u64 notE,int len){u64 x=notE;int h=1;while(h<len){int s=min(h,len-h);x&=x>>s;h+=s;}return x;}
// prefix sets: pre[j] bit i = the first j blocks can be placed inside cells 0..i-1 with every known filled cell there covered
static void prefix(int n,u64 F,u64 E,const int*b,int k,u64*pre,u64*st){
  u64 full=(1ull<<n)-1,nF=~F&full,nE=~E&full;
  pre[0]=flood(1,nF);
  for(int j=1;j<=k;j++){u64 s=((pre[j-1]&nF)<<1)|(j==1?1:0);s&=fitStarts(nE,b[j-1]);st[j]=s;pre[j]=flood(s<<b[j-1],nF);}
}
// exact single line logic; false = no arrangement fits
static bool lineLogic(int n,const Clue&c,u64 F,u64 E,u64&nf,u64&ne){
  u64 full=(1ull<<n)-1,p[20],s[20],q[20],t[20];int rb[20];
  if(!c.k){if(F)return false;nf=0;ne=full&~E;return true;}
  prefix(n,F,E,c.b,c.k,p,s);
  if(!(p[c.k]>>n&1))return false;
  for(int i=0;i<c.k;i++)rb[i]=c.b[c.k-1-i];
  prefix(n,rev(F,n),rev(E,n),rb,c.k,q,t);
  u64 canF=0,canE=0;
  for(int j=0;j<=c.k;j++){                              // cell i empty between block j and j+1
    u64 su=rev(q[c.k-j],n+1);                           // su bit i = the other blocks fit in cells i..n-1
    canE|=p[j]&(su>>1);
    if(j){u64 st=s[j]&(rev(t[c.k-j+1],n)>>(c.b[j-1]-1)); // block j starts here on both views
      u64 x=st;int h=1,len=c.b[j-1];while(h<len){int d=min(h,len-h);x|=x<<d;h+=d;}canF|=x;}
  }
  canE&=~F&full;canF&=~E&full;
  nf=canF&~canE&~F;ne=canE&~canF&~E;return true;
}
// weaker rule set used only to name the technique: leftmost/rightmost placement of each block (overlap), plus cells no block can reach
static bool overlapLogic(int n,const Clue&c,u64 F,u64 E,u64&nf,u64&ne){
  u64 full=(1ull<<n)-1,p[20],s[20],q[20],t[20];int rb[20];
  if(!c.k){nf=0;ne=full&~E;return true;}
  prefix(n,F,E,c.b,c.k,p,s);for(int i=0;i<c.k;i++)rb[i]=c.b[c.k-1-i];prefix(n,rev(F,n),rev(E,n),rb,c.k,q,t);
  int L[20],R[20];                                       // leftmost and rightmost start of each block that still fits
  u64 fill=0,reach=0;
  for(int j=1;j<=c.k;j++){int len=c.b[j-1];u64 st=s[j]&(rev(t[c.k-j+1],n)>>(len-1));if(!st)return false;
    L[j]=__builtin_ctzll(st);R[j]=63-__builtin_clzll(st);
    for(int x=R[j];x<L[j]+len;x++)fill|=1ull<<x;
    for(int x=L[j];x<R[j]+len;x++)reach|=1ull<<x;}
  nf=fill&~F;ne=full&~reach&~E;return true;
}
// eff (= d) counts lines a person has to read: looking for an open line, checking that none is left, following lookaheads;
// plus one per 4 cells for the marks that must be written.
struct Res{bool ok=false;int rounds=0,look=0,appmiss=0,maxsteps=0,sumsteps=0,left=0;double eff=0;vector<int> open,steps,good,left_at;};
static bool done(const Puz&P,const Grid&g){for(int r=0;r<P.h;r++)if((g.rf[r]|g.re[r])!=(1ull<<P.w)-1)return false;return true;}
static int unknown(const Puz&P,const Grid&g){int n=0;for(int r=0;r<P.h;r++)n+=P.w-__builtin_popcountll(g.rf[r]|g.re[r]);return n;}
static bool get(const Puz&P,const Grid&g,int l,u64&nf,u64&ne){return l<P.h?lineLogic(P.w,P.r[l],g.rf[l],g.re[l],nf,ne):lineLogic(P.h,P.c[l-P.h],g.cf[l-P.h],g.ce[l-P.h],nf,ne);}
static void put(const Puz&P,Grid&g,int l,u64 nf,u64 ne){for(int v=0;v<2;v++){u64 m=v?nf:ne;while(m){int i=__builtin_ctzll(m);m&=m-1;if(l<P.h)g.set(l,i,v);else g.set(i,l-P.h,v);}}}
// assume cell (r,c)=v; returns lines read until an impossible line, or 0 if none within lim lines
static int probe(const Puz&P,Grid g,int r,int c,int v,int lim){
  int q[4096],a=0,b=0;bool in[2*MX]={0};g.set(r,c,v);q[b++]=r;q[b++]=P.h+c;in[r]=in[P.h+c]=true;int st=0;
  while(a<b&&st<lim){int l=q[a++];in[l]=false;st++;u64 nf,ne;if(!get(P,g,l,nf,ne))return st;
    u64 m=nf|ne;put(P,g,l,nf,ne);
    while(m){int i=__builtin_ctzll(m);m&=m-1;int o=l<P.h?P.h+i:i;if(!in[o]&&b<4096){in[o]=true;q[b++]=o;}}}
  return 0;
}
// full=true: detailed grade; false: quick version for the tuner (same result, less bookkeeping). rng: random choice among equal contradictions
static Res solve(const Puz&P,bool full,int maxLook=999,mt19937*rng=nullptr,Grid*out=nullptr){
  Res R;Grid g;g.clear();int nl=P.h+P.w;bool dirty[2*MX];fill(dirty,dirty+nl,true);
  while(true){
    // rounds of line logic: every line is read on the same grid, then all finds are written down
    while(true){
      u64 nf[2*MX],ne[2*MX];int open=0,unf=0;
      for(int l=0;l<nl;l++){nf[l]=ne[l]=0;u64 kn=l<P.h?g.rf[l]|g.re[l]:g.cf[l-P.h]|g.ce[l-P.h];int n=l<P.h?P.w:P.h;
        if(kn==(1ull<<n)-1){if(dirty[l]){dirty[l]=false;u64 a,b;if(!get(P,g,l,a,b)){R.left=9999;return R;}}continue;}
        unf++;if(!dirty[l])continue;dirty[l]=false;
        if(!get(P,g,l,nf[l],ne[l])){R.left=9999;return R;}
        if(nf[l]|ne[l])open++;}
      if(!unf){R.ok=true;R.eff+=P.h*P.w/4.0;if(out)*out=g;return R;}
      if(!open)break;
      R.rounds++;R.open.push_back(open);
      R.eff+=open*(unf+1.0)/(open+1.0);                  // expected number of lines read to find each open one
      for(int l=0;l<nl;l++)if(nf[l]|ne[l]){put(P,g,l,nf[l],ne[l]);u64 m=nf[l]|ne[l];while(m){int i=__builtin_ctzll(m);m&=m-1;dirty[l<P.h?P.h+i:i]=true;}}
    }
    if(R.look>=maxLook){R.left=unknown(P,g);if(out)*out=g;return R;}
    int best=61,br=-1,bc=-1,bv=0,unk=0,good=0,ties=0;     // shortest contradiction over all unknown cells
    for(int r=0;r<P.h;r++)for(int c=0;c<P.w;c++)if(!((g.rf[r]|g.re[r])>>c&1)){unk++;bool any=false;
      for(int v=0;v<2;v++){int s=probe(P,g,r,c,v,full?60:rng?best:best-1);if(s){any=true;
        if(s<best){best=s;br=r;bc=c;bv=v;ties=1;}else if(rng&&s==best&&(*rng)()%++ties==0){br=r;bc=c;bv=v;}}}
      good+=any;}
    if(br<0){R.left=unk;if(out)*out=g;return R;}
    if(full){                                           // would the site's hint engine (first 40 cells: edge, then tight lines; 14 steps) find one here?
      vector<array<int,4>> o;for(int r=0;r<P.h;r++)for(int c=0;c<P.w;c++)if(!((g.rf[r]|g.re[r])>>c&1))o.push_back({!(r==0||c==0||r==P.h-1||c==P.w-1),P.w-__builtin_popcountll(g.rf[r]|g.re[r])+P.h-__builtin_popcountll(g.cf[c]|g.ce[c]),r,c});
      sort(o.begin(),o.end());bool f=false;for(size_t i=0;i<o.size()&&i<40&&!f;i++)f=probe(P,g,o[i][2],o[i][3],0,14)||probe(P,g,o[i][2],o[i][3],1,14);R.appmiss+=!f;}
    R.look++;R.maxsteps=max(R.maxsteps,best);R.sumsteps+=best;R.steps.push_back(best);R.good.push_back(good);R.left_at.push_back(unk);
    int unf=0;for(int l=0;l<nl;l++){u64 kn=l<P.h?g.rf[l]|g.re[l]:g.cf[l-P.h]|g.ce[l-P.h];unf+=kn!=(1ull<<(l<P.h?P.w:P.h))-1;}
    R.eff+=unf+best*min(10.0,(unk+1.0)/(good+1.0));     // reads all open lines to see it is stuck, then tries cells until one breaks (cap 10)
    g.set(br,bc,!bv);dirty[br]=dirty[P.h+bc]=true;
  }
}
static bool overlapOnly(const Puz&P){Grid g;g.clear();while(true){bool ch=false;for(int l=0;l<P.h+P.w;l++){u64 a=0,b=0;
  if(l<P.h)overlapLogic(P.w,P.r[l],g.rf[l],g.re[l],a,b);else overlapLogic(P.h,P.c[l-P.h],g.cf[l-P.h],g.ce[l-P.h],a,b);if(a|b){put(P,g,l,a,b);ch=true;}}
  if(done(P,g))return true;if(!ch)return false;}}
static Puz fromGrid(const vector<u64>&g,int h,int w){Puz P;P.h=h;P.w=w;for(int l=0;l<h+w;l++){Clue&c=l<h?P.r[l]:P.c[l-h];c.k=0;int run=0;int n=l<h?w:h;for(int i=0;i<=n;i++){bool v=i<n&&(l<h?g[l]>>i&1:g[i]>>(l-h)&1);if(v)run++;else if(run){c.b[c.k++]=run;run=0;}}}return P;}
static vector<u64> parse(const string&s,int&h,int&w){vector<u64> g;stringstream ss(s);string r;w=0;while(getline(ss,r,',')){while(!r.empty()&&r.back()=='\r')r.pop_back();u64 m=0;for(size_t i=0;i<r.size();i++)if(r[i]=='1')m|=1ull<<i;g.push_back(m);w=r.size();}h=g.size();return g;}
template<class T>static void arr(const char*n,const vector<T>&v){printf("\"%s\":[",n);for(size_t i=0;i<v.size();i++)printf(i?",%d":"%d",(int)v[i]);printf("]");}
static void grade(){string s;while(getline(cin,s)){size_t b=s.find('|');if(b==string::npos)continue;int h,w;vector<u64> g=parse(s.substr(b+1),h,w);Puz P=fromGrid(g,h,w);
  Grid o;o.clear();Res R=solve(P,true,999,nullptr,&o);bool same=true;for(int r=0;r<h;r++)same&=o.rf[r]==g[r];
  int lo=R.look,hi=R.look,ms=R.maxsteps;if(R.look){mt19937 rg(1);for(int i=0;i<20;i++){Res q=solve(P,false,999,&rg);lo=min(lo,q.look);hi=max(hi,q.look);ms=max(ms,q.maxsteps);}}
  Res L=solve(P,false,0);
  printf("{\"id\":\"%s\",\"h\":%d,\"w\":%d,\"ok\":%s,\"d\":%d,\"k\":\"%s\",\"rounds\":%d,\"look\":%d,\"look_min\":%d,\"look_max\":%d,\"longest\":%d,\"longest_any\":%d,\"left\":%d,\"line_left\":%d,\"app_miss\":%d,",s.substr(0,b).c_str(),h,w,R.ok&&same?"true":"false",(int)lround(R.eff),R.look?"Lookahead":overlapOnly(P)?"Line overlap":"Full line logic",R.rounds,R.look,lo,hi,R.maxsteps,ms,R.left,L.ok?0:L.left,R.appmiss);
  arr("open",R.open);printf(",");arr("steps",R.steps);printf(",");arr("good",R.good);printf(",");arr("unknown",R.left_at);printf("}\n");fflush(stdout);}}
// ---- tuner: changes a few edge pixels of a picture (Batenburg et al.: one picture, several difficulties) by simulated annealing
// input block:  id h w sym  then h rows of w grey values 0..100 (100 = filled); values <0 = locked (-1 empty, -2 filled)
static void tune(int lo,int hi,int iter,int seed){string id;int h,w,sym;int longest=14;if(getenv("LONGEST"))longest=atoi(getenv("LONGEST"));
  while(cin>>id>>h>>w>>sym){vector<vector<int>> gr(h,vector<int>(w));for(auto&r:gr)for(auto&x:r)cin>>x;
    vector<vector<double>> cost(h,vector<double>(w,-1));vector<u64> ref(h,0);
    auto lk=[&](int r,int c){return gr[r][c]<0;};
    for(int r=0;r<h;r++)for(int c=0;c<w;c++)if(gr[r][c]==-2||gr[r][c]>=50)ref[r]|=1ull<<c;
    auto at=[&](const vector<u64>&g,int r,int c){return r>=0&&c>=0&&r<h&&c<w&&(g[r]>>c&1);};
    vector<pair<int,int>> mv;
    for(int r=0;r<h;r++)for(int c=0;c<w;c++){if(lk(r,c)||(sym&&c>w-1-c))continue;bool v=at(ref,r,c);if(at(ref,r-1,c)!=v||at(ref,r+1,c)!=v||at(ref,r,c-1)!=v||at(ref,r,c+1)!=v){cost[r][c]=0.35+fabs(gr[r][c]-50)/50.0*1.3;if(sym&&c<w-1-c)cost[r][c]*=1.6;mv.push_back({r,c});}}
    auto iso=[&](const vector<u64>&g){int n=0;for(int r=0;r<h;r++)for(int c=0;c<w;c++){bool v=at(g,r,c);int s4=(at(g,r-1,c)==v)+(at(g,r+1,c)==v)+(at(g,r,c-1)==v)+(at(g,r,c+1)==v);
       if(s4==0)n+=2;else if(s4==1){int s8=(at(g,r-1,c-1)==v)+(at(g,r-1,c+1)==v)+(at(g,r+1,c-1)==v)+(at(g,r+1,c+1)==v);if(s8==0)n+=1;}}return n;};
    int iso0=iso(ref);mt19937 rng(seed);auto U=[&]{return rng()/4294967296.0;};
    auto eval=[&](const vector<u64>&g,double fc,Res&R){Puz P=fromGrid(g,h,w);R=solve(P,false,hi+25);double A;
      if(!R.ok)A=45+60.0*min(R.left,h*w)/(h*w);else{A=0;if(R.look<lo)A=30.0*(lo-R.look)/lo+(R.look==0?12-min(R.rounds,40)*0.25:0);if(R.look>hi)A=2.0*(R.look-hi);A+=max(0,R.maxsteps-longest)*1.0;}
      return A+fc+0.8*max(0,iso(g)-iso0);};
    vector<u64> cur=ref,best=ref;vector<vector<char>> fl(h,vector<char>(w,0));double fc=0;Res R,BR;double ec=eval(cur,0,R),eb=ec;BR=R;Res R0=R;
    for(int i=0;i<iter&&!mv.empty();i++){double T=4.0*pow(0.05,(double)i/iter);
      int k=1+(U()<0.35)+(U()<0.15);vector<pair<int,int>> ch;double nf=fc;
      vector<pair<int,int>> on;if(U()<0.3){for(auto&m:mv)if(fl[m.first][m.second])on.push_back(m);}
      for(int j=0;j<k;j++){auto m=(j==0&&!on.empty())?on[rng()%on.size()]:mv[rng()%mv.size()];bool dup=false;for(auto&x:ch)dup|=x==m;if(dup)continue;ch.push_back(m);
        nf+=fl[m.first][m.second]?-cost[m.first][m.second]:cost[m.first][m.second];}
      vector<u64> g=cur;for(auto&m:ch){g[m.first]^=1ull<<m.second;if(sym&&w-1-m.second!=m.second)g[m.first]^=1ull<<(w-1-m.second);}
      Res q;double e=eval(g,nf,q);
      if(e<=ec||U()<exp((ec-e)/T)){cur=g;ec=e;fc=nf;for(auto&m:ch)fl[m.first][m.second]^=1;if(e<eb){eb=e;best=g;BR=q;}}
    }
    int nf=0;string s;for(int r=0;r<h;r++){nf+=__builtin_popcountll(best[r]^ref[r]);if(r)s+=',';for(int c=0;c<w;c++)s+=(best[r]>>c&1)?'1':'0';}
    printf("%s|%s|%d|%.2f|%d|%d|%d|%d|%d\n",id.c_str(),s.c_str(),(int)BR.ok,eb,nf,BR.look,BR.maxsteps,R0.ok?R0.look:-1,R0.left);fflush(stdout);}}
int main(int c,char**v){string m=c>1?v[1]:"";if(m=="grade")grade();else if(m=="tune")tune(atoi(v[2]),atoi(v[3]),atoi(v[4]),atoi(v[5]));else return 1;return 0;}
