#include <algorithm>
#include <cstdint>
#include <fstream>
#include <iostream>
#include <sstream>
#include <string>
#include <vector>

using namespace std;

static constexpr int MAX_DIM = 60;

struct Puzzle {
    int R = 0;
    int C = 0;
    vector<vector<int>> row_clues;
    vector<vector<int>> col_clues;
};

struct SolverState {
    uint64_t r_one[MAX_DIM]{};
    uint64_t r_zero[MAX_DIM]{};
    uint64_t c_one[MAX_DIM]{};
    uint64_t c_zero[MAX_DIM]{};
};

static inline uint64_t full_mask(int len) {
    if (len <= 0) return 0ULL;
    if (len >= 64) return ~0ULL;
    return (1ULL << len) - 1ULL;
}

static long long g_total_steps = 0;

/**
 * DP line solver over bitmasks.
 * Evaluates all valid placements of `clues` on a line of length `L`
 * consistent with `known_one` and `known_zero`.
 * Returns false on contradiction; otherwise outputs forced 1s in `must_one`
 * and forced 0s in `must_zero`.
 */
static bool solve_line(
    int L,
    const vector<int>& clues,
    uint64_t known_one,
    uint64_t known_zero,
    uint64_t& must_one,
    uint64_t& must_zero
) {
    ++g_total_steps;
    const uint64_t all_mask = full_mask(L);
    if ((known_one & known_zero) != 0ULL) return false;

    const int k = static_cast<int>(clues.size());
    if (k == 0) {
        if ((known_one & all_mask) != 0ULL) return false;
        must_one = 0ULL;
        must_zero = all_mask;
        return true;
    }

    int min_total = k - 1;
    for (int cl : clues) {
        if (cl <= 0 || cl > L) return false;
        min_total += cl;
    }
    if (min_total > L) return false;

    // Precompute minimum suffix length for pruning
    int suffix_min[64]{};
    suffix_min[k] = 0;
    for (int idx = k - 1; idx >= 0; --idx) {
        suffix_min[idx] = clues[idx] + (idx + 1 < k ? (1 + suffix_min[idx + 1]) : 0);
    }

    // Bottom-up DP tables: dimensions [L + 1][k + 1]
    bool dp_ok[61][61]{};
    uint64_t dp_one[61][61]{};
    uint64_t dp_zero[61][61]{};

    // Base cases for clue_idx == k: remaining cells pos..L-1 must all be empty (0)
    for (int pos = L; pos >= 0; --pos) {
        uint64_t rem_mask = all_mask ^ full_mask(pos);
        if ((known_one & rem_mask) == 0ULL) {
            dp_ok[pos][k] = true;
            dp_one[pos][k] = 0ULL;
            dp_zero[pos][k] = rem_mask;
        }
    }

    for (int idx = k - 1; idx >= 0; --idx) {
        const int c_len = clues[idx];
        const int max_pos = L - suffix_min[idx];
        const uint64_t block_base = full_mask(c_len);

        for (int pos = max_pos; pos >= 0; --pos) {
            bool any_ok = false;
            uint64_t m1 = all_mask;
            uint64_t m0 = all_mask;

            // Choice 1: cell `pos` is empty (0)
            if ((known_one & (1ULL << pos)) == 0ULL && pos + 1 <= L && dp_ok[pos + 1][idx]) {
                any_ok = true;
                m1 &= dp_one[pos + 1][idx];
                m0 &= (dp_zero[pos + 1][idx] | (1ULL << pos));
            }

            // Choice 2: place block of length `c_len` starting at `pos`
            if (pos + c_len <= L) {
                uint64_t blk_mask = block_base << pos;
                if ((known_zero & blk_mask) == 0ULL) {
                    int next_pos = pos + c_len;
                    if (next_pos == L) {
                        if (idx == k - 1) {
                            if (!any_ok) {
                                any_ok = true;
                                m1 = blk_mask;
                                m0 = 0ULL;
                            } else {
                                m1 &= blk_mask;
                                m0 &= 0ULL;
                            }
                        }
                    } else {
                        // Separator cell at `next_pos` must be empty (0)
                        uint64_t sep_bit = (1ULL << next_pos);
                        if ((known_one & sep_bit) == 0ULL && dp_ok[next_pos + 1][idx + 1]) {
                            uint64_t cand1 = dp_one[next_pos + 1][idx + 1] | blk_mask;
                            uint64_t cand0 = dp_zero[next_pos + 1][idx + 1] | sep_bit;
                            if (!any_ok) {
                                any_ok = true;
                                m1 = cand1;
                                m0 = cand0;
                            } else {
                                m1 &= cand1;
                                m0 &= cand0;
                            }
                        }
                    }
                }
            }

            if (any_ok) {
                dp_ok[pos][idx] = true;
                dp_one[pos][idx] = m1;
                dp_zero[pos][idx] = m0;
            }
        }
    }

    if (!dp_ok[0][0]) return false;
    must_one = dp_one[0][0];
    must_zero = dp_zero[0][0];
    return true;
}

static bool propagate(const Puzzle& puz, SolverState& st) {
    bool dirty_r[MAX_DIM]{};
    bool dirty_c[MAX_DIM]{};
    for (int r = 0; r < puz.R; ++r) dirty_r[r] = true;
    for (int c = 0; c < puz.C; ++c) dirty_c[c] = true;

    bool changed = true;
    while (changed) {
        changed = false;

        for (int r = 0; r < puz.R; ++r) {
            if (!dirty_r[r]) continue;
            dirty_r[r] = false;

            uint64_t m1 = 0ULL, m0 = 0ULL;
            if (!solve_line(puz.C, puz.row_clues[r], st.r_one[r], st.r_zero[r], m1, m0)) {
                return false;
            }
            uint64_t new1 = m1 & ~st.r_one[r];
            uint64_t new0 = m0 & ~st.r_zero[r];
            if (new1 || new0) {
                changed = true;
                st.r_one[r] |= m1;
                st.r_zero[r] |= m0;
                uint64_t diff = new1 | new0;
                while (diff) {
                    int c = __builtin_ctzll(diff);
                    diff &= diff - 1;
                    if (new1 & (1ULL << c)) st.c_one[c] |= (1ULL << r);
                    if (new0 & (1ULL << c)) st.c_zero[c] |= (1ULL << r);
                    dirty_c[c] = true;
                }
            }
        }

        for (int c = 0; c < puz.C; ++c) {
            if (!dirty_c[c]) continue;
            dirty_c[c] = false;

            uint64_t m1 = 0ULL, m0 = 0ULL;
            if (!solve_line(puz.R, puz.col_clues[c], st.c_one[c], st.c_zero[c], m1, m0)) {
                return false;
            }
            uint64_t new1 = m1 & ~st.c_one[c];
            uint64_t new0 = m0 & ~st.c_zero[c];
            if (new1 || new0) {
                changed = true;
                st.c_one[c] |= m1;
                st.c_zero[c] |= m0;
                uint64_t diff = new1 | new0;
                while (diff) {
                    int r = __builtin_ctzll(diff);
                    diff &= diff - 1;
                    if (new1 & (1ULL << r)) st.r_one[r] |= (1ULL << c);
                    if (new0 & (1ULL << r)) st.r_zero[r] |= (1ULL << c);
                    dirty_r[r] = true;
                }
            }
        }
    }

    return true;
}

static bool dfs(const Puzzle& puz, SolverState& st) {
    if (!propagate(puz, st)) return false;

    const uint64_t row_full = full_mask(puz.C);
    int best_r = -1;
    int best_rem = MAX_DIM + 1;
    for (int r = 0; r < puz.R; ++r) {
        uint64_t known = st.r_one[r] | st.r_zero[r];
        if (known != row_full) {
            int rem = __builtin_popcountll((~known) & row_full);
            if (rem < best_rem) {
                best_rem = rem;
                best_r = r;
                if (rem == 1) break;
            }
        }
    }

    if (best_r == -1) {
        return true; // All cells decided
    }

    // Pick first undecided column in `best_r`
    uint64_t unknown_mask = (~(st.r_one[best_r] | st.r_zero[best_r])) & row_full;
    int best_c = __builtin_ctzll(unknown_mask);

    // Branch 1: try filled (1)
    {
        SolverState next_st = st;
        next_st.r_one[best_r] |= (1ULL << best_c);
        next_st.c_one[best_c] |= (1ULL << best_r);
        if (dfs(puz, next_st)) {
            st = next_st;
            return true;
        }
    }

    // Branch 2: try empty (0)
    {
        SolverState next_st = st;
        next_st.r_zero[best_r] |= (1ULL << best_c);
        next_st.c_zero[best_c] |= (1ULL << best_r);
        if (dfs(puz, next_st)) {
            st = next_st;
            return true;
        }
    }

    return false;
}

static bool read_line_clues(istream& in, vector<vector<int>>& out_clues, int count) {
    out_clues.resize(count);
    for (int i = 0; i < count; ++i) {
        int k = 0;
        if (!(in >> k) || k < 0 || k > MAX_DIM) return false;
        out_clues[i].clear();
        for (int j = 0; j < k; ++j) {
            int val = 0;
            if (!(in >> val)) return false;
            if (val > 0) out_clues[i].push_back(val);
        }
    }
    return true;
}

int main(int argc, char* argv[]) {
    ios::sync_with_stdio(false);
    cin.tie(nullptr);

    ifstream fin;
    istream* in_ptr = &cin;
    if (argc >= 2) {
        fin.open(argv[1]);
        if (!fin.is_open()) {
            cerr << "Failed to open input file: " << argv[1] << "\n";
            return 1;
        }
        in_ptr = &fin;
    }

    Puzzle puz;
    if (!((*in_ptr) >> puz.R >> puz.C)) {
        cerr << "Invalid dimensions\n";
        return 1;
    }
    if (puz.R <= 0 || puz.C <= 0 || puz.R > MAX_DIM || puz.C > MAX_DIM) {
        cout << "NO_SOLUTION 0\n";
        return 0;
    }

    if (!read_line_clues(*in_ptr, puz.row_clues, puz.R) ||
        !read_line_clues(*in_ptr, puz.col_clues, puz.C)) {
        cout << "NO_SOLUTION 0\n";
        return 0;
    }

    long long r_sum = 0, c_sum = 0;
    for (const auto& r : puz.row_clues) for (int v : r) r_sum += v;
    for (const auto& c : puz.col_clues) for (int v : c) c_sum += v;
    if (r_sum != c_sum) {
        cout << "NO_SOLUTION 0\n";
        return 0;
    }

    SolverState st;
    g_total_steps = 0;
    bool solved = dfs(puz, st);

    if (!solved) {
        cout << "NO_SOLUTION " << g_total_steps << "\n";
        return 0;
    }

    cout << "SOLVED " << g_total_steps << "\n";
    for (int r = 0; r < puz.R; ++r) {
        for (int c = 0; c < puz.C; ++c) {
            cout << ((st.r_one[r] & (1ULL << c)) ? 1 : 0);
            if (c + 1 < puz.C) cout << ' ';
        }
        cout << "\n";
    }
    return 0;
}
