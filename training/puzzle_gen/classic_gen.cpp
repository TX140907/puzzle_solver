// Classic Sudoku generator + tiered human-logic grader.
// The level of a puzzle is the hardest tier it REQUIRES: a tier is only tried when every lower tier is stuck.
//   T1 naked/hidden singles   T2 locked candidates, pairs   T3 triples, X-Wing, Skyscraper, XY-Wing, Swordfish
//   T4 XYZ-Wing, AIC with <=5 strong links   T5 longer AIC, contradiction chain (one candidate, singles only)
// Modes:  gen LEVEL SEED SECONDS WANT   |  grade  (81-char lines on stdin)
#include <bits/stdc++.h>
using namespace std;
typedef unsigned short u16; typedef bitset<81> BS;
static int U[27][9], ub[81][3]; static vector<int> P[81]; static BS PB[81];
static inline int pc(int m){return __builtin_popcount(m);} static inline int lo(int m){return __builtin_ctz(m);}
static void init(){
  for(int i=0;i<9;i++)for(int j=0;j<9;j++){U[i][j]=i*9+j;U[9+i][j]=j*9+i;U[18+i][j]=(i/3*3+j/3)*9+i%3*3+j%3;}
  for(int x=0;x<81;x++){ub[x][0]=x/9;ub[x][1]=9+x%9;ub[x][2]=18+x/27*3+x%9/3;
    for(int k=0;k<3;k++)for(int y:U[ub[x][k]])if(y!=x)PB[x][y]=1;
    for(int y=0;y<81;y++)if(PB[x][y])P[x].push_back(y);}
}
// ---------- exact solution counter (independent of the grader) ----------
struct Cnt{int R[9],C[9],B[9];int g[81];int lim,n;
  void go(){int bx=-1,bc=10,bm=0;
    for(int x=0;x<81;x++)if(!g[x]){int m=511&~(R[x/9]|C[x%9]|B[x/27*3+x%9/3]);int c=pc(m);if(c<bc){bc=c;bx=x;bm=m;if(c<2)break;}}
    if(bx<0){n++;return;} if(!bc)return;
    int r=bx/9,c=bx%9,b=r/3*3+c/3;
    for(int m=bm;m;m&=m-1){int t=m&-m;g[bx]=lo(m)+1;R[r]|=t;C[c]|=t;B[b]|=t;go();R[r]&=~t;C[c]&=~t;B[b]&=~t;g[bx]=0;if(n>=lim)return;}}
};
static int countSol(const int*g,int lim=2){Cnt k;memset(k.R,0,sizeof k.R);memset(k.C,0,sizeof k.C);memset(k.B,0,sizeof k.B);k.lim=lim;k.n=0;
  for(int x=0;x<81;x++){k.g[x]=g[x];if(g[x]){int t=1<<(g[x]-1);if((k.R[x/9]|k.C[x%9]|k.B[x/27*3+x%9/3])&t)return 0;k.R[x/9]|=t;k.C[x%9]|=t;k.B[x/27*3+x%9/3]|=t;}}
  k.go();return k.n;}
// Digging test: g had one solution s. After removing cell x (g[x]==0 now) any second solution differs in x,
// so it is enough to look for ONE solution with a digit other than s[x]. Uses naked+hidden singles, then branches.
struct Fast{static bool set(int*cd,int x,int b){int q[81],n=0;if(!(cd[x]&b))return false;cd[x]=b;q[n++]=x;while(n){int y=q[--n],m=cd[y];for(int p:P[y])if(cd[p]&m){cd[p]&=~m;if(!cd[p])return false;if(pc(cd[p])==1)q[n++]=p;}}return true;}
  static bool solve(int*cd){while(true){bool ch=false;for(int k=0;k<27;k++){int one=0,two=0;for(int x:U[k]){two|=one&cd[x];one|=cd[x];}if(one!=511)return false;int h=one&~two;if(h)for(int x:U[k]){int m=cd[x]&h;if(m&&cd[x]!=m){if(pc(m)>1||!set(cd,x,m))return false;ch=true;}}}if(!ch)break;}
    int bx=-1,bc=10;for(int x=0;x<81;x++){int c=pc(cd[x]);if(c>1&&c<bc){bc=c;bx=x;if(c==2)break;}}if(bx<0)return true;for(int m=cd[bx];m;m&=m-1){int c[81];memcpy(c,cd,sizeof c);if(set(c,bx,m&-m)&&solve(c))return true;}return false;}
  static bool other(const int*g,const int*s,int x){int cd[81];for(int i=0;i<81;i++)cd[i]=511;for(int i=0;i<81;i++)if(g[i]&&!set(cd,i,1<<(g[i]-1)))return false;cd[x]&=~(1<<(s[x]-1));if(!cd[x])return false;if(pc(cd[x])==1){int b=cd[x];if(!set(cd,x,b))return false;}return solve(cd);}
};
// ---------- grader ----------
struct Grade{int tier=1;string k="Hidden Single";double d=0;int rounds=0;map<string,int> used;int givens=0;double open1=0;int chain=0;int steps=0;bool ok=false;};
struct G{
  int cd[81],val[81],left;Grade q;const int*sol=nullptr;
  static int rank(const string&s){static const map<string,int> r={{"Naked Single",1},{"Hidden Single",1},{"Locked Candidates",10},{"Naked Pair",11},{"Hidden Pair",12},{"Naked Triple",20},{"Hidden Triple",21},{"X-Wing",22},{"Skyscraper",23},{"XY-Wing",24},{"Swordfish",25},{"XYZ-Wing",30},{"W-Wing",31},{"X-Chain",32},{"XY-Chain",33},{"Chain (AIC)",34},{"Long Chain (AIC)",40},{"Contradiction Chain",41}};return r.at(s);}
  void put(int x,int d){val[x]=d+1;cd[x]=0;left--;for(int p:P[x])cd[p]&=~(1<<d);}
  void note(const string&s,double w){q.used[s]++;q.d+=w;q.steps++;if(rank(s)>rank(q.k))q.k=s;}
  bool rm(const BS&t,int m){bool e=false;for(int x=t._Find_first();x<81;x=t._Find_next(x))if(cd[x]&m){if(sol&&(m>>(sol[x]-1)&1)){fprintf(stderr,"UNSOUND %s\n",q.k.c_str());exit(3);}cd[x]&=~m;e=true;}return e;}
  bool singles(){ // all currently visible singles = one round; score rises when few are visible
    vector<pair<int,int>> s;int h=0;vector<char> seen(81,0);
    for(int k=0;k<27;k++)for(int d=0;d<9;d++){int c=0,w=0;for(int x:U[k])if(cd[x]>>d&1){c++;w=x;}if(c==1&&!seen[w]){seen[w]=1;s.push_back({w,d});h++;}}
    for(int x=0;x<81;x++)if(pc(cd[x])==1&&!seen[x]){seen[x]=1;s.push_back({x,lo(cd[x])});}
    if(s.empty())return false;
    q.rounds++;q.open1+=s.size();
    for(auto&a:s)if(!val[a.first]){put(a.first,a.second);q.used[h?"Hidden Single":"Naked Single"]++;}
    q.d+=2.0+6.0/s.size()+(h?0:1.5);return true;}
  bool locked(){for(int d=0;d<9;d++)for(int a=0;a<27;a++){int c=0;BS w;for(int x:U[a])if(cd[x]>>d&1){w[x]=1;c++;}
      if(c<2||c>3)continue;int f=w._Find_first();
      for(int k=0;k<3;k++){int b=ub[f][k];if(b==a||((a<18)==(b<18)))continue;bool all=true;for(int x=f;x<81;x=w._Find_next(x))if(ub[x][k]!=b)all=false;
        if(all){BS t;for(int x:U[b])if(!w[x])t[x]=1;if(rm(t,1<<d)){note("Locked Candidates",10);return true;}}}}return false;}
  bool naked(int n){for(int k=0;k<27;k++){vector<int> e,f;for(int x:U[k])if(cd[x]){e.push_back(x);if(pc(cd[x])<=n)f.push_back(x);}
      if((int)e.size()<=n)continue;int N=f.size();for(int s=0;s<1<<N;s++)if(pc(s)==n){int m=0;BS in;for(int i=0;i<N;i++)if(s>>i&1){m|=cd[f[i]];in[f[i]]=1;}
        if(pc(m)==n){BS t;for(int x:e)if(!in[x])t[x]=1;if(rm(t,m)){note(n==2?"Naked Pair":"Naked Triple",n==2?14:25);return true;}}}}return false;}
  bool hidden(int n){for(int k=0;k<27;k++){int pos[9]={},ds=0;for(int i=0;i<9;i++)for(int d=0;d<9;d++)if(cd[U[k][i]]>>d&1)pos[d]|=1<<i;for(int d=0;d<9;d++)if(pos[d]&&pc(pos[d])<=n)ds|=1<<d;
      for(int s=ds;s;s=(s-1)&ds)if(pc(s)==n){int w=0;for(int d=0;d<9;d++)if(s>>d&1)w|=pos[d];if(pc(w)==n){BS t;for(int i=0;i<9;i++)if(w>>i&1)t[U[k][i]]=1;if(rm(t,511&~s)){note(n==2?"Hidden Pair":"Hidden Triple",n==2?18:32);return true;}}}}return false;}
  bool fish(int n){for(int d=0;d<9;d++)for(int o=0;o<2;o++){int m[9]={};for(int i=0;i<9;i++)for(int j=0;j<9;j++)if(cd[U[o*9+i][j]]>>d&1)m[i]|=1<<j;
      for(int s=0;s<512;s++)if(pc(s)==n){int w=0;bool ok=true;for(int i=0;i<9;i++)if(s>>i&1){if(pc(m[i])<2||pc(m[i])>n){ok=false;break;}w|=m[i];}
        if(!ok||pc(w)!=n)continue;BS t;for(int j=0;j<9;j++)if(w>>j&1)for(int i=0;i<9;i++)if(!(s>>i&1))t[U[o*9+i][j]]=1;if(rm(t,1<<d)){note(n==2?"X-Wing":"Swordfish",n==2?30:50);return true;}}}return false;}
  bool sky(){for(int d=0;d<9;d++)for(int o=0;o<2;o++){vector<array<int,3>> L;for(int i=0;i<9;i++){int m=0;for(int j=0;j<9;j++)if(cd[U[o*9+i][j]]>>d&1)m|=1<<j;if(pc(m)==2)L.push_back({i,lo(m),31-__builtin_clz(m)});}
      for(size_t a=0;a<L.size();a++)for(size_t b=a+1;b<L.size();b++)for(int p=1;p<3;p++)for(int r=1;r<3;r++)if(L[a][p]==L[b][r]&&L[a][3-p]!=L[b][3-r]){
        BS t=PB[U[o*9+L[a][0]][L[a][3-p]]]&PB[U[o*9+L[b][0]][L[b][3-r]]];if(rm(t,1<<d)){note("Skyscraper",36);return true;}}}return false;}
  bool wing(){for(int x=0;x<81;x++)if(pc(cd[x])==2){for(int a:P[x])if(pc(cd[a])==2&&pc(cd[a]&cd[x])==1)for(int b:P[x])if(b>a&&pc(cd[b])==2){int z=cd[a]&cd[b];if(pc(z)==1&&!(z&cd[x])&&(cd[a]|cd[b])==(cd[x]|z)){BS t=PB[a]&PB[b];if(rm(t,z)){note("XY-Wing",40);return true;}}}}return false;}
  bool xyz(){for(int x=0;x<81;x++)if(pc(cd[x])==3)for(int a:P[x])if(pc(cd[a])==2&&!(cd[a]&~cd[x]))for(int b:P[x])if(b>a&&pc(cd[b])==2&&!(cd[b]&~cd[x])&&cd[a]!=cd[b]){int z=cd[a]&cd[b];BS t=PB[a]&PB[b]&PB[x];if(rm(t,z)){note("XYZ-Wing",55);return true;}}return false;}
  // AIC: nodes = (cell,digit). BFS from every start over  =strong=  -weak-  alternation; shortest useful chain wins.
  bool aic(int maxS){
    vector<int> id;static int ix[81][9];memset(ix,-1,sizeof ix);
    for(int x=0;x<81;x++)for(int d=0;d<9;d++)if(cd[x]>>d&1){ix[x][d]=id.size();id.push_back(x*9+d);}
    int n=id.size();vector<vector<int>> S(n),W(n);
    for(int i=0;i<n;i++){int x=id[i]/9,d=id[i]%9;
      for(int m=cd[x]&~(1<<d);m;m&=m-1){W[i].push_back(ix[x][lo(m)]);if(pc(cd[x])==2)S[i].push_back(ix[x][lo(m)]);}
      for(int p:P[x])if(cd[p]>>d&1){W[i].push_back(ix[p][d]);bool st=false;for(int k=0;k<3;k++){int u=ub[x][k];if(ub[p][k]!=u)continue;int c=0;for(int y:U[u])c+=cd[y]>>d&1;if(c==2)st=true;}if(st)S[i].push_back(ix[p][d]);}}
    int best=99;vector<int> bc;BS bt[9];
    for(int s=0;s<n;s++){ // on[v]: "start false => v true" after k strong links; off: "v false"
      vector<int> on(n,0),off(n,0),pon(n,-1),pof(n,-1);vector<int> f={s};off[s]=1;
      for(int k=1;k<=min(maxS,best-1)&&!f.empty();k++){vector<int> g;
        for(int a:f)for(int b:S[a])if(!on[b]&&b!=s){on[b]=k;pon[b]=a;g.push_back(b);}
        for(int e:g){if(k<2)continue;int x=id[s]/9,d=id[s]%9,y=id[e]/9,c=id[e]%9;BS t[9];bool any=false;
          if(d==c){if(x!=y){t[d]=PB[x]&PB[y];}}
          else if(x==y){int m=cd[x]&~(1<<d)&~(1<<c);for(;m;m&=m-1)t[lo(m)][x]=1;}
          else if(PB[x][y]){if(cd[x]>>c&1)t[c][x]=1;if(cd[y]>>d&1)t[d][y]=1;}
          for(int z=0;z<9;z++)for(int w=t[z]._Find_first();w<81;w=t[z]._Find_next(w))if(cd[w]>>z&1)any=true;else t[z][w]=0;
          if(any&&k<best){best=k;bc.clear();int v=e;while(true){bc.push_back(v);int a=pon[v];bc.push_back(a);if(a==s)break;v=pof[a];}for(int z=0;z<9;z++)bt[z]=t[z];}}
        f.clear();for(int b:g)for(int w:W[b])if(!off[w]&&w!=s){off[w]=k+1;pof[w]=b;f.push_back(w);}}}
    if(best>maxS)return false;
    bool biv=true,one=true;for(size_t i=0;i<bc.size();i+=2){if(id[bc[i]]/9!=id[bc[i+1]]/9)biv=false;}for(int v:bc)if(id[v]%9!=id[bc[0]]%9)one=false;
    bool ww=best==3&&id[bc[0]]/9==id[bc[1]]/9&&id[bc[4]]/9==id[bc[5]]/9&&cd[id[bc[0]]/9]==cd[id[bc[4]]/9]&&id[bc[2]]/9!=id[bc[3]]/9;
    string nm=best>5?"Long Chain (AIC)":one?"X-Chain":biv?"XY-Chain":ww?"W-Wing":"Chain (AIC)";
    for(int z=0;z<9;z++)rm(bt[z],1<<z);q.chain=max(q.chain,best);note(nm,best>5?60+20*best:40+10*best);return true;}
  bool contra(){ // shortest one-candidate contradiction using singles only, breadth first
    int bs=999,bx=0,bd=0;
    for(int x=0;x<81;x++)for(int d=0;d<9;d++)if(cd[x]>>d&1){int c[81],v[81],n=0;memcpy(c,cd,sizeof c);memcpy(v,val,sizeof v);bool bad=false;
      auto pl=[&](int y,int e){v[y]=e+1;c[y]=0;for(int p:P[y])c[p]&=~(1<<e);n++;};pl(x,d);
      while(!bad&&n<bs){for(int y=0;y<81&&!bad;y++)if(!v[y]&&!c[y])bad=true;int fy=-1,fe=0;
        for(int k=0;k<27&&!bad;k++)for(int e=0;e<9;e++){int cnt=0,w=0;bool has=false;for(int y:U[k]){if(v[y]==e+1)has=true;if(c[y]>>e&1){cnt++;w=y;}}if(has)continue;if(!cnt){bad=true;break;}if(cnt==1&&fy<0){fy=w;fe=e;}}
        if(bad)break;for(int y=0;y<81;y++)if(pc(c[y])==1){fy=y;fe=lo(c[y]);break;}
        if(fy<0)break;pl(fy,fe);}
      if(bad&&n<bs){bs=n;bx=x;bd=d;}}
    if(bs==999)return false;BS t;t[bx]=1;rm(t,1<<bd);q.chain=max(q.chain,bs);note("Contradiction Chain",120+8*bs);return true;}
  Grade run(const int*g,const int*s){sol=s;for(int i=0;i<81;i++){cd[i]=511;val[i]=0;}left=81;for(int x=0;x<81;x++)if(g[x]){put(x,g[x]-1);q.givens++;}
    while(left){if(singles())continue;
      if(locked()||naked(2)||hidden(2)){q.tier=max(q.tier,2);continue;}
      if(naked(3)||hidden(3)||fish(2)||sky()||wing()||fish(3)){q.tier=max(q.tier,3);continue;}
      if(xyz()||aic(5)){q.tier=max(q.tier,4);continue;}
      if(aic(12)||contra()){q.tier=5;continue;}
      q.tier=9;return q;}
    q.ok=true;q.open1/=q.rounds;return q;}
};
static bool fillg(int*g,mt19937&r){int bx=-1,bm=0,bc=10;for(int x=0;x<81;x++)if(!g[x]){int m=511;for(int p:P[x])if(g[p])m&=~(1<<(g[p]-1));if(pc(m)<bc){bc=pc(m);bx=x;bm=m;}}
  if(bx<0)return true;vector<int> v;for(int m=bm;m;m&=m-1)v.push_back(lo(m)+1);shuffle(v.begin(),v.end(),r);for(int d:v){g[bx]=d;if(fillg(g,r))return true;}g[bx]=0;return false;}
static void out(const char*l,const int*g,const int*s,const Grade&q){printf("{\"l\":\"%s\",\"g\":\"",l);for(int i=0;i<81;i++)putchar('0'+g[i]);printf("\",\"s\":\"");for(int i=0;i<81;i++)putchar('0'+s[i]);
  printf("\",\"k\":\"%s\",\"d\":%d,\"tier\":%d,\"n\":%d,\"rounds\":%d,\"open\":%.2f,\"chain\":%d,\"used\":{",q.k.c_str(),(int)round(q.d),q.tier,q.givens,q.rounds,q.open1,q.chain);bool f=false;for(auto&u:q.used){printf("%s\"%s\":%d",f?",":"",u.first.c_str(),u.second);f=true;}printf("}}\n");fflush(stdout);}
int main(int c,char**v){init();
  if(c>1&&!strcmp(v[1],"grade")){string t;while(cin>>t){int g[81],s[81];for(int i=0;i<81;i++)s[i]=g[i]=t[i]-'0';int n=countSol(g);if(n!=1){printf("{\"l\":\"BAD\",\"n\":%d}\n",n);continue;}
      function<bool()> sv=[&](){int bx=-1,bm=0,bc=10;for(int x=0;x<81;x++)if(!s[x]){int m=511;for(int p:P[x])if(s[p])m&=~(1<<(s[p]-1));if(pc(m)<bc){bc=pc(m);bx=x;bm=m;}}if(bx<0)return true;for(int m=bm;m;m&=m-1){s[bx]=lo(m)+1;if(sv())return true;}s[bx]=0;return false;};sv();G z;out("",g,s,z.run(g,s));}return 0;}
  string L=v[2];int seed=atoi(v[3]),secs=atoi(v[4]),want=atoi(v[5]);mt19937 r(seed*7919u+L[0]*31+L[1]);auto t0=time(0);
  int lo_=L=="easy"?37:L=="medium"?29:22,hi=L=="easy"?40:L=="medium"?31:28,tier=L=="easy"||L=="medium"?1:L=="hard"?2:L=="expert"?3:L=="master"?4:5;
  long tried=0,cnt[10]={};int got=0;
  while(got<want&&time(0)-t0<secs){int s[81]={},g[81];fillg(s,r);memcpy(g,s,sizeof g);vector<int> o(41);iota(o.begin(),o.end(),0);shuffle(o.begin(),o.end(),r);int n=81;
    for(int x:o){int y=80-x,k=x==y?1:2;if(n-k<lo_)continue;int a=g[x],b=g[y];g[x]=g[y]=0;if(!Fast::other(g,s,x)&&(y==x||!Fast::other(g,s,y)))n-=k;else{g[x]=a;g[y]=b;}}
    if(n>hi)continue;tried++;G z;Grade q=z.run(g,s);cnt[q.tier]++;if(!q.ok||q.tier!=tier)continue;
    int ch=0;for(auto&u:q.used)if(G::rank(u.first)>=30)ch+=u.second;int cc=q.used.count("Contradiction Chain")?q.used["Contradiction Chain"]:0;
    if(L=="easy"&&(q.d>15||q.open1<10))continue; if(L=="medium"&&(q.d<17||q.open1>9))continue; if(L=="expert"&&q.d<90)continue;
    if(L=="master"&&(ch>7||q.d<150))continue; if(L=="extreme"&&(ch>14||cc>6||q.d<450||q.chain>12))continue;
    if(countSol(g)!=1){fprintf(stderr,"NOT UNIQUE\n");exit(4);}out(L.c_str(),g,s,q);got++;}
  fprintf(stderr,"%s seed %d: tried %ld tiers 1:%ld 2:%ld 3:%ld 4:%ld 5:%ld none:%ld\n",L.c_str(),seed,tried,cnt[1],cnt[2],cnt[3],cnt[4],cnt[5],cnt[9]);}
