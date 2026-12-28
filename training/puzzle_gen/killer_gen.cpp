// killer_gen.cpp - Killer Sudoku generator, uniqueness counter and human-logic grader.
// Build:  g++ -O2 -std=c++17 -static killer_gen.cpp -o killer_gen
// Usage:  killer_gen grade < puzzles.txt            one puzzle per line, see "Text format"
//         killer_gen trace < puzzles.txt            same, plus one line per solving step
//         killer_gen needs < puzzles.txt            tier 3 by families, see needs()
//         killer_gen gen LEVEL SEED SECONDS         LEVEL = easy | medium | hard | expert
// Text format: "<g> <s> <sum,idx,idx,...;sum,idx,...>"  g = 81 digits or "-", s = 81 digits, idx = 0..80.
// Output: one JSON object per line.
//
// Grader. All techniques exist in the site's hint engine (computeKillerSudokuHint in web/app.js):
//   tier 1  singles and cage combinations (exact cell matching inside the cage)       -> easy
//   tier 2  Rule of 45 on one row/column/box: one to three innies or outies   -> medium
//   tier 3  locked candidates, mandatory digit of a real cage, naked/hidden pairs, Rule of 45 over
//           2-3 rows/columns that leaves one or two cells                               -> hard
//   tier 35 "wide" steps between hard and expert: Rule of 45 with one cell over two boxes or four
//           rows/columns. An expert puzzle must be stuck with this too, a hard puzzle must not need it.
//   tier 4  the rest of the engine: cage splitting by a virtual cage, triples,
//           remaining virtual cages and their mandatory digits, X-Wing, Skyscraper, XY-Wing, Swordfish
// The Rule of 45 works on the current grid, not on the printed layout: filled cells count as known, a cage
// whose open cells all lie inside the region counts as an inside cage with its remaining sum, a cage with
// no open cell in the region is ignored. (The site's hint engine keeps the printed layout, which is weaker,
// so every published puzzle is also played through the real engine.)
// The solver always plays the cheapest class that makes progress, so when a class of weight w is
// played, everything cheaper is exhausted: the most expensive class played is really required.
// Note: subsets inside a cage and "cage splitting" by such a subset never remove more than exact
// cage combinations do, so they are covered by tier 1; only splitting by a virtual cage adds power.
#include <algorithm>
#include <array>
#include <chrono>
#include <cmath>
#include <cstdint>
#include <cstdio>
#include <cstdlib>
#include <iostream>
#include <map>
#include <random>
#include <set>
#include <sstream>
#include <string>
#include <vector>
using namespace std;

// ---------------------------------------------------------------- 81-cell sets
struct Set81 {
    uint64_t a = 0, b = 0;                       // cells 0-63, 64-80
    void add(int x) { x < 64 ? a |= 1ULL << x : b |= 1ULL << (x - 64); }
    bool has(int x) const { return x < 64 ? a >> x & 1 : b >> (x - 64) & 1; }
    int size() const { return __builtin_popcountll(a) + __builtin_popcountll(b); }
    bool empty() const { return !a && !b; }
    Set81 operator&(const Set81& o) const { return {a & o.a, b & o.b}; }
    Set81 operator|(const Set81& o) const { return {a | o.a, b | o.b}; }
    Set81 minus(const Set81& o) const { return {a & ~o.a, b & ~o.b}; }
    bool within(const Set81& o) const { return minus(o).empty(); }
    bool operator==(const Set81& o) const { return a == o.a && b == o.b; }
    bool operator<(const Set81& o) const { return a != o.a ? a < o.a : b < o.b; }
    vector<int> list() const {
        vector<int> v;
        for (uint64_t m = a; m; m &= m - 1) v.push_back(__builtin_ctzll(m));
        for (uint64_t m = b; m; m &= m - 1) v.push_back(64 + __builtin_ctzll(m));
        return v;
    }
};
static inline int pc(unsigned m) { return __builtin_popcount(m); }
static inline int low(unsigned m) { return __builtin_ctz(m) + 1; }   // smallest digit in a mask

// ---------------------------------------------------------------- board geometry
static int U[27][9];                 // rows, columns, boxes
static Set81 US[27], PEER[81];
struct Region { int k, type; Set81 s; string name; };
// type 0 one house, 1 two/three lines, 2 two neighbouring boxes or four lines, 3 two boxes with a gap (single cells only)
static vector<Region> REG;
static inline bool sees(int x, int y) { return x != y && PEER[x].has(y); }

static void initGeometry() {
    for (int i = 0; i < 9; i++) for (int j = 0; j < 9; j++) {
        U[i][j] = i * 9 + j; U[9 + i][j] = j * 9 + i;
        U[18 + i][j] = (i / 3 * 3 + j / 3) * 9 + i % 3 * 3 + j % 3;
    }
    for (int u = 0; u < 27; u++) for (int x : U[u]) US[u].add(x);
    for (int u = 0; u < 27; u++) for (int x : U[u]) PEER[x] = PEER[x] | US[u];
    for (int x = 0; x < 81; x++) { Set81 me; me.add(x); PEER[x] = PEER[x].minus(me); }
    for (int u = 0; u < 27; u++) REG.push_back({1, 0, US[u], u < 9 ? "1 row" : u < 18 ? "1 column" : "1 box"});
    for (int k = 2; k <= 4; k++) for (int base : {0, 9}) for (int s = 0; s + k <= 9; s++) {
        Set81 m; for (int i = 0; i < k; i++) m = m | US[base + s + i];
        REG.push_back({k, k < 4 ? 1 : 2, m, to_string(k) + (base ? " columns" : " rows")});
    }
    int bp[12][2] = {{0,1},{1,2},{3,4},{4,5},{6,7},{7,8},{0,3},{3,6},{1,4},{4,7},{2,5},{5,8}};
    for (auto& p : bp) REG.push_back({2, 2, US[18 + p[0]] | US[18 + p[1]], "2 boxes"});
    int gp[6][2] = {{0,2},{3,5},{6,8},{0,6},{1,7},{2,8}};
    for (auto& p : gp) REG.push_back({2, 3, US[18 + p[0]] | US[18 + p[1]], "2 boxes"});
}

// ---------------------------------------------------------------- puzzle
struct Puzzle {
    array<int, 81> g{}, s{};
    vector<int> sum; vector<vector<int>> cage;
    int cageOf[81];
    vector<Set81> cs;
    void finish() {
        cs.assign(cage.size(), {});
        for (size_t i = 0; i < cage.size(); i++) for (int x : cage[i]) { cs[i].add(x); cageOf[x] = (int)i; }
    }
};
static bool parse(const string& line, Puzzle& p) {
    istringstream is(line); string g, s, c;
    if (!(is >> g >> s >> c) || s.size() != 81) return false;
    for (int i = 0; i < 81; i++) { p.s[i] = s[i] - '0'; p.g[i] = g.size() == 81 ? g[i] - '0' : 0; }
    p.sum.clear(); p.cage.clear();
    istringstream cs(c); string part;
    while (getline(cs, part, ';')) {
        istringstream ps(part); string n; vector<int> v;
        while (getline(ps, n, ',')) v.push_back(stoi(n));
        p.sum.push_back(v[0]); p.cage.emplace_back(v.begin() + 1, v.end());
    }
    p.finish(); return true;
}
static string text(const Puzzle& p) {
    string g, s, c; bool any = false;
    for (int i = 0; i < 81; i++) { g += char('0' + p.g[i]); s += char('0' + p.s[i]); any |= p.g[i] > 0; }
    for (size_t i = 0; i < p.cage.size(); i++) {
        c += (i ? ";" : "") + to_string(p.sum[i]);
        for (int x : p.cage[i]) c += "," + to_string(x);
    }
    return (any ? g : string("-")) + " " + s + " " + c;
}

// ---------------------------------------------------------------- uniqueness counter
// Independent of the grader: rows, columns, boxes and cage sums only, no Rule of 45, no shared code.
struct Counter {
    const Puzzle& p; int limit, found = 0; long nodes = 0; bool timeout = false;
    chrono::steady_clock::time_point end;
    static vector<int>& combos(int n, int sum) {              // digit sets of size n with this sum
        static vector<int> t[10][46]; static bool ready = false;
        if (!ready) {
            for (int m = 0; m < 512; m++) { int s = 0; for (int d = 1; d <= 9; d++) if (m >> (d - 1) & 1) s += d; t[pc(m)][s].push_back(m); }
            ready = true;
        }
        static vector<int> none;
        return n < 0 || n > 9 || sum < 0 || sum > 45 ? none : t[n][sum];
    }
    Counter(const Puzzle& q, int lim, double sec) : p(q), limit(lim) {
        end = chrono::steady_clock::now() + chrono::milliseconds((long)(sec * 1000));
        array<uint16_t, 81> c; c.fill(511);
        for (int i = 0; i < 81; i++) if (p.g[i]) c[i] = 1 << (p.g[i] - 1);
        go(c);
    }
    bool prune(array<uint16_t, 81>& c) {
        for (bool ch = true; ch;) {
            ch = false;
            for (int u = 0; u < 27; u++) {
                unsigned once = 0, twice = 0, fixed = 0;
                for (int x : U[u]) {
                    unsigned m = c[x]; if (!m) return false;
                    twice |= once & m; once |= m;
                    if (!(m & (m - 1))) { if (fixed & m) return false; fixed |= m; }
                }
                if (once != 511) return false;
                unsigned hid = once & ~twice;
                for (int x : U[u]) {
                    unsigned m = c[x], n = m;
                    if (m & (m - 1)) { n &= ~fixed; if (n & hid) { n &= hid; if (n & (n - 1)) return false; } }
                    if (n != m) { if (!n) return false; c[x] = (uint16_t)n; ch = true; }
                }
            }
            for (size_t k = 0; k < p.cage.size(); k++) {
                unsigned uni = 0, fixed = 0; int rem = p.sum[k], n = 0;
                for (int x : p.cage[k]) {
                    unsigned m = c[x];
                    if (m & (m - 1)) uni |= m, n++;
                    else { if (fixed & m) return false; fixed |= m; rem -= low(m); }
                }
                if (!n) { if (rem) return false; continue; }
                unsigned ok = 0;
                for (int m : combos(n, rem)) {
                    if (m & fixed || m & ~uni) continue;
                    bool fits = true;                             // each open cell needs a digit of the set
                    for (int x : p.cage[k]) if ((c[x] & (c[x] - 1)) && !(c[x] & m)) { fits = false; break; }
                    if (fits) ok |= m;
                }
                if (!ok) return false;
                for (int x : p.cage[k]) if (c[x] & (c[x] - 1)) {
                    unsigned m = c[x] & ok; if (!m) return false;
                    if (m != c[x]) c[x] = (uint16_t)m, ch = true;
                }
            }
        }
        return true;
    }
    void go(array<uint16_t, 81> c) {
        if (timeout || found >= limit) return;
        if ((++nodes & 63) == 0 && chrono::steady_clock::now() > end) { timeout = true; return; }
        if (!prune(c)) return;
        int best = -1, score = 1 << 30;
        for (int x = 0; x < 81; x++) if (c[x] & (c[x] - 1)) {
            int open = 0; for (int y : p.cage[p.cageOf[x]]) open += (c[y] & (c[y] - 1)) != 0;
            int v = pc(c[x]) * 8 + open; if (v < score) score = v, best = x;
        }
        if (best < 0) { found++; return; }
        for (unsigned m = c[best]; m; m &= m - 1) { auto n = c; n[best] = (uint16_t)(m & -m); go(n); }
    }
};

// ---------------------------------------------------------------- grader
enum Cls { SINGLE, COMBO, R1, V1_2, V1_3, LOCKED, MAND, NPAIR, HPAIR, R2, R3, V23, RWIDE,
           SPLIT, NTRI, HTRI, VADV, VMAND, XWING, SKY, XYW, SWORD, NCLS };
static const int TIER[NCLS] =      { 1, 1, 2, 2, 2, 3, 3, 3, 3, 3, 3, 3, 35, 4, 4, 4, 4, 4, 4, 4, 4, 4 };
static const double WEIGHT[NCLS] = { 1, 2, 2.5, 2.8, 2.9, 3, 3.2, 3.4, 3.6, 4, 4.3, 4.6, 4.8,
                                     5.5, 5.6, 6, 6, 6.3, 6.6, 6.8, 7, 7.5 };
// "%" is replaced by the region, e.g. "3 rows"
static const char* NAME[NCLS] = { "Singles", "Cage Combinations", "Rule of 45", "Rule of 45 (2 cells)",
    "Rule of 45 (3 cells)", "Locked Candidates", "Mandatory Digit in Cage", "Naked Pair", "Hidden Pair", "Rule of 45 (%)", "Rule of 45 (%)",
    "Rule of 45 (%, 2 cells)", "Rule of 45 (%)", "Cage Splitting",
    "Naked Triple", "Hidden Triple", "Virtual Cage", "Virtual Cage Mandatory Digit", "X-Wing", "Skyscraper", "XY-Wing", "Swordfish" };

struct Move { int fill = -1, digit = 0; vector<pair<int, uint16_t>> out; string tag; };   // tag = region for Rule-of-45 steps

struct Solver {
    const Puzzle& p;
    array<uint16_t, 81> c; Set81 filled; int nFilled = 0; bool bad = false;
    vector<Move>* sink = nullptr;             // collect moves (grading); null = apply at once (closure)
    bool progress = false;
    struct Ana { array<uint16_t, 5> in{}; bool ok = false; array<uint16_t, 5> sup{}; unsigned mand = 0; int tuples = 0; };
    vector<Ana> cache;

    explicit Solver(const Puzzle& q) : p(q), cache(q.cage.size()) {
        c.fill(511);
        for (int x = 0; x < 81; x++) if (p.g[x]) place(x, p.g[x]);
    }
    bool solved() const { return nFilled == 81; }
    bool open(int x) const { return !filled.has(x); }
    void place(int x, int d) {
        unsigned b = 1u << (d - 1);
        if (filled.has(x)) return;
        if (!(c[x] & b)) { bad = true; return; }
        c[x] = (uint16_t)b; filled.add(x); nFilled++;
        for (int y : (PEER[x] | p.cs[p.cageOf[x]]).list()) if (y != x) {
            if (filled.has(y)) { if (c[y] == b && (sees(x, y) || p.cageOf[x] == p.cageOf[y])) bad = true; }
            else if (!(c[y] &= (uint16_t)~b)) bad = true;
        }
    }
    void apply(const Move& m) {
        if (m.fill >= 0) place(m.fill, m.digit);
        for (auto& e : m.out) if (open(e.first) && !(c[e.first] &= (uint16_t)~e.second)) bad = true;
    }
    void emit(Move&& m) { progress = true; if (sink) sink->push_back(move(m)); else apply(m); }
    void emitFill(int x, int d, const string& tag = "") { Move m; m.fill = x; m.digit = d; m.tag = tag; emit(move(m)); }
    void cut(Move& m, int x, unsigned mask) { if (open(x) && (c[x] & mask)) m.out.push_back({x, (uint16_t)(c[x] & mask)}); }

    // Exact enumeration of the cells' digits with a fixed total; `diff(i,j)` = the two cells may not be equal.
    template <class F> int tuples(const vector<int>& cells, int total, F diff, uint16_t* sup, unsigned& mand) {
        int n = (int)cells.size(), ord[8], dg[8], mn[9] = {0}, mx[9] = {0}, cnt = 0; unsigned cd[8], os[8] = {0}; bool df[8][8];
        for (int i = 0; i < n; i++) ord[i] = i;
        sort(ord, ord + n, [&](int a, int b) { return pc(c[cells[a]]) < pc(c[cells[b]]); });
        for (int i = 0; i < n; i++) { cd[i] = c[cells[ord[i]]]; for (int j = 0; j < i; j++) df[i][j] = diff(cells[ord[i]], cells[ord[j]]); }
        for (int i = n - 1; i >= 0; i--) { if (!cd[i]) return 0; mn[i] = mn[i + 1] + low(cd[i]); mx[i] = mx[i + 1] + 32 - __builtin_clz(cd[i]); }
        mand = 511;
        auto rec = [&](auto&& self, int i, int rem) -> void {
            if (i == n) { if (rem) return; cnt++; unsigned m = 0; for (int j = 0; j < n; j++) os[j] |= 1u << (dg[j] - 1), m |= 1u << (dg[j] - 1); mand &= m; return; }
            if (rem < mn[i] || rem > mx[i]) return;
            for (unsigned m = cd[i]; m; m &= m - 1) {
                int d = low(m); bool ok = true;
                for (int j = 0; j < i; j++) if (df[i][j] && dg[j] == d) { ok = false; break; }
                if (ok) dg[i] = d, self(self, i + 1, rem - d);
            }
        };
        rec(rec, 0, total);
        for (int i = 0; i < n; i++) sup[ord[i]] = (uint16_t)os[i];
        return cnt;
    }
    void openCage(int k, vector<int>& e, int& rem) const {
        e.clear(); rem = p.sum[k];
        for (int x : p.cage[k]) if (open(x)) e.push_back(x); else rem -= low(c[x]);
    }
    const Ana& analyse(int k, const vector<int>& e, int rem) {      // cage combinations, cached
        Ana& a = cache[k]; array<uint16_t, 5> key{};
        for (size_t i = 0; i < p.cage[k].size() && i < 5; i++) key[i] = (uint16_t)(c[p.cage[k][i]] | (open(p.cage[k][i]) ? 0 : 1024));
        if (a.ok && a.in == key) return a;
        a = Ana(); a.in = key; a.ok = true;
        a.tuples = tuples(e, rem, [](int, int) { return true; }, a.sup.data(), a.mand);
        if (!a.tuples) bad = true;
        return a;
    }

    // ---- Rule of 45: open cells and total of every innie/outie group, rebuilt when a cell was filled
    struct Group { int region; bool outie; Set81 cells; int sum; };
    vector<Group> cached; int cachedAt = -1;
    const vector<Group>& groups() {
        if (cachedAt == nFilled) return cached;
        cachedAt = nFilled; cached.clear();
        vector<Set81> o(p.cage.size()); vector<int> rem(p.cage.size()); vector<int> e;
        for (size_t k = 0; k < p.cage.size(); k++) o[k] = p.cs[k].minus(filled), openCage((int)k, e, rem[k]);
        for (size_t g = 0; g < REG.size(); g++) {
            const Set81& R = REG[g].s; int left = 45 * REG[g].k, in = 0, all = 0; Set81 innie, outie;
            for (int x : (R & filled).list()) left -= low(c[x]);
            for (size_t k = 0; k < o.size(); k++) {
                Set81 a = o[k] & R, b = o[k].minus(R);
                if (a.empty()) continue;
                all += rem[k];
                if (b.empty()) in += rem[k]; else innie = innie | a, outie = outie | b;
            }
            if (!innie.empty()) { cached.push_back({(int)g, false, innie, left - in}); cached.push_back({(int)g, true, outie, all - left}); }
        }
        return cached;
    }
    struct VC { vector<int> cells; Set81 s; int sum; int region; bool outie; int cls; };
    vector<VC> virtualCages() {
        vector<VC> v; map<Set81, int> at;
        for (auto& r : groups()) {
            const Set81& o = r.cells; int n = o.size(), sum = r.sum, t = REG[r.region].type, cl = VADV;
            if (n < 2 || n > 3 || t == 3) continue;
            if (t == 0) cl = n == 2 ? V1_2 : V1_3;
            else if (t == 1 && n == 2) cl = V23;
            auto it = at.find(o);
            if (it == at.end()) { at[o] = (int)v.size(); v.push_back({o.list(), o, sum, r.region, r.outie, cl}); }
            else if (WEIGHT[cl] < WEIGHT[v[it->second].cls]) v[it->second].cls = cl, v[it->second].region = r.region, v[it->second].outie = r.outie;
        }
        return v;
    }
    bool differ(int x, int y) const { return sees(x, y) || p.cageOf[x] == p.cageOf[y]; }

    // ---- one technique class
    void scan(int cl) {
        switch (cl) {
        case SINGLE: {
            Set81 done;
            auto go = [&](int x, int d) { if (!done.has(x)) done.add(x), emitFill(x, d); };
            for (int x = 0; x < 81; x++) if (open(x) && pc(c[x]) == 1) go(x, low(c[x]));
            for (int u = 0; u < 27; u++) for (int d = 1; d <= 9; d++) {
                int n = 0, at = -1;
                for (int x : U[u]) if (open(x) && c[x] >> (d - 1) & 1) n++, at = x;
                if (n == 1) go(at, d);
            }
            vector<int> e; int rem;
            for (size_t k = 0; k < p.cage.size(); k++) { openCage((int)k, e, rem); if (e.size() == 1) { if (rem < 1 || rem > 9) { bad = true; return; } go(e[0], rem); } }
            break; }
        case COMBO: {
            vector<int> e; int rem;
            for (size_t k = 0; k < p.cage.size(); k++) {
                openCage((int)k, e, rem); if (e.size() < 2) continue;
                const Ana& a = analyse((int)k, e, rem); if (bad) return;
                Move m; for (size_t i = 0; i < e.size(); i++) cut(m, e[i], ~a.sup[i] & 511);
                if (!m.out.empty()) emit(move(m));
            }
            break; }
        case R1: case R2: case R3: case RWIDE: {
            Set81 done;
            const vector<Group> gs = groups();                        // copy: fills below change the cache
            for (auto& r : gs) {
                const Region& g = REG[r.region];
                int want = g.type == 0 ? R1 : g.type >= 2 ? RWIDE : g.k == 2 ? R2 : R3;
                if (want != cl) continue;
                if (r.cells.size() != 1) continue;
                int x = r.cells.list()[0], sum = r.sum; if (!open(x)) continue;
                if (sum < 1 || sum > 9 || !(c[x] >> (sum - 1) & 1)) { bad = true; return; }
                if (!done.has(x)) done.add(x), emitFill(x, sum, g.name);
            }
            break; }
        case V1_2: case V1_3: case V23: case VADV: {
            for (auto& v : virtualCages()) if (v.cls == cl) {
                uint16_t sup[8]; unsigned mand;
                if (!tuples(v.cells, v.sum, [&](int a, int b) { return differ(a, b); }, sup, mand)) { bad = true; return; }
                Move m; m.tag = REG[v.region].name;
                for (size_t i = 0; i < v.cells.size(); i++) cut(m, v.cells[i], ~sup[i] & 511);
                if (!m.out.empty()) emit(move(m));
            }
            break; }
        case VMAND: {
            vector<int> e; int rem;
            for (auto& v : virtualCages()) {
                uint16_t sup[8]; unsigned mand;
                if (!tuples(v.cells, v.sum, [&](int a, int b) { return differ(a, b); }, sup, mand)) { bad = true; return; }
                for (; mand; mand &= mand - 1) {
                    unsigned b = mand & -mand; Set81 xs; for (size_t i = 0; i < v.cells.size(); i++) if (sup[i] & b) xs.add(v.cells[i]);
                    auto tryUnit = [&](const Set81& u) {
                        if (!xs.within(u)) return;
                        Move m; m.tag = REG[v.region].name;
                        for (int y : u.minus(v.s).list()) cut(m, y, b);
                        if (!m.out.empty()) emit(move(m));
                    };
                    for (int u = 0; u < 27; u++) tryUnit(US[u]);
                    for (size_t k = 0; k < p.cage.size(); k++) { openCage((int)k, e, rem); if (e.size() >= 3) tryUnit(p.cs[k]); }
                }
            }
            break; }
        case MAND: {
            vector<int> e; int rem;
            for (size_t k = 0; k < p.cage.size(); k++) {
                openCage((int)k, e, rem); if (e.size() < 2) continue;
                Ana a = analyse((int)k, e, rem); if (bad) return;
                for (unsigned mm = a.mand; mm; mm &= mm - 1) {
                    unsigned b = mm & -mm; Set81 xs; for (size_t i = 0; i < e.size(); i++) if (a.sup[i] & b) xs.add(e[i]);
                    for (int u = 0; u < 27; u++) if (xs.within(US[u])) {
                        Move m; for (int y : US[u].minus(p.cs[k]).list()) cut(m, y, b);
                        if (!m.out.empty()) emit(move(m));
                    }
                }
            }
            break; }
        case SPLIT: {                                                 // virtual cage inside a real cage fixes the rest
            vector<int> e; int rem; auto vs = virtualCages();
            for (auto& v : vs) {
                int k = p.cageOf[v.cells[0]]; if (!v.s.within(p.cs[k])) continue;
                openCage(k, e, rem); if (e.size() < 3 || v.cells.size() >= e.size()) continue;
                vector<int> r; for (int x : e) if (!v.s.has(x)) r.push_back(x);
                int t = rem - v.sum; if (r.empty() || r.size() > 4 || t <= 0) continue;
                if (r.size() == 1) { if (t <= 9 && (c[r[0]] >> (t - 1) & 1)) emitFill(r[0], t); continue; }
                uint16_t sup[8]; unsigned mand;
                if (!tuples(r, t, [](int, int) { return true; }, sup, mand)) { bad = true; return; }
                Move m; for (size_t i = 0; i < r.size(); i++) cut(m, r[i], ~sup[i] & 511);
                if (!m.out.empty()) emit(move(m));
            }
            break; }
        case LOCKED:
            for (int u = 0; u < 27; u++) for (int d = 0; d < 9; d++) {
                Set81 s; for (int x : U[u]) if (open(x) && c[x] >> d & 1) s.add(x);
                if (s.size() < 2) continue;
                for (int w = u < 18 ? 18 : 0; w < (u < 18 ? 27 : 18); w++) if (s.within(US[w])) {
                    Move m; for (int y : US[w].minus(US[u]).list()) cut(m, y, 1u << d);
                    if (!m.out.empty()) emit(move(m));
                }
            }
            break;
        case NPAIR: naked(2); break;
        case NTRI: naked(3); break;
        case HPAIR: hidden(2); break;
        case HTRI: hidden(3); break;
        case XWING: fish(2); break;
        case SWORD: fish(3); break;
        case SKY:
            for (int d = 0; d < 9; d++) for (int base : {0, 9}) for (int i = 0; i < 9; i++) for (int j = i + 1; j < 9; j++) {
                vector<int> a, b;
                for (int k = 0; k < 9; k++) {
                    int x = U[base + i][k], y = U[base + j][k];
                    if (open(x) && c[x] >> d & 1) a.push_back(k);
                    if (open(y) && c[y] >> d & 1) b.push_back(k);
                }
                if (a.size() != 2 || b.size() != 2) continue;
                for (int s = 0; s < 2; s++) for (int t = 0; t < 2; t++) if (a[s] == b[t] && a[!s] != b[!t]) {
                    int r1 = U[base + i][a[!s]], r2 = U[base + j][b[!t]];
                    Move m; for (int y : (PEER[r1] & PEER[r2]).list()) if (y != U[base + i][a[s]] && y != U[base + j][b[t]]) cut(m, y, 1u << d);
                    if (!m.out.empty()) emit(move(m));
                }
            }
            break;
        case XYW:
            for (int x = 0; x < 81; x++) if (open(x) && pc(c[x]) == 2) for (int a : PEER[x].list()) if (open(a) && pc(c[a]) == 2 && pc(c[a] & c[x]) == 1)
                for (int b : PEER[x].list()) if (b > a && open(b) && pc(c[b]) == 2 && pc(c[b] & c[x]) == 1 && (c[a] & c[x]) != (c[b] & c[x])) {
                    unsigned z = c[a] & ~c[x]; if (z != (unsigned)(c[b] & ~c[x])) continue;
                    Move m; for (int y : (PEER[a] & PEER[b]).list()) if (y != x) cut(m, y, z);
                    if (!m.out.empty()) emit(move(m));
                }
            break;
        }
    }
    template <class F> static void choose(int n, int k, F f) {
        if (k == 2) { for (int i = 0; i < n; i++) for (int j = i + 1; j < n; j++) { int a[3] = {i, j, 0}; f(a); } }
        else for (int i = 0; i < n; i++) for (int j = i + 1; j < n; j++) for (int l = j + 1; l < n; l++) { int a[3] = {i, j, l}; f(a); }
    }
    void naked(int k) {
        for (int u = 0; u < 27; u++) {
            vector<int> e; for (int x : U[u]) if (open(x) && pc(c[x]) >= 2 && pc(c[x]) <= k) e.push_back(x);
            choose((int)e.size(), k, [&](int* i) {
                unsigned m = 0; Set81 s; for (int j = 0; j < k; j++) m |= c[e[i[j]]], s.add(e[i[j]]);
                if (pc(m) != k) return;
                Set81 t; for (int w = 0; w < 27; w++) if (s.within(US[w])) t = t | US[w];
                Move mv; for (int y : t.minus(s).list()) cut(mv, y, m);
                if (!mv.out.empty()) emit(move(mv));
            });
        }
    }
    void hidden(int k) {
        for (int u = 0; u < 27; u++) {
            vector<int> ds; Set81 at[9];
            for (int d = 0; d < 9; d++) { for (int x : U[u]) if (open(x) && c[x] >> d & 1) at[d].add(x); if (at[d].size() >= 2 && at[d].size() <= k) ds.push_back(d); }
            choose((int)ds.size(), k, [&](int* i) {
                unsigned m = 0; Set81 s; for (int j = 0; j < k; j++) m |= 1u << ds[i[j]], s = s | at[ds[i[j]]];
                if (s.size() != k) return;
                Move mv; for (int y : s.list()) cut(mv, y, ~m & 511);
                if (!mv.out.empty()) emit(move(mv));
            });
        }
    }
    void fish(int k) {
        for (int d = 0; d < 9; d++) for (int base : {0, 9}) {
            vector<pair<int, unsigned>> l;
            for (int i = 0; i < 9; i++) { unsigned m = 0; for (int j = 0; j < 9; j++) { int x = U[base + i][j]; if (open(x) && c[x] >> d & 1) m |= 1u << j; } if (pc(m) >= 2 && pc(m) <= k) l.push_back({i, m}); }
            choose((int)l.size(), k, [&](int* i) {
                unsigned m = 0, rows = 0; for (int j = 0; j < k; j++) m |= l[i[j]].second, rows |= 1u << l[i[j]].first;
                if (pc(m) != k) return;
                Move mv; for (int r = 0; r < 9; r++) if (!(rows >> r & 1)) for (int j = 0; j < 9; j++) if (m >> j & 1) cut(mv, U[base + r][j], 1u << d);
                if (!mv.out.empty()) emit(move(mv));
            });
        }
    }

    // ---- fast closure: apply everything up to a tier; returns true when solved
    bool closure(int maxTier, unsigned skip = 0) {                   // skip = bit set of classes that may not be used
        sink = nullptr;
        while (!bad && !solved()) {
            bool any = false;
            for (int cl = 0; cl < NCLS && !any; cl++) if (WEIGHT[cl] <= tierTop(maxTier) && !(skip >> cl & 1)) { progress = false; scan(cl); any = progress; if (bad) return false; }
            if (!any) break;
        }
        return !bad && solved();
    }
    static double tierTop(int t) { double w = 0; for (int i = 0; i < NCLS; i++) if (TIER[i] == t) w = max(w, WEIGHT[i]); return w; }
};

struct Grade { int tier = 0; string k; double d = 0; int steps = 0, hard = 0, narrow = 0; bool ok = false, bad = false; map<string, int> hist; int openLeft = 0; };
// One move at a time, always from the cheapest class with progress. n = different moves of that class on offer.
// Step cost = weight * (1 + 1/n): a lone move costs double, one of many costs its plain weight.
static Grade grade(const Puzzle& p, bool trace = false) {
    Grade r; Solver s(p); double top = 0;
    while (!s.solved() && !s.bad) {
        vector<Move> mv; int cl = 0;
        for (; cl < NCLS; cl++) { s.sink = &mv; s.progress = false; s.scan(cl); if (s.bad || !mv.empty()) break; }
        if (mv.empty()) break;
        set<vector<pair<int, uint16_t>>> kinds;                      // the same removal found twice is one move
        for (auto& m : mv) kinds.insert(m.fill >= 0 ? vector<pair<int, uint16_t>>{{m.fill, 999}} : m.out);
        int n = (int)kinds.size();
        const Move& m = mv[0]; string nm = NAME[cl];
        if (nm.find('%') != string::npos) nm.replace(nm.find('%'), 1, m.tag);
        r.d += WEIGHT[cl] * (1 + 1.0 / n); r.steps++; r.hist[nm]++;
        if (TIER[cl] == 4) r.hard++;
        if (cl != SINGLE && n == 1) r.narrow++;
        if (WEIGHT[cl] > top) { top = WEIGHT[cl]; r.tier = TIER[cl]; r.k = nm; }
        if (trace) printf("  %-30s moves=%d %s\n", nm.c_str(), n, m.fill >= 0 ? ("r" + to_string(m.fill / 9 + 1) + "c" + to_string(m.fill % 9 + 1) + "=" + to_string(m.digit)).c_str() : "");
        s.apply(m);
    }
    r.bad = s.bad; r.ok = !s.bad && s.solved(); r.openLeft = 81 - s.nFilled;
    if (r.ok) for (int i = 0; i < 81; i++) if (low(s.c[i]) != p.s[i]) r.ok = false, r.bad = true;
    return r;
}
// For each family of tier 3: "must" = stuck when only this family is forbidden, "alone" = tiers 1-2 plus this family suffice.
static void needs(const Puzzle& p) {
    const char* nm[4] = {"locked", "mandatory", "pairs", "lines"};
    const unsigned fam[4] = {1u << LOCKED, 1u << MAND, 1u << NPAIR | 1u << HPAIR, 1u << R2 | 1u << R3 | 1u << V23}, all = fam[0] | fam[1] | fam[2] | fam[3];
    printf("{\"tier2\":%s,\"tier3\":%s", Solver(p).closure(2) ? "true" : "false", Solver(p).closure(3) ? "true" : "false");
    for (int i = 0; i < 4; i++) printf(",\"%s\":{\"must\":%s,\"alone\":%s}", nm[i], Solver(p).closure(3, fam[i]) ? "false" : "true", Solver(p).closure(3, all & ~fam[i]) ? "true" : "false");
    printf("}\n");
}
static void report(const Puzzle& p, const Grade& r, int count, double sec) {
    int giv = 0, mx = 0, ones = 0; for (int x : p.g) giv += x > 0;
    for (auto& k : p.cage) mx = max(mx, (int)k.size()), ones += k.size() == 1;
    printf("{\"p\":\"%s\",\"tier\":%d,\"k\":\"%s\",\"d\":%d,\"steps\":%d,\"hard\":%d,\"narrow\":%d,\"solved\":%s,\"bad\":%s,\"left\":%d,\"count\":%d,\"csec\":%.3f,\"givens\":%d,\"cages\":%d,\"maxcage\":%d,\"ones\":%d,\"hist\":{",
           text(p).c_str(), r.tier, r.k.c_str(), (int)lround(r.d), r.steps, r.hard, r.narrow, r.ok ? "true" : "false", r.bad ? "true" : "false", r.openLeft, count, sec, giv, (int)p.cage.size(), mx, ones);
    bool first = true; for (auto& h : r.hist) { printf("%s\"%s\":%d", first ? "" : ",", h.first.c_str(), h.second); first = false; }
    printf("}}\n"); fflush(stdout);
}

// ---------------------------------------------------------------- generator
typedef mt19937_64 Rng;
static int rnd(Rng& r, int n) { return (int)(r() % n); }
static bool fillGrid(array<int, 81>& g, Rng& r) {
    int best = -1, bc = 10; unsigned bm = 0;
    for (int x = 0; x < 81; x++) if (!g[x]) {
        unsigned m = 511; for (int y : PEER[x].list()) if (g[y]) m &= ~(1u << (g[y] - 1));
        if (pc(m) < bc) bc = pc(m), best = x, bm = m;
    }
    if (best < 0) return true;
    vector<int> d; for (; bm; bm &= bm - 1) d.push_back(low(bm));
    shuffle(d.begin(), d.end(), r);
    for (int v : d) { g[best] = v; if (fillGrid(g, r)) return true; }
    g[best] = 0; return false;
}
static vector<int> nb4(int x) {
    vector<int> v; if (x > 8) v.push_back(x - 9); if (x < 72) v.push_back(x + 9); if (x % 9) v.push_back(x - 1); if (x % 9 < 8) v.push_back(x + 1); return v;
}
// Grow cages from the most enclosed free cell; a digit never repeats in a cage; surplus single cells join a neighbour.
static bool makeCages(Puzzle& p, Rng& r, const array<int, 4>& w, int maxOnes) {
    vector<vector<int>> cg; int own[81]; fill(own, own + 81, -1);
    auto freeNb = [&](int x) { int n = 0; for (int y : nb4(x)) n += own[y] < 0; return n; };
    for (int left = 81; left;) {
        int x = -1; double bs = 99; for (int y = 0; y < 81; y++) if (own[y] < 0) { double s = freeNb(y) + rnd(r, 1000) / 1001.0; if (s < bs) bs = s, x = y; }
        int t = rnd(r, w[0] + w[1] + w[2] + w[3]), n = 2; while (t >= w[n - 2]) t -= w[n - 2], n++;
        vector<int> k{x}; own[x] = (int)cg.size(); left--; unsigned used = 1u << p.s[x];
        while ((int)k.size() < n) {
            vector<int> f; for (int a : k) for (int y : nb4(a)) if (own[y] < 0 && !(used >> p.s[y] & 1)) f.push_back(y);
            if (f.empty()) break;
            int y = f[rnd(r, (int)f.size())]; k.push_back(y); own[y] = (int)cg.size(); used |= 1u << p.s[y]; left--;
        }
        cg.push_back(k);
    }
    int ones = 0; for (auto& k : cg) ones += k.size() == 1;
    for (size_t i = 0; i < cg.size() && ones > maxOnes; i++) if (cg[i].size() == 1) {
        int x = cg[i][0]; vector<int> f;
        for (int y : nb4(x)) { auto& k = cg[own[y]]; bool ok = k.size() < 5; for (int z : k) ok &= p.s[z] != p.s[x]; if (ok) f.push_back(own[y]); }
        if (f.empty()) return false;
        int t = f[rnd(r, (int)f.size())]; ones -= cg[t].size() == 1 ? 2 : 1; cg[t].push_back(x); own[x] = t; cg[i].clear();
    }
    p.cage.clear(); p.sum.clear();
    for (auto& k : cg) if (!k.empty()) { sort(k.begin(), k.end()); p.cage.push_back(k); }
    sort(p.cage.begin(), p.cage.end());
    for (auto& k : p.cage) { int s = 0; for (int x : k) s += p.s[x]; p.sum.push_back(s); }
    p.finish(); return true;
}
static int generate(const string& level, uint64_t seed, double seconds) {
    Rng r(seed); auto t0 = chrono::steady_clock::now(); long tries = 0, made = 0;
    auto gone = [&] { return chrono::duration<double>(chrono::steady_clock::now() - t0).count(); };
    const bool easy = level == "easy", medium = level == "medium", hard = level == "hard";
    while (gone() < seconds) {
        Puzzle p; p.s.fill(0); fillGrid(p.s, r);
        for (int k = 0; k < 20 && gone() < seconds; k++) {            // several cage layouts per grid; at most one kept
            tries++; p.g.fill(0);
            array<int, 4> w = easy ? array<int, 4>{6, 5, 1, 0} : medium ? array<int, 4>{4, 6, 2, 0} : hard ? array<int, 4>{3, 6, 3, 0} : array<int, 4>{3, 6, 4, 1};
            if (!makeCages(p, r, w, easy ? 2 : 1)) continue;
            if (easy) {                                              // 12-14 givens, one or two per box
                vector<int> all;
                for (int b = 18; b < 27; b++) { int a = rnd(r, 9), q = rnd(r, 9); all.push_back(U[b][a]); if (rnd(r, 2) && q != a) all.push_back(U[b][q]); }
                if (all.size() < 12 || all.size() > 14) continue;
                for (int x : all) p.g[x] = p.s[x];
            }
            { Solver s(p); bool ok = s.closure(1); if (easy != ok) continue; }
            { Solver s(p); bool ok = s.closure(2); if ((easy || medium) != ok) continue; }
            if (hard) { Solver s(p); if (!s.closure(3)) continue; }
            if (!easy && !medium && !hard) { { Solver s(p); if (s.closure(35)) continue; } { Solver s(p); if (!s.closure(4)) continue; } }
            Grade gr = grade(p);
            if (!gr.ok) { fprintf(stderr, "closure and grader disagree: %s\n", text(p).c_str()); continue; }
            if (hard && gr.k.rfind("Rule of 45", 0) != 0) continue;        // hard must need several rows/columns
            auto c0 = chrono::steady_clock::now(); Counter cnt(p, 2, 10);
            if (cnt.timeout || cnt.found != 1) { if (!cnt.timeout) fprintf(stderr, "logic solved but %d solutions: %s\n", cnt.found, text(p).c_str()); continue; }
            report(p, gr, cnt.found, chrono::duration<double>(chrono::steady_clock::now() - c0).count()); made++; break;
        }
    }
    fprintf(stderr, "%s seed %llu: %ld layouts, %ld kept, %.1f s\n", level.c_str(), (unsigned long long)seed, tries, made, gone());
    return 0;
}
int main(int argc, char** argv) {
    initGeometry(); string mode = argc > 1 ? argv[1] : "";
    if (mode == "gen" && argc > 4) return generate(argv[2], strtoull(argv[3], nullptr, 10), atof(argv[4]));
    if (mode != "grade" && mode != "trace" && mode != "needs") { fprintf(stderr, "usage: killer_gen grade|trace|needs < file  |  killer_gen gen LEVEL SEED SECONDS\n"); return 2; }
    for (string line; getline(cin, line);) {
        Puzzle p; if (!parse(line, p)) continue;
        if (mode == "needs") { needs(p); continue; }
        Grade g = grade(p, mode == "trace");
        auto t = chrono::steady_clock::now(); Counter c(p, 2, 60);
        report(p, g, c.timeout ? -1 : c.found, chrono::duration<double>(chrono::steady_clock::now() - t).count());
    }
}
