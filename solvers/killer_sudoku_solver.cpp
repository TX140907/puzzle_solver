/*
 * Bước 4: Bộ giải Killer Sudoku tốc độ cao bằng C++ (Backtracking + Bitmask + MRV + Cage Subset Pruning)
 *
 * Định dạng dữ liệu đầu vào (qua stdin hoặc file):
 * - 9 dòng đầu: Ma trận 9x9 các chữ số đã điền sẵn (0 là ô trống).
 * - Dòng tiếp theo: Số lượng lồng K.
 * - K dòng tiếp theo: mỗi dòng gồm:
 *     <Tổng_lồng> <Số_ô_N> <r1> <c1> <r2> <c2> ... <rN> <cN>
 *
 * Đầu ra (stdout):
 * - Nếu giải được: In ra 9 dòng ma trận kết quả 9x9.
 * - Nếu vô nghiệm: In ra "NO_SOLUTION".
 *
 * Biên dịch:
 *   g++ -O3 -std=c++17 solver.cpp -o solver.exe
 */

#include <iostream>
#include <vector>
#include <fstream>

using namespace std;

struct Cage {
    int target_sum;
    vector<pair<int, int>> cells;
    int rem_sum;
    int rem_cells;
    int used_mask;
};

class KillerSudokuSolver {
private:
    int grid[9][9];
    int cage_id_map[9][9];
    int row_mask[9];
    int col_mask[9];
    int box_mask[9];
    vector<Cage> cages;

    // subsets_by_count_sum[k][s] lưu danh sách các bitmask (9-bit, bit d-1 ứng với số d in 1..9)
    // có đúng k chữ số phân biệt và có tổng bằng s.
    vector<int> subsets_by_count_sum[10][46];
    int popcount_table[512];
    int lowest_bit_digit[512];

    void init_tables() {
        for (int mask = 0; mask < 512; ++mask) {
            int cnt = 0;
            int sum = 0;
            int first_d = 0;
            for (int d = 1; d <= 9; ++d) {
                if (mask & (1 << (d - 1))) {
                    cnt++;
                    sum += d;
                    if (first_d == 0) first_d = d;
                }
            }
            popcount_table[mask] = cnt;
            lowest_bit_digit[mask] = first_d;
            if (cnt <= 9 && sum <= 45) {
                subsets_by_count_sum[cnt][sum].push_back(mask);
            }
        }
    }

    inline int get_box_idx(int r, int c) const {
        return (r / 3) * 3 + (c / 3);
    }

    inline int get_candidates_mask(int r, int c) const {
        int b = get_box_idx(r, c);
        int cid = cage_id_map[r][c];
        if (cid == -1) {
            int forbidden = row_mask[r] | col_mask[c] | box_mask[b];
            return (~forbidden) & 0x1FF;
        }

        const Cage& cage = cages[cid];
        if (cage.target_sum <= 0) {
            int forbidden = row_mask[r] | col_mask[c] | box_mask[b] | cage.used_mask;
            return (~forbidden) & 0x1FF;
        }

        if (cage.rem_cells <= 0 || cage.rem_cells > 9 || cage.rem_sum <= 0 || cage.rem_sum > 45) {
            return 0;
        }

        // Hợp tất cả các tập con hợp lệ của phần còn lại trong lồng mà không trùng với số đã dùng trong lồng
        int cage_valid_mask = 0;
        for (int sub : subsets_by_count_sum[cage.rem_cells][cage.rem_sum]) {
            if ((sub & cage.used_mask) == 0) {
                cage_valid_mask |= sub;
            }
        }

        int forbidden = row_mask[r] | col_mask[c] | box_mask[b] | cage.used_mask;
        return cage_valid_mask & (~forbidden) & 0x1FF;
    }

    bool backtrack(int empty_count) {
        if (empty_count == 0) {
            return true;
        }

        // Chiến lược MRV (Minimum Remaining Values): Chọn ô trống có ít ứng viên hợp lệ nhất
        int best_r = -1, best_c = -1;
        int best_mask = 0;
        int min_candidates = 10;

        for (int r = 0; r < 9; ++r) {
            for (int c = 0; c < 9; ++c) {
                if (grid[r][c] == 0) {
                    int mask = get_candidates_mask(r, c);
                    int cnt = popcount_table[mask];
                    if (cnt == 0) {
                        return false; // Nhánh cụt, cắt tỉa ngay lập tức
                    }
                    if (cnt < min_candidates) {
                        min_candidates = cnt;
                        best_r = r;
                        best_c = c;
                        best_mask = mask;
                        if (cnt == 1) break;
                    }
                }
            }
            if (min_candidates == 1) break;
        }

        int b = get_box_idx(best_r, best_c);
        int cid = cage_id_map[best_r][best_c];

        int mask = best_mask;
        while (mask > 0) {
            int d = lowest_bit_digit[mask];
            int bit = 1 << (d - 1);
            mask &= ~bit;

            // Đặt thử chữ số d vào ô (best_r, best_c)
            grid[best_r][best_c] = d;
            row_mask[best_r] |= bit;
            col_mask[best_c] |= bit;
            box_mask[b] |= bit;
            if (cid != -1) {
                cages[cid].used_mask |= bit;
                cages[cid].rem_sum -= d;
                cages[cid].rem_cells -= 1;
            }

            if (backtrack(empty_count - 1)) {
                return true;
            }

            // Quay lui (Undo)
            grid[best_r][best_c] = 0;
            row_mask[best_r] &= ~bit;
            col_mask[best_c] &= ~bit;
            box_mask[b] &= ~bit;
            if (cid != -1) {
                cages[cid].used_mask &= ~bit;
                cages[cid].rem_sum += d;
                cages[cid].rem_cells += 1;
            }
        }

        return false;
    }

public:
    KillerSudokuSolver() {
        init_tables();
    }

    bool load_and_solve(istream& in) {
        for (int i = 0; i < 9; ++i) {
            row_mask[i] = col_mask[i] = box_mask[i] = 0;
            for (int j = 0; j < 9; ++j) {
                grid[i][j] = 0;
                cage_id_map[i][j] = -1;
            }
        }

        int initial_grid[9][9];
        for (int r = 0; r < 9; ++r) {
            for (int c = 0; c < 9; ++c) {
                if (!(in >> initial_grid[r][c])) return false;
            }
        }

        int num_cages = 0;
        if (!(in >> num_cages) || num_cages < 0 || num_cages > 81) return false;
        cages.clear();
        cages.resize(num_cages);

        for (int i = 0; i < num_cages; ++i) {
            int sum_val, n_cells;
            if (!(in >> sum_val >> n_cells) || sum_val < 0 || sum_val > 45 || n_cells <= 0 || n_cells > 9) return false;
            cages[i].target_sum = sum_val;
            cages[i].rem_sum = sum_val;
            cages[i].rem_cells = n_cells;
            cages[i].used_mask = 0;
            cages[i].cells.resize(n_cells);
            for (int k = 0; k < n_cells; ++k) {
                int r, c;
                if (!(in >> r >> c) || r < 0 || r >= 9 || c < 0 || c >= 9) return false;
                if (cage_id_map[r][c] != -1) return false; // Ô thuộc 2 lồng
                cages[i].cells[k] = {r, c};
                cage_id_map[r][c] = i;
            }
        }

        int empty_count = 0;
        for (int r = 0; r < 9; ++r) {
            for (int c = 0; c < 9; ++c) {
                int d = initial_grid[r][c];
                if (d < 0 || d > 9) return false;
                if (d == 0) {
                    empty_count++;
                } else {
                    int bit = 1 << (d - 1);
                    int b = get_box_idx(r, c);
                    int cid = cage_id_map[r][c];
                    if ((row_mask[r] & bit) || (col_mask[c] & bit) || (box_mask[b] & bit)) {
                        return false; // Trùng hàng, cột hoặc khối 3x3
                    }
                    if (cid != -1 && (cages[cid].used_mask & bit)) {
                        return false; // Trùng số trong cùng lồng
                    }
                    grid[r][c] = d;
                    row_mask[r] |= bit;
                    col_mask[c] |= bit;
                    box_mask[b] |= bit;
                    if (cid != -1) {
                        cages[cid].used_mask |= bit;
                        cages[cid].rem_sum -= d;
                        cages[cid].rem_cells -= 1;
                    }
                }
            }
        }

        // Kiểm tra tính nhất quán ban đầu của các lồng có gán tổng
        for (const auto& cage : cages) {
            if (cage.target_sum > 0) {
                if (cage.rem_cells == 0 && cage.rem_sum != 0) return false;
                if (cage.rem_cells > 0 && (cage.rem_sum <= 0 || cage.rem_sum > 45)) return false;
            }
        }

        return backtrack(empty_count);
    }

    void print_solution(ostream& out) const {
        for (int r = 0; r < 9; ++r) {
            for (int c = 0; c < 9; ++c) {
                out << grid[r][c] << (c == 8 ? "" : " ");
            }
            out << "\n";
        }
    }
};

int main(int argc, char* argv[]) {
    ios::sync_with_stdio(false);
    cin.tie(nullptr);

    KillerSudokuSolver solver;
    bool solved = false;

    if (argc > 1) {
        ifstream fin(argv[1]);
        if (!fin) {
            cerr << "Cannot open input file: " << argv[1] << "\n";
            return 1;
        }
        solved = solver.load_and_solve(fin);
    } else {
        solved = solver.load_and_solve(cin);
    }

    if (solved) {
        solver.print_solution(cout);
        return 0;
    } else {
        cout << "NO_SOLUTION\n";
        return 1;
    }
}
